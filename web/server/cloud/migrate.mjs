import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createCloudDatabase } from './database.mjs';

const schemaSQL = "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name";
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const rowidColumn = '__moimin_migration_rowid__';
const batchLimit = 80;
const byteLimit = 500_000;
const authEphemeralTables = new Set(['sessions','oauth_recent_auth','moimin_operator_push_devices','moimin_operator_push_jobs']);

function columnsFor(db, tableName) {
  return db.prepare('PRAGMA table_xinfo(' + quote(tableName) + ')').all();
}

function sourceTables(source) {
  const schema = source.prepare(schemaSQL).all();
  const tables = schema.filter(item => item.type === 'table').map(item => {
    const columns = columnsFor(source, item.name);
    const visible = columns.filter(column => column.hidden === 0);
    if (columns.some(column => column.name.toLowerCase() === rowidColumn)) throw new Error('Unexpected migration row ID column.');
    const alias = ['rowid', '_rowid_', 'oid'].find(name => !columns.some(column => column.name.toLowerCase() === name));
    const rowid = /\bWITHOUT\s+ROWID\b/i.test(item.sql) ? null : alias;
    if (!rowid && !/\bWITHOUT\s+ROWID\b/i.test(item.sql)) throw new Error('Cannot identify the row ID for table ' + item.name);
    const fields = visible.map(column => column.name);
    const order = rowid ? rowid : visible.filter(column => column.pk > 0).sort((a,b) => a.pk-b.pk).map(column => quote(column.name)).join(',');
    if (!order) throw new Error('Cannot order rows in table ' + item.name);
    const projection = (rowid ? rowid + ' AS ' + rowidColumn + ',' : '') + fields.map(quote).join(',');
    const read = 'SELECT ' + projection + ' FROM ' + quote(item.name) + ' ORDER BY ' + order;
    return { ...item, fields, rowid, read };
  });
  return { schema, tables };
}

function rowValues(table, row) {
  const values = table.fields.map(field => row[field]);
  if (table.rowid) values.unshift(row[rowidColumn]);
  return values;
}
function canonical(value) {
  if (value === null) return ['null'];
  if (typeof value === 'bigint') return ['integer', String(value)];
  if (typeof value === 'number') return ['number', String(value)];
  if (typeof value === 'string') return ['text', value];
  if (ArrayBuffer.isView(value)) return ['blob', Buffer.from(value.buffer,value.byteOffset,value.byteLength).toString('base64')];
  if (value instanceof ArrayBuffer) return ['blob',Buffer.from(value).toString('base64')];
  throw new Error('Unsupported SQLite value in migration.');
}
function bigStatement(db, sql) {
  const statement=db.prepare(sql); statement.setReadBigInts(true); return statement;
}
function summarize(db, table) {
  const hash = createHash('sha256');
  let count=0;
  for (const row of bigStatement(db,table.read).iterate()) {
    hash.update(JSON.stringify(rowValues(table,row).map(canonical)) + '\n');
    count++;
  }
  return { count, hash:hash.digest('hex') };
}

function ensureIntegrity(db) {
  if (db.prepare('PRAGMA integrity_check').all().some(row => row.integrity_check !== 'ok')) throw new Error('SQLite integrity check failed.');
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Foreign key verification failed.');
}

function sequenceExists(db) {
  return !!db.prepare("SELECT 1 AS present FROM sqlite_schema WHERE type='table' AND name='sqlite_sequence'").get();
}
function sequenceRows(db) {
  return sequenceExists(db) ? bigStatement(db,'SELECT name,seq FROM sqlite_sequence ORDER BY name').all() : [];
}

function copyRows(source, destination, table) {
  const fields = table.rowid ? [table.rowid,...table.fields] : table.fields;
  const values = '(' + fields.map(() => '?').join(',') + ')';
  const prefix = 'INSERT INTO ' + quote(table.name) + '(' + fields.map(quote).join(',') + ') VALUES ';
  let batch=[], bytes=0;
  const flush=()=>{
    if (!batch.length) return;
    const statement = destination.prepare(prefix + batch.map(() => values).join(','));
    const expected = batch.length;
    const result=statement.run(...batch.flat());
    if (result.changes !== expected) throw new Error('Failed to copy table ' + table.name);
    batch=[]; bytes=0;
  };
  for (const row of bigStatement(source,table.read).iterate()) {
    const parameters = rowValues(table,row);
    const size = Buffer.byteLength(JSON.stringify(parameters.map(canonical)));
    if (batch.length >= batchLimit || (batch.length && size+bytes > byteLimit)) flush();
    batch.push(parameters);
    bytes+=size;
  }
  flush();
}

function normalizedSchema(sql) {
  return (sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|[\w]+|\S/g)||[])
    .filter(token=>!token.startsWith('--')&&!token.startsWith('/*')).join('\0');
}
function verify(source,destination,model) {
  const migrated=destination.prepare(schemaSQL).all();
  const existing = new Map(migrated.map(item => [item.type + ':' + item.name,item]));
  for (const item of model.schema) {
    const found = existing.get(item.type + ':' + item.name);
    if (found?.tbl_name !== item.tbl_name || !found?.sql || normalizedSchema(found.sql) !== normalizedSchema(item.sql)) throw new Error('Schema mismatch for ' + item.name);
  }
  const rows=[];
  for (const table of model.tables) {
    const before = summarize(source,table), after = summarize(destination,table);
    if(authEphemeralTables.has(table.name)) {
      if(after.count) throw new Error('Old authorization records must not be migrated.');
      rows.push({table:table.name,rows:0,excluded:before.count});
      continue;
    }
    if (before.count!==after.count || before.hash!==after.hash) throw new Error('Data mismatch for ' + table.name);
    rows.push({table:table.name,rows:before.count,excluded:0});
  }
  const sequence = db => sequenceRows(db).map(row=>[row.name,String(row.seq)]);
  if (JSON.stringify(sequence(source))!==JSON.stringify(sequence(destination))) throw new Error('Autoincrement sequence mismatch.');
  ensureIntegrity(destination);
  return rows;
}

