import { createHash } from 'node:crypto';
import {
  createSemanticKnowledge, semanticCosine, semanticDocumentLimit, semanticDocumentWindows,
  semanticModelRevision, semanticVectorDimensions, semanticVectorFormat,
} from './semantic-knowledge.mjs';

const day = 86_400_000;
const vectorBytes = semanticVectorDimensions * Float32Array.BYTES_PER_ELEMENT;
const batchSize = 64;
const batchBytes = 512 * 1024;
// Bound both statement parameters and serialized request size for libSQL. A
// long Korean post can be substantially larger in bytes than its UTF-16 length.
function* batches(items, size) {
  let batch = [], bytes = 0;
  for (const item of items) {
    const weight = size(item);
    if (batch.length && (batch.length >= batchSize || bytes + weight > batchBytes)) {
      yield batch;
      batch = []; bytes = 0;
    }
    batch.push(item); bytes += weight;
  }
  if (batch.length) yield batch;
}
const kinds = new Set(['message', 'notice', 'post', 'appointment', 'place', 'venue-review', 'venue-menu']);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/u.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const emptyMatch = () => ({ similarity: 0, excerpt: '' });
const stamp = (record, fields) => JSON.stringify(fields.map(field => record[field] ?? null));
export const entryVectorStamp = record => stamp(record, ['body', 'title']);
export const appointmentVectorStamp = record => stamp(record, ['title', 'status', 'date', 'endDate', 'startTime', 'endTime', 'meetingPoint', 'description']);
export const assessmentVectorStamp = record => stamp(record, ['revision', 'updatedAt']);
export const placeVectorStamp = record => stamp(record, ['name', 'hook', 'description', 'tags']);

function identity(value) {
  if (!value || !kinds.has(value.kind) || !identifier(value.id)) return null;
  const group = value.groupId ?? '', activity = value.activityId ?? '';
  if (value.kind === 'place' ? group !== '' || activity !== '' : !identifier(group) || (activity !== '' && !identifier(activity))) return null;
  if (value.kind === 'appointment' && activity !== value.id) return null;
  return { kind: value.kind, group_id: group, activity_id: activity, source_id: value.id };
}
const documentKey = ({ kind, group_id, activity_id, source_id }) => JSON.stringify([kind, group_id, activity_id, source_id]);
function document(value) {
  const key = identity(value);
  if (!key || typeof value.text !== 'string' || !value.text.trim()) return null;
  const windows = semanticDocumentWindows(value.text);
  const contentHash = hash(JSON.stringify(windows));
  let sourceStamp = null;
  if (typeof value.sourceStamp === 'string' && value.sourceStamp.length <= 64_000) {
    try { if (Array.isArray(JSON.parse(value.sourceStamp))) sourceStamp = value.sourceStamp; } catch { /* no persistence without a valid source version */ }
  }
  return { ...key, text: value.text, windows, contentHash, source_stamp: sourceStamp };
}

function encodeVectors(vectors) {
  if (!Array.isArray(vectors) || vectors.length < 1 || vectors.length > 4) return null;
  const buffer = Buffer.alloc(vectors.length * vectorBytes);
  for (const [chunk, vector] of vectors.entries()) {
    if (!vector || vector.length !== semanticVectorDimensions || !vector.every(Number.isFinite)) return null;
    for (let index = 0; index < semanticVectorDimensions; index++) buffer.writeFloatLE(vector[index], chunk * vectorBytes + index * 4);
  }
  return buffer;
}
function decodeVectors(row, windows, revision, format) {
  if (row.model_revision !== revision || row.format_revision !== format || !(row.vectors instanceof Uint8Array)) return null;
  const buffer = Buffer.from(row.vectors.buffer, row.vectors.byteOffset, row.vectors.byteLength);
  if (buffer.length !== windows.length * vectorBytes || hash(buffer) !== row.vector_hash) return null;
  const vectors = [];
  for (let offset = 0; offset < buffer.length; offset += vectorBytes) {
    const vector = new Float32Array(semanticVectorDimensions);
    for (let index = 0; index < vector.length; index++) vector[index] = buffer.readFloatLE(offset + index * 4);
    const norm = Math.hypot(...vector);
    // Embeddings are unit vectors (or zero for a document without valid tokens).
    if (!Number.isFinite(norm) || (norm !== 0 && Math.abs(norm - 1) > 0.001)) return null;
    vectors.push(vector);
  }
  return vectors;
}

/** The only persisted data is source identity, version/digests and float vectors.
 * Query-time text comes from the current authorized source rows; the caller must
 * never use this internal store as a replacement for the source ACL. */