/** Copy the entire relational SQLite database in one verified transaction.
 * The destination must be newly provisioned and empty. No rows or secrets are logged. */
export function migrateSqlite(sourcePath, destination, { verifyOnly = false } = {}) {
  const source = new DatabaseSync(resolve(sourcePath), { readOnly: true });
  try {
    source.exec('BEGIN');
    ensureIntegrity(source);
    const model=sourceTables(source);
    if (!model.tables.length) throw new Error('Source database has no application tables.');
    if (verifyOnly) return verify(source,destination,model);
    destination.exec('BEGIN IMMEDIATE');
    try {
      if (destination.prepare(schemaSQL).all().length) throw new Error('The migration destination already contains a schema. Use a new empty cloud database.');
      destination.exec('PRAGMA defer_foreign_keys=ON');
      // Create indexes and triggers after the row inserts so migrations do not
      // accidentally enqueue old notifications or delete existing media.
      destination.exec(model.tables.map(table=>table.sql+';').join('\n'));
      for (const table of model.tables) if(!authEphemeralTables.has(table.name)) copyRows(source,destination,table);
      if (sequenceExists(source)) {
        destination.exec('DELETE FROM sqlite_sequence');
        const insert = destination.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES (?,?)');
        for (const row of sequenceRows(source)) insert.run(row.name,row.seq);
      }
      for (const type of ['index','view','trigger']) {
        const definitions=model.schema.filter(item=>item.type===type);
        if(definitions.length) destination.exec(definitions.map(item=>item.sql+';').join('\n'));
      }
      const rows = verify(source,destination,model);
      destination.exec('COMMIT');
      return rows;
    } catch(error) {
      try { destination.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  } finally {
    source.close();
  }
}

/** Migrate media by ID with idempotent checksum validation before and after upload.
 * Only rows with a matching original file are accepted. The provider must be private. */
export async function migrateMedia(sourcePath, mediaDirectory, storage, { verifyOnly = false } = {}) {
  const db = new DatabaseSync(resolve(sourcePath), { readOnly:true });
  try {
    const items = db.prepare('SELECT id,mime FROM media ORDER BY id').all();
    let totalBytes=0, copied=0, retained=0;
    const digest = value=>createHash('sha256').update(value).digest('hex');
    async function transfer(item) {
      if (!uuid.test(item.id)) throw new Error('Invalid source media ID.');
      const file=resolve(mediaDirectory,item.id);
      const info=await stat(file);
      if(!info.isFile() || !info.size || info.size>5*1024*1024) throw new Error('Invalid source media file.');
      const data=await readFile(file);
      const expected=digest(data);
      totalBytes+=data.length;
      const existing=await storage.read(item.id,{fresh:true});
      if(existing) {
        if(digest(existing)!==expected) throw new Error('Existing cloud media checksum does not match the source.');
        retained++;
        return;
      }
      if (verifyOnly) throw new Error('Cloud media is missing.');
      await storage.put(item.id,data,item.mime);
      let uploaded;
      for(let attempt=0;attempt<5;attempt++) {
        if(attempt) await new Promise(done=>setTimeout(done,300*(2**(attempt-1))));
        uploaded=await storage.read(item.id,{fresh:true});
        if(uploaded) break;
      }
      if(!uploaded || digest(uploaded)!==expected) throw new Error('Cloud media checksum verification failed.');
      copied++;
    }
    for(let offset=0;offset<items.length;offset+=4) {
      const results=await Promise.allSettled(items.slice(offset,offset+4).map(transfer));
      const failure=results.find(result=>result.status==='rejected');
      if(failure) throw failure.reason;
    }
    return { files:items.length,totalBytes,copied,retained };
  } finally {
    db.close();
  }
}

async function main() {
  const args=process.argv.slice(2);
  const verifyOnly=args.includes('--verify-only');
  const mediaOnly=args.includes('--media-only');
  const paths=args.filter(arg=>!['--verify-only','--media-only'].includes(arg));
  if (paths.length<1 || paths.length>2 || mediaOnly && paths.length!==2 || paths.some(path=>path.startsWith('--'))) {
    throw new Error('Usage: node web/server/cloud/migrate.mjs <sqlite-snapshot> [media-directory] [--verify-only] [--media-only]');
  }
  const [sourcePath,mediaDirectory]=paths;
  if (!mediaOnly) {
    const db=createCloudDatabase();
    try { console.table(migrateSqlite(sourcePath,db,{verifyOnly})); }
    finally { db.close(); }
  }
  if (mediaDirectory) {
    const {createVercelMediaStorage}=await import('./media.mjs');
    console.log(await migrateMedia(sourcePath,mediaDirectory,createVercelMediaStorage(),{verifyOnly}));
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try { await main(); }
  catch {
    // Database driver errors may contain credentials, URLs or row values.
    console.error('Moimin migration failed. Ensure the source snapshot, empty database, credentials and media storage are available.');
    process.exitCode=1;
  }
}