export function createPersistentSemanticIndex(db, { now = Date.now, onError, semanticKnowledge = createSemanticKnowledge({ onError }), retentionDays = 90 } = {}) {
  const revision = semanticKnowledge.revision ?? semanticModelRevision;
  const format = semanticKnowledge.format ?? semanticVectorFormat;
  if (semanticKnowledge.dimensions !== semanticVectorDimensions || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new TypeError('Invalid semantic index configuration');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS rag_vector_documents (
    kind TEXT NOT NULL, group_id TEXT NOT NULL, activity_id TEXT NOT NULL, source_id TEXT NOT NULL,
    content_hash TEXT NOT NULL, model_revision TEXT NOT NULL, format_revision INTEGER NOT NULL,
    vector_hash TEXT NOT NULL, vectors BLOB NOT NULL, indexed_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
    PRIMARY KEY(kind,group_id,activity_id,source_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS rag_vector_scope_idx ON rag_vector_documents(group_id,activity_id,kind,source_id);
  CREATE INDEX IF NOT EXISTS rag_vector_seen_idx ON rag_vector_documents(last_seen);`);

  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  // A source's own SQLite transaction evicts its previous vector immediately,
  // including account deletion redactions and cascading deletes. Upsert guards
  // below also prevent resurrecting a vector from a concurrently stale snapshot.
  if (tables.has('entries')) db.exec(`
    CREATE TRIGGER IF NOT EXISTS rag_vector_entry_delete AFTER DELETE ON entries BEGIN
      DELETE FROM rag_vector_documents WHERE kind IN ('message','notice','post') AND group_id=old.gid AND activity_id=old.aid AND source_id=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS rag_vector_entry_update AFTER UPDATE OF payload,author,gid,aid,kind,id ON entries BEGIN
      DELETE FROM rag_vector_documents WHERE kind IN ('message','notice','post') AND group_id=old.gid AND activity_id=old.aid AND source_id=old.id;
    END;`);
  if (tables.has('appointments')) db.exec(`
    CREATE TRIGGER IF NOT EXISTS rag_vector_appointment_delete AFTER DELETE ON appointments BEGIN
      DELETE FROM rag_vector_documents WHERE group_id=old.gid AND activity_id=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS rag_vector_appointment_update AFTER UPDATE OF payload,gid,id ON appointments BEGIN
      DELETE FROM rag_vector_documents WHERE kind='appointment' AND group_id=old.gid AND source_id=old.id;
      DELETE FROM rag_vector_documents WHERE group_id=old.gid AND activity_id=old.id AND kind IN ('venue-review','venue-menu')
        AND json_extract(new.payload,'$.status')='CANCELLED';
    END;`);
  if (tables.has('clubs')) db.exec(`
    CREATE TRIGGER IF NOT EXISTS rag_vector_club_delete AFTER DELETE ON clubs BEGIN
      DELETE FROM rag_vector_documents WHERE group_id=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS rag_vector_club_trash AFTER UPDATE OF profile ON clubs
      WHEN json_extract(new.profile,'$.temporaryRoom.disposition')='TRASH' BEGIN
      DELETE FROM rag_vector_documents WHERE group_id=old.id;
    END;`);
  for (const [table, kind] of [['venue_feedback', 'venue-review'], ['venue_menus', 'venue-menu']]) {
    if (!tables.has(table)) continue;
    db.exec(`CREATE TRIGGER IF NOT EXISTS rag_vector_${table}_delete AFTER DELETE ON ${table} BEGIN
      DELETE FROM rag_vector_documents WHERE kind='${kind}' AND group_id=old.gid AND activity_id=old.aid AND source_id=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS rag_vector_${table}_update AFTER UPDATE OF payload,updated,gid,aid,id ON ${table} BEGIN
      DELETE FROM rag_vector_documents WHERE kind='${kind}' AND group_id=old.gid AND activity_id=old.aid AND source_id=old.id;
    END;`);
  }
  if (tables.has('people')) {
    const memberEvictions = [['venue_feedback', 'venue-review'], ['venue_menus', 'venue-menu']].filter(([table]) => tables.has(table)).map(([table,kind]) =>
      `DELETE FROM rag_vector_documents WHERE kind='${kind}' AND group_id=old.gid AND source_id IN (SELECT id FROM ${table} WHERE gid=old.gid AND uid=old.uid);`).join(' ');
    if (memberEvictions) db.exec(`CREATE TRIGGER IF NOT EXISTS rag_vector_member_delete AFTER DELETE ON people BEGIN ${memberEvictions} END;
      CREATE TRIGGER IF NOT EXISTS rag_vector_member_update AFTER UPDATE OF status,gid,uid ON people
        WHEN old.status='APPROVED' AND (new.status<>'APPROVED' OR new.gid<>old.gid OR new.uid<>old.uid) BEGIN ${memberEvictions} END;`);
  }
  if (tables.has('registered_business_places')) db.exec(`
    CREATE TRIGGER IF NOT EXISTS rag_vector_registered_place_delete AFTER DELETE ON registered_business_places BEGIN
      DELETE FROM rag_vector_documents WHERE kind='place' AND source_id=old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS rag_vector_registered_place_update AFTER UPDATE OF payload,id ON registered_business_places BEGIN
      DELETE FROM rag_vector_documents WHERE kind='place' AND source_id=old.id;
    END;`);
  if (tables.has('sample_catalog')) db.exec(`
    CREATE TRIGGER IF NOT EXISTS rag_vector_catalog_delete AFTER DELETE ON sample_catalog WHEN old.section='places' BEGIN
      DELETE FROM rag_vector_documents WHERE kind='place';
    END;
    CREATE TRIGGER IF NOT EXISTS rag_vector_catalog_update AFTER UPDATE OF payload,section ON sample_catalog WHEN old.section='places' OR new.section='places' BEGIN
      DELETE FROM rag_vector_documents WHERE kind='place';
    END;`);

  // Source stamps compare only the authoritative fields that produced an
  // embedding. They exist solely in SQL binds, and are never stored in the
  // index. All comparisons use SQLite's NULL-safe IS operator. Existence and
  // version checks occur inside the same write statement as each upsert.
  const projection = (alias, fields) => fields.map((field, index) => `json_extract(${alias},'$.${field}') IS json_extract(w.source_stamp,'$[${index}]')`).join(' AND ');
  const activeGroup = tables.has('clubs') ? `EXISTS(SELECT 1 FROM clubs c WHERE c.id=w.group_id AND coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH')` : '0';
  const activeActivity = tables.has('appointments') ? `(w.activity_id='' OR EXISTS(SELECT 1 FROM appointments a WHERE a.gid=w.group_id AND a.id=w.activity_id))` : "w.activity_id=''";
  const currentAssessmentActivity = tables.has('appointments') ? `(w.activity_id='' OR EXISTS(SELECT 1 FROM appointments a WHERE a.gid=w.group_id AND a.id=w.activity_id AND json_extract(a.payload,'$.status')<>'CANCELLED'))` : "w.activity_id=''";
  const approvedAuthor = tables.has('people') ? `EXISTS(SELECT 1 FROM people p WHERE p.gid=v.gid AND p.uid=v.uid AND p.status='APPROVED')` : '0';
  const guards = [];
  if (tables.has('entries')) guards.push(`(w.kind IN ('message','notice','post') AND ${activeGroup} AND ${activeActivity} AND EXISTS(
    SELECT 1 FROM entries e WHERE e.id=w.source_id AND e.gid=w.group_id AND e.aid=w.activity_id
      AND e.author IS NOT NULL AND coalesce(json_extract(e.payload,'$.deleted'),0)=0
      AND ((w.kind='message' AND e.kind='messages') OR (w.kind='notice' AND e.kind='posts' AND json_extract(e.payload,'$.category')='NOTICE')
      OR (w.kind='post' AND e.kind='posts' AND coalesce(json_extract(e.payload,'$.category'),'')<>'NOTICE'))
      AND ${projection('e.payload', ['body','title'])}))`);
  if (tables.has('appointments')) guards.push(`(w.kind='appointment' AND ${activeGroup} AND EXISTS(SELECT 1 FROM appointments a
    WHERE a.id=w.source_id AND a.gid=w.group_id AND a.id=w.activity_id
    AND ${projection('a.payload', ['title','status','date','endDate','startTime','endTime','meetingPoint','description'])}))`);
  for (const [table, kind] of [['venue_feedback', 'venue-review'], ['venue_menus', 'venue-menu']]) {
    if (tables.has(table)) guards.push(`(w.kind='${kind}' AND ${activeGroup} AND ${currentAssessmentActivity} AND EXISTS(SELECT 1 FROM ${table} v
      WHERE v.id=w.source_id AND v.gid=w.group_id AND v.aid=w.activity_id
      AND json_extract(v.payload,'$.revision') IS json_extract(w.source_stamp,'$[0]')
      AND v.updated IS json_extract(w.source_stamp,'$[1]') AND coalesce(json_extract(v.payload,'$.withdrawnAt'),'')='' AND ${approvedAuthor}))`);
  }
  const placeFields = ['name','hook','description','tags'];
  if (tables.has('registered_business_places')) guards.push(`(w.kind='place' AND EXISTS(SELECT 1 FROM registered_business_places p
    WHERE p.id=w.source_id AND ${projection('p.payload', placeFields)}))`);
  // Decode the public catalog once per set-oriented read/write batch instead of
  // walking its JSON array independently for every candidate place.
  const publicPlacesCte = input => tables.has('sample_catalog') ? `, public_places AS MATERIALIZED (
    SELECT json_extract(p.value,'$.id') AS id,p.value AS payload FROM sample_catalog c,json_each(c.payload) p
    WHERE c.section='places' AND length(c.payload)<=2000000 AND json_extract(p.value,'$.id') IN (SELECT source_id FROM ${input} WHERE kind='place'))` : '';
  if (tables.has('sample_catalog')) guards.push(`(w.kind='place' AND EXISTS(SELECT 1 FROM public_places p
    WHERE p.id=w.source_id AND ${projection('p.payload', placeFields)}))`);
  const live = `(w.source_stamp IS NOT NULL AND (${guards.join(' OR ') || '0'}))`;
  const wanted = `SELECT json_extract(value,'$.kind') kind,json_extract(value,'$.group_id') group_id,
    json_extract(value,'$.activity_id') activity_id,json_extract(value,'$.source_id') source_id,
    json_extract(value,'$.source_stamp') source_stamp FROM json_each(?)`;
  const joinIdentity = (left, right) => `${left}.kind=${right}.kind AND ${left}.group_id=${right}.group_id AND ${left}.activity_id=${right}.activity_id AND ${left}.source_id=${right}.source_id`;
  const load = db.prepare(`WITH wanted AS (${wanted})${publicPlacesCte('wanted')} SELECT w.kind,w.group_id,w.activity_id,w.source_id,d.content_hash,d.model_revision,d.format_revision,d.vector_hash,d.vectors,d.last_seen
    FROM wanted w LEFT JOIN rag_vector_documents d ON ${joinIdentity('w','d')} WHERE ${live}`);
  const touch = db.prepare(`WITH wanted AS (${wanted}) UPDATE rag_vector_documents AS d SET last_seen=? WHERE EXISTS(SELECT 1 FROM wanted w WHERE ${joinIdentity('w','d')})`);
  const count = db.prepare(`SELECT count(*) AS documents,coalesce(sum(length(vectors)),0) AS bytes FROM rag_vector_documents`);
  const removeOld = db.prepare(`DELETE FROM rag_vector_documents WHERE (kind,group_id,activity_id,source_id) IN (
    SELECT kind,group_id,activity_id,source_id FROM rag_vector_documents WHERE last_seen<? OR model_revision<>? OR format_revision<>? ORDER BY last_seen LIMIT ?)`);
  const upserts = new Map();
  const counters = { embedded: 0, reused: 0, persisted: 0, discarded: 0 };
  let lastPrune = -Infinity;

  function writeRows(rows) {
    const persisted = new Set();
    for (const batch of batches(rows,row=>Buffer.byteLength(row[4])+row[9].byteLength+512)) {
      let query = upserts.get(batch.length);
      if (!query) {
        const fields = 'kind,group_id,activity_id,source_id,source_stamp,content_hash,model_revision,format_revision,vector_hash,vectors,indexed_at,last_seen';
        query = db.prepare(`WITH incoming(${fields}) AS (VALUES ${batch.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?)').join(',')})${publicPlacesCte('incoming')}
          INSERT INTO rag_vector_documents(kind,group_id,activity_id,source_id,content_hash,model_revision,format_revision,vector_hash,vectors,indexed_at,last_seen)
          SELECT kind,group_id,activity_id,source_id,content_hash,model_revision,format_revision,vector_hash,vectors,indexed_at,last_seen FROM incoming w WHERE ${live}
          ON CONFLICT(kind,group_id,activity_id,source_id) DO UPDATE SET content_hash=excluded.content_hash,model_revision=excluded.model_revision,
          format_revision=excluded.format_revision,vector_hash=excluded.vector_hash,vectors=excluded.vectors,indexed_at=excluded.indexed_at,last_seen=excluded.last_seen
          RETURNING kind,group_id,activity_id,source_id`);
        upserts.set(batch.length, query);
      }
      for (const row of query.all(...batch.flat())) persisted.add(documentKey(row));
    }
    return persisted;
  }

  function prune({ limit = 1000 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new TypeError('Invalid vector prune limit');
    lastPrune = now();
    return Number(removeOld.run(lastPrune - retentionDays * day, revision, format, limit).changes);
  }

  function syncDocuments(documents) {
    if (!Array.isArray(documents) || documents.length > semanticDocumentLimit) throw new TypeError(`Index batch must contain at most ${semanticDocumentLimit} documents`);
    const entries = new Map();
    const unique = new Map();
    for (const value of documents) {
      const doc = document(value);
      if (doc) unique.set(documentKey(doc), doc);
    }
    if (!unique.size || !semanticKnowledge.available) return { entries, embedded: 0, reused: 0, persisted: 0, discarded: 0 };
    const started = now(), totals = { embedded: 0, reused: 0, persisted: 0, discarded: 0 };
    const descriptors = [...unique.values()].map(({ kind,group_id,activity_id,source_id,source_stamp }) => ({ kind,group_id,activity_id,source_id,source_stamp }));
    const current = new Map();
    for (const batch of batches(descriptors,row=>Buffer.byteLength(JSON.stringify(row))+1)) {
      for (const row of load.all(JSON.stringify(batch))) current.set(documentKey(row),row);
    }
    const writes = [], seen = [];
    for (const [key, doc] of unique) {
      const row = current.get(key);
      // Caller-supplied stale versions never enter the index or participate in
      // vector scoring. The source remains authoritative even with index off.
      if (!row) { totals.discarded++; continue; }
      let vectors = row.content_hash === doc.contentHash ? decodeVectors(row, doc.windows, revision, format) : null;
      if (vectors) {
        totals.reused++;
        if (row.last_seen < started - day) seen.push(doc);
      } else {
        vectors = semanticKnowledge.embedDocument(doc.text);
        const bytes = encodeVectors(vectors);
        if (!bytes || vectors.length !== doc.windows.length) { totals.discarded++; continue; }
        totals.embedded++;
        writes.push([doc.kind,doc.group_id,doc.activity_id,doc.source_id,doc.source_stamp,doc.contentHash,revision,format,hash(bytes),bytes,started,started]);
      }
      entries.set(key,{ contentHash:doc.contentHash,windows:doc.windows,vectors });
    }
    if (writes.length) {
      const persisted = writeRows(writes);
      totals.persisted = persisted.size;
      // The source may have changed while its vector was being computed. A
      // rejected atomic write must not appear in this request's results either.
      for (const [kind,group_id,activity_id,source_id] of writes) {
        const key = documentKey({kind,group_id,activity_id,source_id});
        if (!persisted.has(key)) { entries.delete(key); totals.discarded++; }
      }
    }
    if (seen.length) touch.run(JSON.stringify(seen.map(({ kind,group_id,activity_id,source_id }) => ({ kind,group_id,activity_id,source_id }))), started);
    if (started - lastPrune >= day) prune();
    for (const key of Object.keys(totals)) counters[key] += totals[key];
    return { entries, ...totals };
  }

  function forQuery(question, options) {
    if (!options || !Array.isArray(options.documents)) return semanticKnowledge.forQuery(question);
    const query = semanticKnowledge.embedQuery(question);
    if (!query) return null;
    const descriptors = options.documents.slice(0,semanticDocumentLimit);
    const authorized = new Map(descriptors.flatMap(value => { const row = document(value); return row ? [[documentKey(row),row]] : []; }));
    let entries;
    try { ({ entries } = syncDocuments(descriptors)); }
    catch (error) { onError?.(error); return null; }
    let remaining = semanticDocumentLimit;
    function match(text, source) {
      if (remaining <= 0 || typeof text !== 'string' || !text.trim()) return emptyMatch();
      remaining--;
      const key = identity(source);
      const declared = key && authorized.get(documentKey(key));
      if (!declared) return emptyMatch();
      const indexed = entries.get(documentKey(key));
      const windows = semanticDocumentWindows(text);
      if (!indexed || indexed.contentHash !== hash(JSON.stringify(windows)) || indexed.contentHash !== declared.contentHash) return emptyMatch();
      let best = { similarity: -Infinity, excerpt: '' };
      for (const [index, excerpt] of windows.entries()) {
        const similarity = semanticCosine(query,indexed.vectors[index]);
        if (similarity > best.similarity) best = { similarity,excerpt };
      }
      return best;
    }
    return { match, similarity: (text,source) => match(text,source).similarity };
  }

  return {
    forQuery, syncDocuments, prune,
    reset: () => Number(db.prepare('DELETE FROM rag_vector_documents').run().changes),
    stats: () => ({ ...count.get(), ...counters, revision, format, retentionDays }),
    get available() { return semanticKnowledge.available; }, name: semanticKnowledge.name,
    revision, format, dimensions: semanticVectorDimensions,
  };
}
