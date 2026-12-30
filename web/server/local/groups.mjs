import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isTogetherState } from '../../src/together/repository.ts';
import { isSafeTogetherImageUrl, isTogetherPhotoAttachments, isPublicReviewPreview } from '../../src/together/contentMedia.ts';
import { isChatMemberMentions } from '../../src/together/chatMentions.ts';
import { isChatStickerId } from '../../src/together/chatExpressionContract.ts';
import { chatSharedLocationBody, isChatSharedLocation } from '../../src/together/chatSharedLocation.ts';
import { ALLOWED_MESSAGE_REACTIONS } from '../../src/together/chatActions.ts';
import { activityPlaceById, applyActivityPlaceAction } from '../../src/together/activityPlaces.ts';
import { applyActivityRepeatPreview, selectActivityParticipation, setActivityWaitlist } from '../../src/together/activityParticipation.ts';
import { createWorkspaceTools, workspaceToolActions } from './workspace-tools.mjs';
import { setGroupParticipation } from '../../src/together/model.ts';
import { isGroupJoinFields, normalizeGroupJoinFields, validateGroupJoinDraft } from '../../src/together/groupJoining.ts';
import { createTemporaryRoom, closeTemporaryRoom, restoreTemporaryRoom, expireTemporaryRooms } from '../../src/together/temporaryRooms.ts';
import { createSettlements } from './settlements.mjs';
import { isAlbumMp4 } from './album-video.mjs';
import { attachmentLabel, isChatAttachmentMime, safeChatAttachmentName, MAX_CHAT_ATTACHMENT_BYTES } from '../../src/together/chatAttachments.ts';
import { createSharedActivityExtras, activityExtraActions } from './shared-activity-extras.mjs';
import { isTogetherPlaceFeedback, isTogetherPlaceMenu } from '../../src/together/businessAssessments.ts';
import { createOperatorSchema } from './operator-moderation.mjs';
import { createOperatorChatSchema, recordPublicChat } from './operator-chat-reports.mjs';
import { createPlaceControlSchema } from './operator-place-controls.mjs';
import { accountRestriction, visibleContent, visibleEntry, visibleGroup, visibleMedia, visibleMessageAttachment } from './operator-visibility.mjs';

export function check(ok, status = 400, code = '22023') {
  if (!ok) throw Object.assign(new Error(code), { status, code });
}
const allowed = ok => check(ok, 403, '42501');
const current = ok => check(ok, 409, '40001');
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x) && !['__proto__','constructor','prototype'].includes(x);
const uuid = x => typeof x === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
const text = (x, max, required = false) => {
  check(typeof x === 'string' && x.length <= max && (!required || x.trim()) && !x.includes('\0'));
  return x;
};
const compact = object => JSON.parse(JSON.stringify(object));
const pick = (object, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(object, k)).map(k => [k, object[k]]));
const now = () => new Date().toISOString();
const today = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const active = item => item.status==='PLANNED' && (item.endDate || item.date || today())>=today();
const empty = { schemaVersion:1, groups:[], members:[], activities:[], messages:[], notices:[], tasks:[], polls:[],
  posts:[], media:[], invites:[], applications:[], sharedJournals:[], mutedRooms:[], readCursors:{} };
const validate = (key, row) => check(isTogetherState({ ...empty, [key]: [compact(row)] }));
const encode = (data, max = 512000) => {
  const s = JSON.stringify(data);
  check(Buffer.byteLength(s) <= max && !/data:(?:image|video|application)\/[^,]{1,100};base64,/i.test(s));
  return s;
};

// All metadata commits together. Only immutable byte objects live outside SQLite.
// Garbage is queued by a transactional trigger and retried after a restart.
export function createGroups(db, objects, options = {}) {
  const storage = options.storage;
  if (!storage) mkdirSync(objects, { recursive:true, mode:0o700 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS clubs(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), published INTEGER NOT NULL,
      revision INTEGER NOT NULL, created TEXT NOT NULL, profile TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS club_owner ON clubs(owner);
    CREATE INDEX IF NOT EXISTS club_public ON clubs(published, created DESC);
    CREATE TABLE IF NOT EXISTS people(
      gid TEXT REFERENCES clubs ON DELETE CASCADE, uid TEXT REFERENCES users ON DELETE CASCADE,
      status TEXT NOT NULL, nickname TEXT NOT NULL, intro TEXT NOT NULL, mode TEXT NOT NULL, created TEXT NOT NULL,
      PRIMARY KEY(gid,uid)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS member_clubs ON people(uid,status,gid);
    CREATE TABLE IF NOT EXISTS join_profiles(
      gid TEXT NOT NULL, uid TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(gid,uid),
      FOREIGN KEY(gid,uid) REFERENCES people(gid,uid) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS appointments(
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS appointment_club ON appointments(gid);
    CREATE TABLE IF NOT EXISTS group_invites(
      gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, aid TEXT NOT NULL,
      digest TEXT NOT NULL UNIQUE, issuer TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL, accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      consumed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(gid,aid)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS entries(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE,
      aid TEXT NOT NULL, kind TEXT NOT NULL, author TEXT REFERENCES users ON DELETE SET NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS entry_room ON entries(gid,kind,aid,seq);
    CREATE INDEX IF NOT EXISTS entry_group ON entries(gid,kind,seq);
    CREATE INDEX IF NOT EXISTS entry_author ON entries(author);
    CREATE TABLE IF NOT EXISTS public_review_previews(
      post TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
      gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
      author TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL, excerpt TEXT NOT NULL, published_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS public_review_group ON public_review_previews(gid,published_at DESC);
    CREATE TABLE IF NOT EXISTS chat_reads(
      gid TEXT NOT NULL, aid TEXT NOT NULL, uid TEXT NOT NULL, seq INTEGER NOT NULL,
      PRIMARY KEY(gid,aid,uid), FOREIGN KEY(gid,uid) REFERENCES people(gid,uid) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS comments(
      id TEXT PRIMARY KEY, post TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      uid TEXT REFERENCES users ON DELETE SET NULL, parent TEXT, body TEXT NOT NULL, created TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS post_comments ON comments(post,created);
    CREATE INDEX IF NOT EXISTS comment_owner ON comments(uid);
    CREATE TABLE IF NOT EXISTS marks(
      entry TEXT REFERENCES entries(id) ON DELETE CASCADE, uid TEXT REFERENCES users ON DELETE CASCADE,
      emoji TEXT NOT NULL, PRIMARY KEY(entry,uid,emoji)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS marks_member ON marks(uid);
    CREATE TABLE IF NOT EXISTS mention_refs(
      uid TEXT REFERENCES users ON DELETE CASCADE, entry TEXT REFERENCES entries(id) ON DELETE CASCADE,
      PRIMARY KEY(uid,entry)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mention_entry ON mention_refs(entry);
    CREATE INDEX IF NOT EXISTS appointments_lead ON appointments(json_extract(payload,'$.leadId'));
    CREATE TABLE IF NOT EXISTS media(
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
      ref TEXT NOT NULL, mime TEXT NOT NULL, caption TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS media_scope ON media(gid,ref);
    CREATE INDEX IF NOT EXISTS media_owner ON media(uid);
    CREATE TABLE IF NOT EXISTS garbage(id TEXT PRIMARY KEY) STRICT;
    CREATE TRIGGER IF NOT EXISTS gc_media AFTER DELETE ON media BEGIN INSERT OR IGNORE INTO garbage VALUES(old.id); END;
    CREATE TABLE IF NOT EXISTS reports(
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, reporter TEXT REFERENCES users ON DELETE SET NULL,
      kind TEXT NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL, created TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN', UNIQUE(reporter,kind,target)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS report_group ON reports(gid);
    CREATE INDEX IF NOT EXISTS report_queue ON reports(status,created,id);
    CREATE INDEX IF NOT EXISTS people_by_status ON people(gid,status);
    CREATE INDEX IF NOT EXISTS group_posts ON entries(gid,kind,author);
    CREATE INDEX IF NOT EXISTS appointments_gid ON appointments(gid,id);
  `);
  createOperatorSchema(db);
  createOperatorChatSchema(db);
  createPlaceControlSchema(db);
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const workspaceTools = createWorkspaceTools(db, {check,allowed,current,id,uuid,text,encode,validate,active,member:(gid,uid)=>member(gid,uid),setVenueCoordinates,catalogPlaces,shareBusinessPlace,photo});
  const activityExtras = createSharedActivityExtras(db,{check,allowed,current,encode,validate,member:(gid,uid)=>member(gid,uid),setVenueCoordinates,catalogPlaces,shareBusinessPlace,participationState,photo});
  function garbage() {
    // An ambiguous remote commit must never delete an object with committed metadata.
    return all('SELECT id FROM garbage WHERE NOT EXISTS (SELECT 1 FROM media WHERE media.id=garbage.id) LIMIT 200');
  }
  async function collectCloud() {
    const keys=garbage().map(row=>row.id).filter(uuid);
    if (storage.removeMany && keys.length) {
      try { await storage.removeMany(keys); } catch { return; }
      for (const key of keys) run('DELETE FROM garbage WHERE id=?',key);
    } else for (const key of keys) {
      try { await storage.remove(key); } catch { continue; }
      run('DELETE FROM garbage WHERE id=?',key);
    }
  }
  function collect() {
    if (storage) return collectCloud();
    for (const {id:key} of garbage()) {
      if (!uuid(key)) continue;
      try { unlinkSync(join(objects,key)); } catch (err) { if (err.code !== 'ENOENT') continue; }
      run('DELETE FROM garbage WHERE id=?',key);
    }
  }
  async function reconcileOrphans(cursor) {
    if (!storage?.list) return;
    // A process can disappear after uploading a file but before committing its row.
    // Only inspect old objects, so another instance's current upload is never reclaimed.
    const cutoff = Date.now() - 24*60*60*1000;
    for (let pageIndex=0; pageIndex<10; pageIndex++) {
      const page = await storage.list(cursor);
      for (const item of page.objects) {
        if (uuid(item.key) && item.uploadedAt < cutoff && !one('SELECT 1 FROM media WHERE id=?',item.key)) {
          run('INSERT OR IGNORE INTO garbage VALUES(?)',item.key);
        }
      }
      cursor = page.cursor;
      if (!cursor) return;
    }
    return cursor;
  }
  if (!storage) {
    for (const key of readdirSync(objects)) {
      if (uuid(key) && !one('SELECT 1 FROM media WHERE id=?',key)) run('INSERT OR IGNORE INTO garbage VALUES(?)',key);
    }
    collect();
  }
  const membershipForRead = db.prepare(`SELECT 1 FROM people p JOIN clubs c ON c.id=p.gid
    WHERE p.gid=? AND p.uid=? AND p.status='APPROVED'
      AND (c.owner=p.uid OR coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH')`);
  const member = (gid,uid) => !!uid && !!membershipForRead.get(gid,uid);
  const groupVisibility=db.prepare(`SELECT ${visibleGroup('key.gid')} AS visible FROM (SELECT ? AS gid) key`);
  const contentVisibility=db.prepare(`SELECT ${visibleContent('key.gid','key.kind','key.id')} AS visible FROM (SELECT ? AS gid, ? AS kind, ? AS id) key`);
  const publicHidden=gid=>!groupVisibility.get(gid).visible;
  const contentHidden=(gid,kind,key)=>!contentVisibility.get(gid,kind,key).visible;
  const restriction=uid=>accountRestriction(db,uid,options.now);
  const profileManagers = g => JSON.parse(g.profile).managerIds ?? [];
  const manager = (g,uid) => member(g.id,uid) && (g.owner===uid || profileManagers(g).includes(uid));
  function removeManager(gid, uid) {
    const g=one('SELECT * FROM clubs WHERE id=?',gid), profile=JSON.parse(g.profile);
    if (!profile.managerIds?.includes(uid)) return;
    profile.managerIds=profile.managerIds.filter(id=>id!==uid);
    run('DELETE FROM group_invites WHERE gid=? AND issuer=?',gid,uid);
    run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode(profile),gid);
  }
  const settlements = createSettlements(db,{check,member,replacePhoto:cover});
  async function media(key, uid) {
    check(uuid(key),404);
    const item = one(`SELECT m.*, c.published AND ${visibleGroup('c.id')} AS published FROM media m
      JOIN clubs c ON m.gid=c.id WHERE m.id=? AND ${visibleMedia('m')}`,key);
    check(item && (item.ref==='cover' && item.published || member(item.gid,uid))
      && (!item.ref.startsWith('avatar:') || member(item.gid,item.uid)),404);
    try {
      const data = storage ? await storage.read(key,{retryMissing:true}) : await readFile(join(objects,key));
      check(data,404,'PHOTO_NOT_FOUND');
      return { mime:item.mime, data };
    } catch (err) {
      if (err.code==='ENOENT') check(false,404,'PHOTO_NOT_FOUND');
      throw err;
    }
  }
  let staged;
  function storePhoto(gid, uid, ref, data, mime, caption='', key=randomUUID()) {
    check(uuid(key));
    if (storage) staged.push({key,data,mime});
    else {
      writeFileSync(join(objects,key),data,{flag:'wx',mode:0o600});
      staged.push(key);
    }
    run('INSERT INTO media VALUES(?,?,?,?,?,?)',key,gid,uid,ref,mime,text(caption,300));
    return '/api/media/'+key;
  }
  function photo(gid, uid, ref, url, caption='') {
    if (!url) return '';
    check(isSafeTogetherImageUrl(url));
    if (url.startsWith('/api/media/')) {
      allowed(one('SELECT 1 FROM media WHERE id=? AND gid=? AND ref=?',url.slice(11),gid,ref));
      return url;
    }
    if (!url.startsWith('data:')) {
      check(!ref.startsWith('post:') && (/^https:\/\//.test(url) || /^\/(media|assets)\//.test(url)));
      return url;
    }
    const mime=url.slice(5,url.indexOf(';'));
    const data=Buffer.from(url.slice(url.indexOf(',')+1),'base64');
    return storePhoto(gid,uid,ref,data,mime,caption);
  }
  function cover(gid,uid,ref,url) {
    const link=photo(gid,uid,ref,url);
    run('DELETE FROM media WHERE gid=? AND ref=? AND id<>?',gid,ref,link.startsWith('/api/media/')?link.slice(11):'');
    return link;
  }
  function comments(gid,key) {
    return all(`SELECT c.id,c.uid,c.parent,c.body,c.created FROM comments c WHERE c.post=?
      AND ${visibleContent('?',"'COMMENT'",'c.id')}
      AND (c.parent IS NULL OR ${visibleContent('?',"'COMMENT'",'c.parent')}) ORDER BY c.created,c.rowid LIMIT 200`,key,gid,gid)
      .map(c=>({id:c.id,authorId:c.uid || 'former-member',body:c.uid?c.body:'삭제된 댓글입니다.',createdAt:c.created,parentId:c.parent || undefined}));
  }
  const replySource = db.prepare(`SELECT e.author,e.payload FROM entries e WHERE e.id=? AND e.gid=? AND e.aid=? AND e.kind='messages'
    AND ${visibleEntry('e')} AND ${visibleMessageAttachment('e')}`);
  function replyPreview(row, originalId, originals) {
    const original = originals ? originals.get(originalId) : replySource.get(originalId, row.gid, row.aid);
    if (originals && (original?.gid!==row.gid || original.aid!==row.aid)) return undefined;
    if (!original) return undefined;
    const source = JSON.parse(original.payload);
    if (source.deleted || !original.author) return { deleted: true };
    const body = source.body.replace(/\s+/gu, ' ').trim();
    const preview = body || (source.stickerId ? '이모티콘' : '메시지');
    return { authorId: original.author, text: preview.slice(0, 240).replace(/[\ud800-\udbff]$/u, '').trimEnd(), deleted: false };
  }
  function detail(row, batch) {
    const item=JSON.parse(row.payload);
    delete item.requestDigest;
    const marks=batch ? batch.marks.get(row.id) || [] : all('SELECT uid,emoji FROM marks WHERE entry=?',row.id);
    if (row.kind==='posts') {
      item.likes=marks.map(mark=>mark.uid);
      item.comments=comments(row.gid,row.id);
      const photo = one(`SELECT m.id,m.caption,count(*) OVER () AS count FROM media m WHERE m.gid=? AND m.ref=?
        AND ${visibleMedia('m')} ORDER BY m.rowid LIMIT 1`,row.gid,'post:'+row.id);
      item.photoCount=photo?.count ?? 0;
      if (photo) item.previewPhoto={id:photo.id,url:'/api/media/'+photo.id,caption:photo.caption};
    } else if (!item.deleted && marks.length) {
      item.reactions={};
      for(const mark of marks) (item.reactions[mark.emoji]??=[]).push(mark.uid);
    }
    if (row.kind==='messages' && item.attachment?.url?.startsWith('/api/media/')
      && contentHidden(row.gid,'MEDIA',item.attachment.url.slice(11))) {
      delete item.attachment;
      item.body='운영 정책에 따라 첨부파일을 숨겼습니다.';
    }
    const preview = row.kind === 'messages' && !item.deleted && uuid(item.replyToMessageId)
      ? replyPreview(row, item.replyToMessageId, batch?.originals) : undefined;
    return compact({...item, authorId:row.author || 'former-member', replyPreview:preview});
  }
  function page(gid,aid,kind,before,after,limit=30) {
    check(['messages','posts'].includes(kind) && Number.isSafeInteger(limit) && limit>0 && limit<=30 && !(before && after));
    const scoped=kind==='messages'||!!aid;
    const params=scoped?[gid,kind,aid]:[gid,kind];
    const scope='gid=? AND kind=?'+(scoped?' AND aid=?':'');
    let cursor='';
    if (before || after) {
      check(id(before || after));
      const entry=one('SELECT seq FROM entries WHERE id=? AND '+scope,before || after,...params);
      current(entry);
      params.push(entry.seq);
      cursor=after?' AND seq>?':' AND seq<?';
    }
    const rows=all(`SELECT e.* FROM entries e WHERE ${scope}${cursor} AND ${visibleEntry('e')}
      ORDER BY e.seq ${after?'ASC':'DESC'} LIMIT ?`,...params,limit+1);
    const items=rows.slice(0,limit).map(row=>detail(row));
    if (!after && kind==='messages') items.reverse();
    return {items,hasMore:rows.length>limit};
  }
  function indexRows(rows,key) {
    const groups=new Map();
    for(const row of rows) {
      if(!groups.has(row[key])) groups.set(row[key],[]);
      groups.get(row[key]).push(row);
    }
    return groups;
  }
  function messagePreviews(rows) {
    if(!rows.length) return new Map();
    const ids=JSON.stringify(rows.map(row=>row.id));
    const marks=indexRows(all(`SELECT entry,uid,emoji FROM marks
      WHERE entry IN (SELECT value FROM json_each(?)) ORDER BY entry,uid,emoji`,ids),'entry');
    const originals=new Map(all(`SELECT DISTINCT original.id,original.gid,original.aid,original.author,original.payload
      FROM entries reply JOIN entries original ON original.id=json_extract(reply.payload,'$.replyToMessageId')
        AND original.gid=reply.gid AND original.aid=reply.aid AND original.kind='messages'
      WHERE reply.id IN (SELECT value FROM json_each(?)) AND ${visibleEntry('original')} AND ${visibleMessageAttachment('original')}`,ids).map(row=>[row.id,row]));
    return new Map(rows.map(row=>[row.id,detail(row,{marks,originals})]));
  }
  // The selected room list is already authorized. Retrieve a bounded unread
  // count and at most one latest message per room in one database round trip.
  function roomSummaries(rooms,uid,withPreviews) {
    if(!rooms.length) return new Map();
    const rows=all(`WITH rooms AS (
      SELECT json_extract(value,'$[0]') AS gid,json_extract(value,'$[1]') AS aid FROM json_each(?)
    ) SELECT rooms.gid AS roomGid,rooms.aid AS roomAid,
      (SELECT count(*) FROM (SELECT 1 FROM entries e WHERE e.gid=rooms.gid AND e.aid=rooms.aid AND e.kind='messages'
        AND e.seq>coalesce((SELECT seq FROM chat_reads WHERE gid=rooms.gid AND aid=rooms.aid AND uid=?),0)
        AND e.author IS NOT NULL AND e.author<>? AND ${visibleEntry('e')} ORDER BY e.seq DESC LIMIT 100)) AS unread
      ${withPreviews?',latest.*':''} FROM rooms
      ${withPreviews?`LEFT JOIN entries latest ON latest.seq=(SELECT e.seq FROM entries e
        WHERE e.gid=rooms.gid AND e.aid=rooms.aid AND e.kind='messages' AND ${visibleEntry('e')} ORDER BY e.seq DESC LIMIT 1)`:''}`,
      JSON.stringify(rooms),uid,uid);
    const previews=withPreviews?messagePreviews(rows.filter(row=>row.id)):new Map();
    return new Map(rows.map(row=>[row.roomGid+':'+row.roomAid,{unread:row.unread,message:previews.get(row.id)}]));
  }
  function markRead(gid, aid, uid, messageId) {
    check((!aid || id(aid)) && uuid(messageId));
    if (aid) check(one('SELECT 1 FROM appointments WHERE gid=? AND id=?',gid,aid),404,'P0002');
    const message = one(`SELECT e.seq FROM entries e WHERE e.gid=? AND e.aid=? AND e.id=? AND e.kind='messages' AND ${visibleEntry('e')}`,gid,aid,messageId);
    check(message,404,'P0002');
    run('INSERT INTO chat_reads VALUES(?,?,?,?) ON CONFLICT(gid,aid,uid)'
      + ' DO UPDATE SET seq=excluded.seq WHERE excluded.seq>chat_reads.seq',gid,aid,uid,message.seq);
  }
  function groupFeed(uid,gid,roomTools=false) {
    const visibility=visibleGroup('c.id');
    const coverId="substr(json_extract(c.profile,'$.cover'),12)";
    const select=`SELECT c.*,p.status AS actorStatus,NOT (${visibility}) AS operatorHidden,
      NOT (${visibleContent('c.id',"'MEDIA'",coverId)}) AS operatorCoverHidden
      FROM clubs c LEFT JOIN people p ON p.gid=c.id AND p.uid=?`;
    const rows=gid ? all(select+' WHERE c.id=?',uid,gid)
      : all(select+` WHERE (c.published=1 AND ${visibility}) OR p.status='APPROVED' ORDER BY coalesce(p.status='APPROVED',0) DESC,c.created DESC LIMIT 300`,uid);
    const groups=rows.flatMap(g=>{
      const { interestPlaceIds, managerIds: storedManagers = [], standaloneCreationDigest: _creation, ...profile }=JSON.parse(g.profile);
      const joined=!!uid && g.actorStatus==='APPROVED' && (g.owner===uid || profile.temporaryRoom?.disposition!=='TRASH');
      if (!joined && (!g.published || g.operatorHidden) || g.actorStatus==='BLOCKED') return [];
      const owner=joined && (g.owner===uid || storedManagers.includes(uid));
      return [{g,profile,joined,owner,storedManagers,interestPlaceIds}];
    });
    if(!groups.length) return [];
    const ids=JSON.stringify(groups.map(({g})=>g.id));
    const joined=groups.filter(group=>group.joined).map(({g})=>g.id);
    const owners=groups.filter(group=>group.owner).map(({g})=>g.id);
    const publicIds=groups.filter(({g})=>g.published && !g.operatorHidden).map(({g})=>g.id);
    const accountLimit=restriction(uid);
    const membersByGroup=indexRows(joined.length?all(`
        SELECT p.gid,p.uid AS id,CASE WHEN json_extract(c.profile,'$.kind') IN ('HOBBY','GUIDE')
          THEN coalesce(nullif(p.nickname,''),u.display_name) ELSE u.display_name END AS name,
          (SELECT '/api/media/' || m.id FROM media m WHERE m.gid=p.gid AND m.uid=p.uid AND m.ref='avatar:' || p.uid
            AND ${visibleMedia('m')} ORDER BY m.rowid DESC LIMIT 1) AS avatar
        FROM people p JOIN users u ON u.id=p.uid JOIN clubs c ON c.id=p.gid
        WHERE p.gid IN (SELECT value FROM json_each(?)) AND p.status='APPROVED'
        ORDER BY p.gid,p.rowid`,JSON.stringify(joined)):[],'gid');
    const applicationsByGroup=indexRows(uid?all(`SELECT gid,userId,name,status,message,joinMode,createdAt,payload FROM (
        SELECT p.gid,p.uid AS userId,p.nickname AS name,p.status,p.intro AS message,p.mode AS joinMode,p.created AS createdAt,j.payload,
          row_number() OVER (PARTITION BY p.gid ORDER BY (p.status='PENDING') DESC,p.created DESC,p.uid) AS rank
        FROM people p LEFT JOIN join_profiles j ON p.gid=j.gid AND p.uid=j.uid
        WHERE p.gid IN (SELECT value FROM json_each(?)) AND p.mode='APPROVAL' AND p.status IN ('PENDING','APPROVED','DECLINED')
          AND (p.uid=? OR p.gid IN (SELECT value FROM json_each(?)))
      ) WHERE rank<=300 ORDER BY gid,rank`,ids,uid,JSON.stringify(owners)):[],'gid');
    const reviewsByGroup=indexRows(publicIds.length?all(`SELECT gid,title,excerpt,publishedAt FROM (
        SELECT r.gid,r.title,r.excerpt,r.published_at AS publishedAt,
          row_number() OVER (PARTITION BY r.gid ORDER BY r.published_at DESC) AS rank
        FROM public_review_previews r JOIN people p ON p.gid=r.gid AND p.uid=r.author AND p.status='APPROVED'
        WHERE r.gid IN (SELECT value FROM json_each(?)) AND ${visibleContent('r.gid',"'POST'",'r.post')}
          AND NOT EXISTS(SELECT 1 FROM operator_review_hides h WHERE h.review_id=r.post)
      ) WHERE rank<=6 ORDER BY gid,rank`,JSON.stringify(publicIds)):[],'gid');
    const counts=new Map(all(`SELECT gid,count(*) AS n FROM people
      WHERE gid IN (SELECT value FROM json_each(?)) AND status='APPROVED' GROUP BY gid`,ids).map(row=>[row.gid,row.n]));
    const blockedByGroup=indexRows(owners.length?all(`SELECT p.gid,p.uid AS id,coalesce(nullif(p.nickname,''),u.display_name) AS name
      FROM people p JOIN users u ON p.uid=u.id
      WHERE p.gid IN (SELECT value FROM json_each(?)) AND p.status='BLOCKED' ORDER BY p.gid,p.rowid`,JSON.stringify(owners)):[],'gid');
    const summaries=roomSummaries(joined.map(id=>[id,'']),uid,!gid);
    return groups.map(({g,profile,joined,owner,storedManagers,interestPlaceIds})=>{
      const members=(membersByGroup.get(g.id)||[]).map(({gid,...row})=>compact({...row,avatar:row.avatar || undefined}));
      const applications=(applicationsByGroup.get(g.id)||[]).map(({gid,payload,...a})=>({...a,id:g.id+':'+a.userId,groupId:g.id,...(payload ? JSON.parse(payload) : {})}));
      const publicReviews=(reviewsByGroup.get(g.id)||[]).map(({gid,...review})=>review);
      const blockedMembers=(blockedByGroup.get(g.id)||[]).map(({gid,...person})=>person);
      const summary=summaries.get(g.id+':');
      if (g.operatorCoverHidden) profile.cover='';
      const hidden=g.operatorHidden ? {visibility:'PRIVATE',promotionPublished:false,operatorHidden:true} : {};
      return {...profile,...hidden,id:g.id,ownerId:g.owner,published:!!g.published && !g.operatorHidden,revision:g.revision,createdAt:g.created,publicReviews,
        members,applications,managerIds:joined ? storedManagers.filter(id=>id!==g.owner && members.some(person=>person.id===id)) : [],memberCount:counts.get(g.id)??0,
        blockedMemberIds:blockedMembers.map(person=>person.id),...(owner?{blockedMembers}:{}),
        ...(accountLimit ? {accountRestrictedUntil:accountLimit.expiresAt} : {}),
        messages:joined?(gid?page(g.id,'','messages',null,null,30).items:summary?.message?[summary.message]:[]):[],
        ...(joined ? {interestPlaceIds:interestPlaceIds ?? [], unread:summary.unread} : {}),
        ...(joined && gid && roomTools ? {roomTools:workspaceTools.feed(gid,'',uid,true)} : {})};
    });
  }
  function membershipRequests(uid) {
    const received = all("SELECT c.id AS groupId, json_extract(c.profile,'$.name') AS name,"
      + " sum(p.status='PENDING') AS pending, sum(p.status<>'PENDING') AS processed"
      + " FROM clubs c JOIN people p ON p.gid=c.id WHERE (c.owner=? OR EXISTS(SELECT 1 FROM json_each(c.profile,'$.managerIds') j JOIN people m ON m.gid=c.id AND m.uid=j.value AND m.status='APPROVED' WHERE j.value=?)) AND p.mode='APPROVAL'"
      + " AND p.status IN ('PENDING','APPROVED','DECLINED') GROUP BY c.id"
      + ' ORDER BY pending DESC, c.created DESC, c.id LIMIT 150',uid,uid);
    const open=`(c.published=1 AND ${visibleGroup('c.id')} OR p.status='APPROVED')`;
    const sent = all("SELECT c.id AS groupId, p.status, p.created AS createdAt,"
      + ` ${open} AS openable,`
      + ` CASE WHEN ${open} THEN json_extract(c.profile,'$.name')`
      + " ELSE '공개가 종료된 모임' END AS name"
      + " FROM people p JOIN clubs c ON c.id=p.gid WHERE p.uid=? AND p.mode='APPROVAL'"
      + " AND p.status IN ('PENDING','APPROVED','DECLINED')"
      + " ORDER BY (p.status='PENDING') DESC, p.created DESC, c.id LIMIT 300",uid);
    return {received, sent:sent.map(row=>({...row,openable:!!row.openable}))};
  }
  const inviteDigest = token => {
    check(typeof token==='string' && /^[a-f0-9]{64}$/.test(token));
    return createHash('sha256').update(token,'ascii').digest('hex');
  };
  function inviteInfo(gid, token, uid) {
    const invite=one(`
      SELECT i.*, c.id, c.owner, c.profile FROM group_invites i JOIN clubs c ON c.id=i.gid
      WHERE i.digest=? AND i.gid=? AND i.expires>?
    `,inviteDigest(token),gid,Date.now());
    check(invite && manager(invite,invite.issuer) && !JSON.parse(invite.profile).archived
      && (!invite.consumed || invite.issuer===uid || invite.accepted_by===uid && member(gid,uid)),404,'P0002');
    check(!publicHidden(gid) || member(gid,uid),404,'P0002');
    allowed(!one("SELECT 1 FROM people WHERE gid=? AND uid=? AND status='BLOCKED'",gid,uid));
    const activity=invite.aid ? one('SELECT payload FROM appointments WHERE gid=? AND id=?',gid,invite.aid) : null;
    const appointment=activity ? JSON.parse(activity.payload) : undefined;
    check(!invite.aid || appointment && active(appointment),404,'P0002');
    return { invite, appointment };
  }
  function manageInvite(g, actor, action, d) {
    if (action==='accept-invite') {
      const { invite }=inviteInfo(g.id,d.token,actor.id);
      if (member(g.id,actor.id)) return invite.aid;
      current(!invite.consumed);
      const changed=run('UPDATE group_invites SET consumed=1,accepted_by=? WHERE gid=? AND aid=? AND consumed=0',
        actor.id,g.id,invite.aid).changes;
      current(changed);
      run("INSERT OR REPLACE INTO people VALUES(?,?,'APPROVED',?,'','DIRECT',?)",g.id,actor.id,text(actor.displayName.slice(0,40).replace(/[\ud800-\udbff]$/u,''),40,true),now());
      return invite.aid;
    }
    allowed(manager(g,actor.id));
    const digest=inviteDigest(d.token);
    if (action==='revoke-invite') {
      const previous=one('SELECT aid FROM group_invites WHERE gid=? AND digest=?',g.id,digest);
      check(previous,404,'P0002');
      run('DELETE FROM group_invites WHERE gid=? AND digest=?',g.id,digest);
      return previous.aid;
    }
    const aid=d.activityId || '';
    const profile=JSON.parse(g.profile);
    check(!aid || id(aid));
    allowed(!profile.archived && !publicHidden(g.id) && (profile.spaceType!=='ACTIVITY' || aid));
    if (aid) {
      const activity=one('SELECT payload FROM appointments WHERE gid=? AND id=?',g.id,aid);
      check(activity && active(JSON.parse(activity.payload)),404,'P0002');
    }
    const previous=one('SELECT digest FROM group_invites WHERE gid=? AND aid=?',g.id,aid);
    if (previous?.digest===digest) return aid;
    check(!one('SELECT 1 FROM group_invites WHERE digest=?',digest),409,'40001');
    run(`INSERT INTO group_invites(gid,aid,digest,issuer,expires) VALUES(?,?,?,?,?)
      ON CONFLICT(gid,aid) DO UPDATE SET digest=excluded.digest,issuer=excluded.issuer,
      expires=excluded.expires,consumed=0,accepted_by=NULL`,g.id,aid,digest,actor.id,Date.now()+7*86400000);
    return aid;
  }
  function read(name,args,uid) {
    const gid=args.p_group_id || '', aid=args.p_activity_id || '';
    check((!gid||id(gid)) && (!aid||id(aid)));
    if(name==='moimin_group_feed') return groupFeed(uid,gid,args.p_room_tools===true);
    allowed(uid);
    if(name==='moimin_room_profile_presets') {
      check(!gid && !aid);
      return all(`SELECT coalesce(nullif(p.nickname,''),u.display_name) nickname,
        coalesce((SELECT '/api/media/' || m.id FROM media m WHERE m.gid=p.gid AND m.uid=p.uid AND m.ref='avatar:' || p.uid
          AND ${visibleMedia('m')} ORDER BY m.rowid DESC LIMIT 1),'') avatar
        FROM people p JOIN clubs c ON c.id=p.gid JOIN users u ON u.id=p.uid
        WHERE p.uid=? AND p.status='APPROVED' AND json_extract(c.profile,'$.kind') IN ('HOBBY','GUIDE')
          AND coalesce(json_extract(c.profile,'$.archived'),0)=0 AND coalesce(json_extract(c.profile,'$.spaceType'),'GROUP')<>'ACTIVITY'
        ORDER BY p.created DESC,p.gid LIMIT 8`,uid);
    }
    if(name==='moimin_group_invite') {
      check(gid && !aid);
      const { invite, appointment }=inviteInfo(gid,args.p_token,uid);
      const {name}=JSON.parse(invite.profile);
      return { groupId:gid,name,expiresAt:new Date(invite.expires).toISOString(),
        owner:invite.issuer===uid,alreadyMember:member(gid,uid),used:Boolean(invite.consumed),
        ...(appointment ? { activityId:appointment.id, activityTitle:appointment.title } : {}) };
    }
    if (name==='moimin_settlement_ledger') return settlements.read(gid,aid,uid);
    if (name==='moimin_settlement_history') return settlements.history(gid,aid,uid,args.p_month);
    if (name==='moimin_settlement_estimate') return settlements.estimate(gid,aid,uid,{
      people:args.p_people,lines:args.p_lines,reservePercent:args.p_reserve_percent,
    });
    if(name==='moimin_membership_requests') {
      check(!gid && !aid);
      return membershipRequests(uid);
    }
    if(name==='moimin_workspace_feed') {
      // Older appointments stored the journey without a kind. Keep its inferred
      // label when the lightweight feed omits the journey itself.
      const typedPayload="CASE WHEN json_extract(a.payload,'$.kind') IN ('MEETUP','TRIP') THEN a.payload ELSE json_set(a.payload,'$.kind',CASE WHEN json_type(a.payload,'$.journey')='object' THEN 'TRIP' ELSE 'MEETUP' END) END";
      const projection=aid ? typedPayload : `json_remove(${typedPayload},'$.journey')`;
      const activities=all('SELECT '+projection+" AS payload FROM appointments a JOIN people p ON p.gid=a.gid JOIN clubs c ON c.id=a.gid WHERE p.uid=? AND p.status='APPROVED' AND (c.owner=p.uid OR coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH') "+(aid?'AND a.id=? ':'')+(gid?'AND a.gid=? ':'')+'ORDER BY a.rowid DESC LIMIT 150',uid,...(aid?[aid]:[]),...(gid?[gid]:[])).map(a=>JSON.parse(a.payload));
      const group=gid || activities[0]?.groupId || '';
      const access=(gid || aid) && member(group,uid) && (!aid || activities.length);
      const summaries=roomSummaries(activities.map(a=>[a.groupId,a.id]),uid,!gid&&!aid);
      const previews=!gid && !aid ? activities.flatMap(a=>{
        const message=summaries.get(a.groupId+':'+a.id)?.message;
        return message?[message]:[];
      }) : [];
      const media=access?all(`SELECT e.id,e.payload,e.author FROM entries e WHERE e.gid=? AND e.kind='album'
        AND ${visibleEntry('e')} ${aid?'AND e.aid=? ':''} ORDER BY e.seq DESC LIMIT 60`,group,...(aid?[aid]:[]))
        .map(row=>{const {uploadId,uploadDigest,...item}=JSON.parse(row.payload);return {...item,authorId:row.author,comments:comments(group,row.id)};}).reverse():[];
      const {tasks,polls,games,challenges}=workspaceTools.feed(gid||aid ? group : '',aid,uid,access);
      const venueRows=(table,valid)=>access&&one('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=?',table)?all(`SELECT v.payload FROM ${table} v JOIN people p ON p.gid=v.gid AND p.uid=v.uid WHERE v.gid=? AND p.status='APPROVED' ${aid?'AND v.aid=?':''} ORDER BY v.updated DESC LIMIT 300`,group,...(aid?[aid]:[])).map(row=>JSON.parse(row.payload)).filter(valid):[];
      return {activities:activities.map(a=>({...a,unread:summaries.get(a.groupId+':'+a.id).unread})),
        ...(tasks.length ? {tasks} : {}), ...(polls.length ? {polls} : {}), ...(games.length ? {games} : {}), ...(challenges.length ? {challenges} : {}),
        ...(access ? Object.fromEntries(Object.entries(activityExtras.feed(group,aid)).filter(([,rows])=>rows.length)) : {}),
        ...Object.fromEntries(Object.entries({placeFeedback:venueRows('venue_feedback',isTogetherPlaceFeedback),placeMenus:venueRows('venue_menus',isTogetherPlaceMenu)}).filter(([,rows])=>rows.length)),
        previews,media,posts:access?page(group,aid,'posts').items:[],messages:aid && access?page(group,aid,'messages').items:[]};
    }
    allowed(member(gid,uid));
    if(name==='moimin_activity_extras'){
      const g=one('SELECT * FROM clubs WHERE id=?',gid);check(g,404);return activityExtras.read(g,uid,aid);
    }
    if(name==='moimin_board_photos') {
      check(id(args.p_post_id));
      check(!contentHidden(gid,'POST',args.p_post_id),404,'P0002');
      return all(`SELECT m.id,m.caption FROM media m WHERE m.gid=? AND m.ref=? AND ${visibleMedia('m')} ORDER BY m.rowid`,gid,'post:'+args.p_post_id)
        .map(p=>({...p,url:'/api/media/'+p.id}));
    }
    if(name==='moimin_history') {
      check(args.p_before || args.p_after || (args.p_latest===true && args.p_limit===1));
      return page(gid,aid,args.p_kind,args.p_before,args.p_after,args.p_limit);
    }
    check(false,404);
  }
  function saveGroup(gid, actor, g, d, action) {
    if (g) allowed(manager(g,actor.id));
    if (action==='edit-group') check(g,404,'P0002');
    const previous=g ? JSON.parse(g.profile) : {};
    allowed(previous.spaceType!=='ACTIVITY');
    const published=action==='publish' || action==='edit-group' && Boolean(g.published);
    const metadata=['name','kind','region','introduction','discovery','joinFields'];
    const profile={...pick(previous,['interestPlaceIds','sampleSourceId','joinFields','managerIds']),
      ...pick(d,['name','kind','region','introduction'])};
    text(profile.name,100,true); text(profile.region,100,published); text(profile.introduction,5000,published);
    check(d.discovery && Array.isArray(d.discovery.topics));
    profile.discovery=pick(d.discovery,['topics','subtopics','district','style','recruitment','welcome','joinGuide','neighborhood','joinMode']);
    if (action==='create-group') profile.discovery.recruitment='PAUSED';
    check(['APPROVAL','DIRECT'].includes(profile.discovery.joinMode));
    if (Object.hasOwn(d,'joinFields')) {
      check(isGroupJoinFields(d.joinFields));
      profile.joinFields=d.joinFields;
    }
    if (action==='publish') {
      check(Array.isArray(d.publicActivities) && d.publicActivities.length<=30);
      profile.publicActivities=d.publicActivities.map(a=>{
        check(a && a.groupId===gid && id(a.id) && ['PLANNED','COMPLETED'].includes(a.status));
        return pick(a,['id','groupId','title','date','endDate','description','status','kind','startTime','endTime']);
      });
    } else profile.publicActivities=previous.publicActivities ?? [];
    validate('groups',{...profile,id:gid,ownerId:actor.id,memberIds:[actor.id],managerIds:[],visibility:published?'PUBLIC':'PRIVATE',
      promotionPublished:published,archived:false,cover:'',promotionActivitySnapshots:profile.publicActivities});
    if (g && action==='create-group') {
      current(!g.published && g.revision===1 && d.revision===0 && !d.cover && !previous.cover
        && JSON.stringify(pick(previous,metadata))===JSON.stringify(pick(profile,metadata)));
      return;
    }
    current(d.revision===(g?.revision ?? 0));
    if(!g) {
      run("INSERT INTO clubs VALUES(?,?,0,0,?,'{}')",gid,actor.id,now());
      run("INSERT INTO people VALUES(?,?,'APPROVED',?,'','DIRECT',?)",gid,actor.id,text(d.nickname || actor.displayName,40,true),now());
    }
    profile.cover=Object.hasOwn(d,'cover') ? cover(gid,actor.id,'cover',d.cover) : previous.cover || '';
    run('UPDATE clubs SET profile=?,published=?,revision=revision+1 WHERE id=?',encode(profile,65000),+published,gid);
    if (d.nickname) run('UPDATE people SET nickname=? WHERE gid=? AND uid=?',text(d.nickname,40,true),gid,actor.id);
  }
  function createStandalone(gid, actor, existing, input) {
    const data=input.appointment;
    check(data && typeof data==='object' && id(data.id) && data.id!==gid);
    const digest=createHash('sha256').update(JSON.stringify(input)).digest('hex');
    if (existing) {
      allowed(existing.owner===actor.id);
      const profile=JSON.parse(existing.profile);
      current(profile.spaceType==='ACTIVITY' && profile.standaloneCreationDigest===digest
        && one('SELECT 1 FROM appointments WHERE gid=? AND id=?',gid,data.id));
      return data.id;
    }
    let temporaryRoom;
    if (input.temporary !== undefined) {
      const state={ ...empty, groups:[], activities:[], members:[{id:actor.id}] };
      try { createTemporaryRoom(state,actor.id,input.temporary); } catch { check(false); }
      check(state.activities[0].title===data.title && state.activities[0].date===(data.date||'')
        && (state.activities[0].startTime||'')===(data.startTime||'') && (data.kind||'MEETUP')==='MEETUP');
      temporaryRoom=state.groups[0].temporaryRoom;
    }
    const profile={ name:text(data.title,180,true).trim(), region:text(input.region||'',100).trim(),
      introduction:text(data.description||'',5000), kind:input.kind==='FAMILY'?'FAMILY':'FRIENDS', cover:'',
      publicActivities:[], spaceType:'ACTIVITY', archived:false, standaloneCreationDigest:digest,
      discovery:{topics:['SOCIAL'],district:'',style:'NEIGHBORHOOD',recruitment:'PAUSED',welcome:'',joinGuide:'',joinMode:'APPROVAL'},
      ...(temporaryRoom && {temporaryRoom}) };
    run('INSERT INTO clubs VALUES(?,?,0,1,?,?)',gid,actor.id,now(),encode(profile));
    run("INSERT INTO people VALUES(?,?,'APPROVED',?,'','DIRECT',?)",gid,actor.id,text(actor.displayName,40,true),now());
    appointment({id:gid,owner:actor.id,profile:encode(profile)},actor.id,'create-appointment',data);
    return data.id;
  }

  function manageTemporary(g, uid, aid, action, data={}) {
    const profile=JSON.parse(g.profile);
    const rows=all('SELECT payload FROM appointments WHERE gid=? LIMIT 2',g.id);
    check(profile.temporaryRoom && rows.length===1,404,'P0002');
    const activity=JSON.parse(rows[0].payload);
    check(!aid || activity.id===aid,404,'P0002');
    const state=participationState(g,[activity]);
    const item=state.groups[0];
    Object.assign(item,{spaceType:profile.spaceType,temporaryRoom:profile.temporaryRoom,archived:Boolean(profile.archived)});
    if (action==='expire-temporary') {
      if (!expireTemporaryRooms(state)) return null;
    } else {
      allowed(g.owner===uid && member(g.id,uid));
      current(activity.revision===data.revision);
      try {
        if (action==='restore-temporary') restoreTemporaryRoom(state,uid,g.id,activity.id,data.revision);
        else closeTemporaryRoom(state,uid,g.id,activity.id,data.revision,data.disposition);
      } catch { check(false); }
    }
    profile.archived=item.archived;
    profile.temporaryRoom=item.temporaryRoom;
    run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode(profile),g.id);
    run('UPDATE appointments SET payload=? WHERE id=?',encode(activity),activity.id);
    run('DELETE FROM group_invites WHERE gid=?',g.id);
    return {groupId:g.id,activityId:activity.id,kind:action};
  }

  db.exec(`CREATE INDEX IF NOT EXISTS clubs_temporary_deadline
    ON clubs(json_extract(profile,'$.temporaryRoom.expiresAt'), id)
    WHERE json_type(profile,'$.temporaryRoom.expiresAt')='text'
      AND json_extract(profile,'$.temporaryRoom.closedAt') IS NULL`);
  const dueTemporary=db.prepare(`SELECT * FROM clubs WHERE json_type(profile,'$.temporaryRoom.expiresAt')='text'
    AND json_extract(profile,'$.temporaryRoom.expiresAt')<=?
    AND json_extract(profile,'$.temporaryRoom.closedAt') IS NULL
    ORDER BY json_extract(profile,'$.temporaryRoom.expiresAt'), id LIMIT 100`);
  function closeDueTemporary() {
    const rows=dueTemporary.all(now());
    if (!rows.length) return [];
    return transaction(()=>{
      // Another runtime may expire the same room between the first check and the write lock.
      const changes=dueTemporary.all(now()).map(g=>manageTemporary(g,'','','expire-temporary')).filter(Boolean);
      for (const change of changes) options.onChange?.(change);
      return changes;
    });
  }

  function releaseSeats(gid,uid) {
    removeManager(gid,uid);
    workspaceTools.removeMember(gid,uid);
    for (const row of all('SELECT id,payload FROM appointments WHERE gid=?',gid)) {
      const data=JSON.parse(row.payload);
      if (data.leadId!==uid && !data.editorIds.includes(uid) && !Object.hasOwn(data.participants,uid) && !data.arrivedIds.includes(uid) && !data.waitlist?.includes(uid)) continue;
      if (data.leadId===uid) {
        data.leadId='former-member';
        if (data.journey) data.journey.author='모임';
      }
      data.editorIds=data.editorIds.filter(id=>id!==uid);
      data.arrivedIds=data.arrivedIds.filter(id=>id!==uid);
      if (data.waitlist) data.waitlist=data.waitlist.filter(id=>id!==uid);
      delete data.participants[uid];
      data.revision++;
      run('UPDATE appointments SET payload=? WHERE id=?',encode(data),row.id);
    }
  }
  function membership(g,actor,action,d) {
    const gid=g.id,uid=actor.id;
    if(action==='join') {
      const {discovery,joinFields}=JSON.parse(g.profile);
      const prev=one('SELECT status FROM people WHERE gid=? AND uid=?',gid,uid);
      allowed(g.published && !publicHidden(gid) && discovery.recruitment==='OPEN' && (!prev || prev.status==='DECLINED'));
      current(d.revision===g.revision && d.joinMode===discovery.joinMode);
      let joinProfile;
      const fields=normalizeGroupJoinFields(joinFields);
      if (d.joinProfile!==undefined) {
        try { joinProfile=validateGroupJoinDraft(d.joinProfile,fields); }
        catch { check(false); }
      }
      run('INSERT OR REPLACE INTO people VALUES(?,?,?,?,?,?,?)',gid,uid,d.joinMode==='DIRECT'?'APPROVED':'PENDING',
        text((joinProfile?.nickname ?? d.nickname)?.trim() || actor.displayName,40,true),
        text((joinProfile?.introduction ?? d.message) || '',500),d.joinMode,now());
      if (joinProfile) run('INSERT INTO join_profiles VALUES(?,?,?)',gid,uid,
        encode({joinProfile,joinQuestions:fields.questions},4000));
    } else if(action==='withdraw'||action==='leave') {
      allowed(uid!==g.owner && run('DELETE FROM people WHERE gid=? AND uid=? AND status=?',gid,uid,action==='leave'?'APPROVED':'PENDING').changes);
      // A trashed temporary room hides its approved members from member().
      // Leaving still has to remove their attendance, assignments and votes.
      if(action==='leave') {releaseSeats(gid,uid);withdrawMemberPublicReviews(gid,uid);}
    } else {
      allowed(manager(g,uid));
      if(action==='unpublish') run('UPDATE clubs SET published=0,revision=revision+1 WHERE id=?',gid);
      else {
        check(uuid(d.userId) && d.userId!==uid);
        allowed(d.userId!==g.owner);
        if(action==='transfer' || action==='set-role') {
          allowed(g.owner===uid && member(gid,d.userId));
          if(action==='transfer') {
            removeManager(gid,d.userId);
            run('DELETE FROM group_invites WHERE gid=? AND issuer=?',gid,uid);
            run('UPDATE clubs SET owner=?,revision=revision+1 WHERE id=?',d.userId,gid);
          } else {
            check(['MANAGER','MEMBER'].includes(d.role));
            const profile=JSON.parse(g.profile);
            const roles=new Set(profile.managerIds ?? []);
            if(d.role==='MANAGER') { check(roles.size<100 || roles.has(d.userId)); roles.add(d.userId); }
            else if (roles.delete(d.userId)) run('DELETE FROM group_invites WHERE gid=? AND issuer=?',gid,d.userId);
            profile.managerIds=[...roles];
            run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode(profile),gid);
          }
        } else {
          allowed(g.owner===uid || !profileManagers(g).includes(d.userId));
          const steps={approve:['PENDING','APPROVED'],decline:['PENDING','DECLINED'],block:['APPROVED','BLOCKED'],unblock:['BLOCKED','DECLINED']};
          check(Object.hasOwn(steps,action));
          const [from,to]=steps[action];
          if (action==='approve') allowed(!publicHidden(gid) && !restriction(d.userId));
          if (action==='block') {releaseSeats(gid,d.userId);withdrawMemberPublicReviews(gid,d.userId);}
          current(run('UPDATE people SET status=? WHERE gid=? AND uid=? AND status=?',to,gid,d.userId,from).changes);
        }
      }
    }
  }
  function withdrawMemberPublicReviews(gid,uid) {
    run("UPDATE entries SET payload=json_remove(payload,'$.publicPreview') WHERE id IN (SELECT post FROM public_review_previews WHERE gid=? AND author=?)",gid,uid);
    run('DELETE FROM public_review_previews WHERE gid=? AND author=?',gid,uid);
  }
  function withdrawPublicReview(g,uid,postId) {
    check(id(postId));
    const entry=one("SELECT id,author,aid FROM entries WHERE gid=? AND kind='posts' AND id=?",g.id,postId);
    check(entry,404,'P0002');allowed(entry.author===uid || manager(g,uid));
    run("UPDATE entries SET payload=json_remove(payload,'$.publicPreview') WHERE id=?",entry.id);
    run('DELETE FROM public_review_previews WHERE post=?',entry.id);
    return entry.aid;
  }
  function catalogPlaces(uid) {
    const saved=one("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000");
    const places=saved ? JSON.parse(saved.payload).filter(place => place && id(place.id) && !place.personal && typeof place.name==='string') : [];
    const candidates=[...places,...(options.businessCatalog?.forUser(uid) ?? [])];
    return options.placeProjection?.(candidates) ?? candidates;
  }
  function shareBusinessPlace(uid,gid,placeId) {
    options.businessCatalog?.share(uid,gid,placeId);
  }
  function sharedChatLocation(uid, input) {
    check(isChatSharedLocation(input));
    if (input.kind==='CURRENT') return {kind:'CURRENT',name:'현재 위치',lat:input.lat,lng:input.lng};
    const place=catalogPlaces(uid).find(place=>place.id===input.placeId);
    allowed(place && !place.personal);
    check(place.locationVerified!==false);
    const cleanLabel=(value,max)=>typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,max).replace(/[\ud800-\udbff]$/u,'').trim() : '';
    const name=cleanLabel(place.name,160), address=cleanLabel(place.address,300);
    const location={kind:'PLACE',placeId:place.id,name,...(address?{address}:{}),lat:place.lat,lng:place.lng};
    check(isChatSharedLocation(location));
    return location;
  }
  function groupPlace(g, uid, d) {
    check(id(d.placeId) && typeof d.selected==='boolean');
    const profile=JSON.parse(g.profile);
    const places=profile.interestPlaceIds ?? [];
    if (places.includes(d.placeId)===d.selected) return;
    if (d.selected) {
      check(places.length<100 && catalogPlaces(uid).some(place=>place.id===d.placeId));
      shareBusinessPlace(uid,g.id,d.placeId);
      profile.interestPlaceIds=[...places,d.placeId];
    } else profile.interestPlaceIds=places.filter(placeId=>placeId!==d.placeId);
    run('UPDATE clubs SET profile=? WHERE id=?',encode(profile,65000),g.id);
  }
  function setVenueCoordinates(activity, venue) {
    for (const field of ['lat','lng','address']) {
      if (venue?.[field]===undefined) delete activity[field];
      else activity[field]=venue[field];
    }
  }
  function changeActivityPlace(g, actor, d) {
    check(id(d.activityId) && Number.isSafeInteger(d.expectedRevision));
    const row=one('SELECT payload FROM appointments WHERE id=? AND gid=?',d.activityId,g.id);
    check(row,404,'P0002');
    const activity=JSON.parse(row.payload);
    allowed(active(activity));
    // A retried proposal is already represented by its first committed card.
    if (d.type==='ADD_CANDIDATE' && id(d.placeId) && d.expectedRevision<=activity.revision &&
        activity.placeCandidateIds?.includes(d.placeId)) return;
    current(d.expectedRevision===activity.revision);
    const fields={
      ADD_CANDIDATE:['placeId'],REMOVE_CANDIDATE:['placeId'],SET_VENUE:['placeId'],
      ADD_STOP:['placeId','dayId'],REMOVE_STOP:['dayId','visitId'],MOVE_STOP:['dayId','visitId','direction'],
      SET_STOP_TIME:['dayId','visitId','time'],
    };
    check(typeof d.type==='string' && Object.hasOwn(fields,d.type));
    allowed(d.type==='ADD_CANDIDATE' || manager(g,actor.id) || activity.leadId===actor.id || activity.editorIds.includes(actor.id));
    if (fields[d.type].includes('placeId')) check(d.type==='SET_VENUE' && d.placeId===undefined || id(d.placeId));
    if (fields[d.type].includes('dayId')) check(d.type==='ADD_STOP' && d.dayId===undefined || id(d.dayId) || typeof d.dayId==='string' && /^day:\d{1,3}$/.test(d.dayId));
    if (fields[d.type].includes('visitId')) check(id(d.visitId));
    if (d.type==='MOVE_STOP') check(d.direction===1 || d.direction===-1);
    const {kind,region}=JSON.parse(g.profile);
    const state={...empty, groups:[{id:g.id,ownerId:g.owner,kind,region,memberIds:[actor.id],managerIds:profileManagers(g),archived:false}],
      members:[{id:actor.id,name:actor.displayName}], activities:[activity]};
    const places=catalogPlaces(actor.id);
    try {
      applyActivityPlaceAction(state,actor.id,{groupId:g.id,activityId:activity.id,expectedRevision:d.expectedRevision,
        type:d.type,...pick(d,fields[d.type])},places);
    } catch (error) {
      if (error?.constructor!==Error) throw error;
      check(false);
    }
    if (activity.revision===d.expectedRevision) return;
    if (['ADD_CANDIDATE','ADD_STOP','SET_VENUE'].includes(d.type) && d.placeId) shareBusinessPlace(actor.id,g.id,d.placeId);
    if (d.type==='SET_VENUE') {
      setVenueCoordinates(activity,activity.venuePlaceId ? activityPlaceById(activity,places,activity.venuePlaceId) : undefined);
    }
    validate('activities',activity);
    run('UPDATE appointments SET payload=? WHERE gid=? AND id=?',encode(activity),g.id,activity.id);
    if (d.type==='ADD_CANDIDATE') {
      // The caller runs the activity and message writes in one transaction. No client
      // title, address, private visit notes or arbitrary media enter this message.
      const place=activityPlaceById(activity,places,d.placeId);
      check(place && !place.personal);
      const name=place.name.replace(/[\r\n]+/gu,' ').trim().slice(0,160).replace(/[\ud800-\udbff]$/u,'').trim();
      check(name);
      const card={id:randomUUID(),roomId:'activity:'+activity.id,body:'장소 제안 · '+name,
        placeProposal:{name,publicPlaceId:place.id},deleted:false,createdAt:now()};
      run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'messages',?,?)",card.id,g.id,activity.id,actor.id,encode(card));
      return card.id;
    }
  }
  function participationState(g, activities) {
    const approved=all("SELECT p.uid AS id,CASE WHEN json_extract(c.profile,'$.kind') IN ('HOBBY','GUIDE') THEN coalesce(nullif(p.nickname,''),u.display_name) ELSE u.display_name END AS name FROM people p JOIN users u ON u.id=p.uid JOIN clubs c ON c.id=p.gid WHERE p.gid=? AND p.status='APPROVED'",g.id);
    return {...empty, groups:[{id:g.id,ownerId:g.owner,managerIds:profileManagers(g),memberIds:approved.map(row=>row.id),archived:false}],
      members:approved, activities};
  }
  function repeatAppointments(g, uid, d) {
    const { activityId, preview }=d;
    check(id(activityId) && preview && typeof preview==='object' && id(preview.seriesId) && preview.seriesId.length<=125
      && preview.actorId===uid && preview.groupId===g.id && preview.sourceActivityId===activityId);
    const row=one('SELECT payload FROM appointments WHERE gid=? AND id=?',g.id,activityId);
    check(row,404,'P0002');
    const source=JSON.parse(row.payload);
    allowed(active(source) && (manager(g,uid) || source.leadId===uid || source.editorIds.includes(uid)));
    const existing=all("SELECT payload FROM appointments WHERE gid=? AND json_extract(payload,'$.repeat.seriesId')=? LIMIT 9",g.id,preview.seriesId)
      .map(item=>JSON.parse(item.payload));
    const state=participationState(g,[source,...existing]);
    try {
      applyActivityRepeatPreview(state,uid,preview);
    } catch (error) {
      if (error?.constructor!==Error) throw error;
      current(false);
    }
    for (const item of state.activities.slice(existing.length+1)) {
      for (const field of ['lat','lng','address']) if (source[field]!==undefined) item[field]=source[field];
      validate('activities',item);
      current(!one('SELECT 1 FROM appointments WHERE id=?',item.id));
      run('INSERT INTO appointments VALUES(?,?,?)',item.id,g.id,encode(item));
    }
  }
  function appointment(g, uid, action, d) {
    const create=action==='create-appointment', key=create?d.id:d.activityId;
    check(id(key));
    const existing=one('SELECT payload FROM appointments WHERE id=? AND gid=?',key,g.id);
    current(create?!existing:existing);
    const item=create?{id:key,groupId:g.id,leadId:uid,revision:0,status:'PLANNED',participants:JSON.parse(g.profile).spaceType==='ACTIVITY'?{}:{[uid]:'JOINED'},editorIds:[],arrivedIds:[]}:JSON.parse(existing.payload);
    if(action==='arrival'||action==='rsvp'||action==='waitlist') {
      allowed(active(item));
      const revision=item.revision;
      if(action==='arrival') {
        check(item.date===today());
        allowed(item.participants[uid]==='JOINED');
        if (item.arrivedIds.includes(uid)) return;
        item.arrivedIds.push(uid);
        item.revision++;
      } else {
        const state=participationState(g,[item]);
        const view=selectActivityParticipation(state,uid,g.id,key);
        current(view);
        if (action==='waitlist') {
          check(typeof d.join==='boolean');
          current(!d.join || view.waitingPosition!==undefined || view.canJoinWaitlist);
          setActivityWaitlist(state,uid,g.id,key,d.join);
        } else {
          check(['JOINED','MAYBE','DECLINED'].includes(d.status));
          check(d.confirmWaitlist===undefined || d.confirmWaitlist===true && d.status==='JOINED');
          current((d.status!=='JOINED' || view.canJoin) && (!d.confirmWaitlist || view.seatOffered));
          setGroupParticipation(state,key,uid,d.status);
          if(d.status!=='JOINED') item.arrivedIds=item.arrivedIds.filter(v=>v!==uid);
        }
      }
      if (item.revision===revision) return;
    } else {
      allowed(create || manager(g,uid) || item.leadId===uid || item.editorIds.includes(uid));
      current(create || d.revision===item.revision);
      if(action==='appointment-status') item.status=d.status;
      else {
        const oldVenue=item.venuePlaceId, oldMeetingPoint=item.meetingPoint, previousDate=item.date;
        item.title=text(d.title,180,true);
        for(const field of ['meetingPoint','description','date','endDate']) item[field]=text(d[field]??'',field==='description'?5000:300);
        for(const date of [item.date,item.endDate]) if(date) check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date);
        check(!item.endDate || !!item.date && item.endDate>=item.date);
        if(!create && !d.journey && item.journey && item.date!==previousDate) {
          for (const [index,day] of item.journey.days.entries()) {
            const offset=previousDate && day.date && Number.isFinite(Date.parse(day.date))
              ? Date.parse(day.date)-Date.parse(previousDate) : index*86400000;
            day.date=item.date?new Date(Date.parse(item.date)+offset).toISOString().slice(0,10):'';
          }
          item.journey.startDate=item.date||undefined;
          item.journey.dateRange=item.endDate && item.endDate!==item.date ? item.date+' ~ '+item.endDate : item.date;
        }
        item.startTime=d.startTime||undefined; item.endTime=d.endTime||undefined;
        item.kind=d.kind||item.kind||(item.journey?'TRIP':'MEETUP');
        item.capacity=d.capacity ? Number(d.capacity) : undefined;
        current(!item.capacity || Object.values(item.participants).filter(v=>v==='JOINED').length<=item.capacity);
        item.venuePlaceId=d.venuePlaceId||undefined;
        if(d.editorIds) {
          check(Array.isArray(d.editorIds) && d.editorIds.length<=100 && d.editorIds.every(v=>uuid(v)&&member(g.id,v)));
          if(!manager(g,uid) && item.leadId!==uid) allowed(JSON.stringify(item.editorIds)===JSON.stringify(d.editorIds));
          item.editorIds=[...new Set(d.editorIds)];
        }
        if(d.journey) {
          encode(d.journey,400000);
          item.journey=d.journey;
          check(Array.isArray(item.journey.days) && item.journey.days.every(day=>Array.isArray(day?.places) && day.places.every(stop=>stop && typeof stop==='object')));
          const stops=item.journey.days.flatMap(day=>day.places).filter(stop=>/^kakao-\d{1,30}$/u.test(stop.id ?? ''));
          if (stops.length) {
            const sources=new Map(catalogPlaces(uid).map(place=>[place.id,place]));
            for(const stop of stops) {
              shareBusinessPlace(uid,g.id,stop.id);
              const source=sources.get(stop.id);
              check(source,403,'BUSINESS_PLACE_ACCESS_DENIED');
              for(const field of ['kind','name','area','address','lat','lng','locationVerified','image','description','duration','source','providerId','url','phone','verifiedAt','tags']) stop[field]=source[field];
              delete stop.photos;
            }
          }
        }
        if (item.venuePlaceId!==oldVenue || item.meetingPoint!==oldMeetingPoint) {
          if(item.venuePlaceId) shareBusinessPlace(uid,g.id,item.venuePlaceId);
          const venue=item.venuePlaceId ? activityPlaceById(item,catalogPlaces(uid),item.venuePlaceId) : undefined;
          setVenueCoordinates(item,venue);
          if(venue?.source==='KAKAO') item.meetingPoint=[venue.name,venue.address || venue.area].filter(Boolean).join(' · ').slice(0,300).replace(/[\ud800-\udbff]$/u,'');
        }
        if(Object.hasOwn(d,'cover')) item.cover=cover(g.id,uid,'appointment:'+key,d.cover)||undefined;
      }
      item.revision++;
    }
    validate('activities',item);
    if(create) run('INSERT INTO appointments VALUES(?,?,?)',key,g.id,encode(item));
    else {
      run('UPDATE appointments SET payload=? WHERE id=?',encode(item),key);
      const profile=JSON.parse(g.profile);
      if (profile.spaceType==='ACTIVITY' && action==='edit-appointment') {
        const expiry=profile.temporaryRoom?.expiresAt;
        current(!expiry || !item.date || Date.parse(item.date+'T'+(item.startTime||'00:00')+':00+09:00') < Date.parse(expiry));
        profile.name=item.title;
        profile.introduction=item.description;
        run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode(profile,65000),g.id);
      } else if (['appointment-status','edit-appointment'].includes(action) && profile.publicActivities.some(a=>a.id===key)) {
        profile.publicActivities=profile.publicActivities.filter(a=>a.id!==key);
        run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode(profile),g.id);
      }
    }
  }
  function writeEntry(g,uid,action,d) {
    const gid=g.id, aid=d.activityId||'';
    const scoped = (key) => {
      const row=id(key) && one('SELECT payload FROM appointments WHERE gid=? AND id=?',gid,key);
      allowed(row);
      const data=JSON.parse(row.payload);
      allowed(data.status!=='CANCELLED' || action==='delete-message');
      if (action==='send' || action==='message-reaction') allowed(active(data));
      return data;
    };
    const appointment=aid && scoped(aid);
    const roomId=aid?'activity:'+aid:'group:'+gid;
    if(action==='album-video') {
      check(uuid(d.uploadId) && isAlbumMp4(d.bytes));
      const caption=text(d.caption || '',300);
      const digest=createHash('sha256').update(d.bytes).digest('hex');
      const previous=one("SELECT payload FROM entries WHERE gid=? AND aid=? AND author=? AND kind='album' AND json_extract(payload,'$.uploadId')=?",gid,aid,uid,d.uploadId);
      if(previous) {
        const item=JSON.parse(previous.payload);
        current(item.kind==='VIDEO' && item.uploadDigest===digest && item.caption===caption);
        return;
      }
      const url=storePhoto(gid,uid,'album',d.bytes,'video/mp4',caption);
      const key=url.slice(11);
      const item={id:key,groupId:gid,activityId:aid||undefined,caption,kind:'VIDEO',url,createdAt:now(),uploadId:d.uploadId,uploadDigest:digest};
      run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'album',?,?)",key,gid,aid,uid,encode(item));
      return;
    }
    if(action==='album-photo') {
      check(typeof d.url==='string' && d.url.startsWith('data:'));
      const caption=text(d.caption || '',300);
      const url=photo(gid,uid,'album',d.url,caption);
      const key=url.slice(11);
      const item={id:key,groupId:gid,activityId:aid||undefined,caption,kind:'PHOTO',url,createdAt:now()};
      run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'album',?,?)",key,gid,aid,uid,encode(item));
      return;
    }
    if(action==='send'||action==='post') {
      const chat=action==='send';
      check(chat?uuid(d.id):id(d.id));
      const hasLocation=Object.hasOwn(d,'sharedLocation');
      const hasAttachment=Object.hasOwn(d,'attachmentUpload');
      check(!(hasLocation || hasAttachment) || chat && !(hasLocation && hasAttachment) && !d.stickerId && (d.mentions===undefined || Array.isArray(d.mentions) && !d.mentions.length));
      const item={id:d.id,body:text(d.body??'',chat?4000:12000,!chat||!d.stickerId&&!hasLocation&&!hasAttachment),createdAt:now()};
      if(chat) {
        item.roomId=roomId; item.deleted=false;
        if(hasLocation) {
          item.sharedLocation=sharedChatLocation(uid,d.sharedLocation);
          item.body=chatSharedLocationBody(item.sharedLocation);
        }
        if(d.replyTo) {
          allowed(uuid(d.replyTo) && !contentHidden(gid,'MESSAGE',d.replyTo)
            && one("SELECT 1 FROM entries WHERE gid=? AND aid=? AND id=? AND kind='messages' AND json_extract(payload,'$.deleted')=0",gid,aid,d.replyTo));
          item.replyToMessageId=d.replyTo;
        }
        if(d.stickerId) { check(isChatStickerId(d.stickerId)); item.stickerId=d.stickerId; }
        if(hasAttachment) {
          const upload=d.attachmentUpload;
          check(upload && safeChatAttachmentName(upload.name) && isChatAttachmentMime(upload.mime) && typeof upload.data==='string' && upload.data.length<=Math.ceil(MAX_CHAT_ATTACHMENT_BYTES/3)*4 && /^[A-Za-z0-9+/]+={0,2}$/.test(upload.data));
          const bytes=Buffer.from(upload.data,'base64');
          check(bytes.length>0 && bytes.length<=MAX_CHAT_ATTACHMENT_BYTES && bytes.toString('base64')===upload.data);
          const mime=upload.mime;
          check(mime.startsWith('image/') ? isSafeTogetherImageUrl(`data:${mime};base64,${upload.data}`) : mime==='video/mp4' ? isAlbumMp4(bytes) : bytes.subarray(0,5).toString()==='%PDF-');
          const digest=createHash('sha256').update(JSON.stringify({name:upload.name,mime,replyTo:item.replyToMessageId})).update(bytes).digest('hex');
          const prior=one('SELECT gid,aid,kind,author,payload FROM entries WHERE id=?',d.id);
          if(prior) { current(prior.gid===gid && prior.aid===aid && prior.kind==='messages' && prior.author===uid && JSON.parse(prior.payload).requestDigest===digest); return; }
          const url=storePhoto(gid,uid,'message:'+d.id,bytes,mime,upload.name);
          item.attachment={name:upload.name,mime,size:bytes.length,url};
          item.body=attachmentLabel(item.attachment);item.requestDigest=digest;
          validate('messages',{...item,authorId:uid});
        }
        if(d.mentions?.length) {
          check(isChatMemberMentions(item.body,d.mentions,roomId) && d.mentions.every(m=>m.groupId===gid && member(gid,m.userId)));
          item.mentions=d.mentions;
        }
        if(hasLocation) {
          validate('messages',{...item,authorId:uid});
          const previous=one('SELECT gid,aid,kind,author,payload FROM entries WHERE id=?',d.id);
          if(previous) {
            const prior=JSON.parse(previous.payload);
            current(previous.gid===gid && previous.aid===aid && previous.kind==='messages' && previous.author===uid && !prior.deleted
              && prior.replyToMessageId===item.replyToMessageId && JSON.stringify(prior.sharedLocation)===JSON.stringify(item.sharedLocation));
            return;
          }
        }
        if(!hasLocation && !hasAttachment) {
          const previous=one('SELECT gid,aid,kind,author,payload FROM entries WHERE id=?',d.id);
          if(previous) {
            const prior=JSON.parse(previous.payload);
            current(previous.gid===gid && previous.aid===aid && previous.kind==='messages' && previous.author===uid && !prior.deleted
              && !prior.sharedLocation && !prior.attachment && prior.body===item.body && prior.stickerId===item.stickerId
              && prior.replyToMessageId===item.replyToMessageId && JSON.stringify(prior.mentions)===JSON.stringify(item.mentions));
            return;
          }
        }
      } else {
        if(d.category==='NOTICE') allowed(manager(g,uid) || appointment?.leadId===uid || appointment?.editorIds?.includes(uid));
        Object.assign(item,{groupId:gid,activityId:aid||undefined,category:d.category,title:text(d.title,180,true),placeRatings:d.placeRatings?.length?d.placeRatings:undefined});
        if(d.publicExcerpt!==undefined) {
          allowed(item.category==='REVIEW' && Boolean(g.published) && !publicHidden(gid) && !JSON.parse(g.profile).archived);
          const preview={title:item.title,excerpt:text(d.publicExcerpt,240,true).trim(),publishedAt:item.createdAt};
          check(isPublicReviewPreview(preview)); item.publicPreview=preview;
        }
        validate('posts',{...item,authorId:uid,likes:[],comments:[]});
        if(item.placeRatings?.length) {
          const catalogue=new Map(catalogPlaces(uid).map(place=>[place.id,place]));
          for(const rating of item.placeRatings) {
            const place=catalogue.get(rating.placeId);
            check(place,403,'BUSINESS_PLACE_ACCESS_DENIED');
            shareBusinessPlace(uid,gid,place.id);
            rating.placeName=place.name;
          }
          validate('posts',{...item,authorId:uid,likes:[],comments:[]});
        }
        const photos=d.attachments??[];
        check(isTogetherPhotoAttachments(photos));
        const digest=createHash('sha256').update(JSON.stringify({category:item.category,title:item.title,body:item.body,placeRatings:item.placeRatings,photos,publicExcerpt:item.publicPreview?.excerpt})).digest('hex');
        const previous=one('SELECT gid,aid,kind,author,payload FROM entries WHERE id=?',d.id);
        if(previous) {
          const prior=JSON.parse(previous.payload);
          current(previous.gid===gid && previous.aid===aid && previous.kind==='posts' && previous.author===uid && !prior.deleted && prior.requestDigest===digest);
          return;
        }
        item.requestDigest=digest;
        for(const attachment of photos) {
          check(attachment.url.startsWith('data:'));
          photo(gid,uid,'post:'+d.id,attachment.url,attachment.caption);
        }
      }
      const inserted=run('INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,?,?,?)',item.id,gid,aid,chat?'messages':'posts',uid,encode(item,64000));
      if(chat && !aid && !hasLocation && !hasAttachment && !item.stickerId && g.published===1 && !publicHidden(gid)) {
        const profile=JSON.parse(g.profile);
        if(['HOBBY','GUIDE'].includes(profile.kind) && profile.spaceType!=='ACTIVITY' && !profile.archived) {
          recordPublicChat(db,gid,inserted.lastInsertRowid,item,uid);
        }
      }
      if(item.publicPreview)run('INSERT INTO public_review_previews VALUES(?,?,?,?,?,?)',item.id,gid,uid,item.publicPreview.title,item.publicPreview.excerpt,item.publicPreview.publishedAt);
      for(const m of item.mentions??[]) run('INSERT OR IGNORE INTO mention_refs VALUES(?,?)',m.userId,item.id);
      return;
    }
    const album=action==='album-comment';
    const board=album||action==='comment'||action==='like';
    const key=board?d.postId:d.id;
    check(id(key));
    const row=one('SELECT * FROM entries WHERE gid=? AND id=? AND kind=?',gid,key,album?'album':board?'posts':'messages');
    allowed(row && (board||row.aid===aid) && !JSON.parse(row.payload).deleted
      && !contentHidden(gid,album?'MEDIA':board?'POST':'MESSAGE',key));
    if (board && aid) allowed(row.aid===aid);
    if (board && !aid && row.aid) scoped(row.aid);
    if(action==='delete-message') {
      allowed(row.author===uid || manager(g,uid));
      redact(row);
    } else if(action==='comment'||album) {
      check(id(d.id) && one('SELECT count(*) n FROM comments WHERE post=?',key).n<200);
      if(d.parentId) check(id(d.parentId) && !contentHidden(gid,'COMMENT',d.parentId)
        && one('SELECT 1 FROM comments WHERE post=? AND id=? AND parent IS NULL',key,d.parentId));
      run('INSERT INTO comments VALUES(?,?,?,?,?,?)',d.id,key,uid,d.parentId||null,text(d.body,1000,true),now());
    } else {
      const emoji=board?'like':d.emoji;
      check((action==='like'||action==='message-reaction' && ALLOWED_MESSAGE_REACTIONS.includes(emoji)) && typeof d.selected==='boolean');
      run(d.selected?'INSERT OR IGNORE INTO marks VALUES(?,?,?)':'DELETE FROM marks WHERE entry=? AND uid=? AND emoji=?',key,uid,emoji);
    }
    return row.aid;
  }
  function redact(row) {
    const old=JSON.parse(row.payload);
    const item=row.kind==='messages'?{id:old.id,roomId:old.roomId,deleted:true,body:'',createdAt:old.createdAt}:
      {id:old.id,groupId:row.gid,activityId:row.aid||undefined,title:'삭제된 게시글',category:'FREE',deleted:true,body:'',createdAt:old.createdAt};
    run('UPDATE entries SET payload=?,author=NULL WHERE seq=?',encode(item),row.seq);
    run('DELETE FROM marks WHERE entry=?',row.id);
    run('DELETE FROM mention_refs WHERE entry=?',row.id);
    if(row.kind==='messages')run('DELETE FROM media WHERE gid=? AND ref=?',row.gid,'message:'+row.id);
  }
  function report(uid, {groupId:gid,targetType:kind,targetId:target,reason}) {
    check(id(gid) && id(target) && ['욕설·괴롭힘','광고·도배','개인정보 노출','부적절한 사진·내용','기타'].includes(reason));
    allowed(member(gid,uid));
    const row=kind==='COMMENT'?one(`SELECT c.uid author FROM comments c JOIN entries e ON c.post=e.id WHERE c.id=? AND e.gid=?
      AND ${visibleEntry('e')} AND ${visibleContent('e.gid',"'COMMENT'",'c.id')}
      AND (c.parent IS NULL OR ${visibleContent('e.gid',"'COMMENT'",'c.parent')})`,target,gid):
      kind==='MEDIA'?one(`SELECT m.uid author FROM media m WHERE m.gid=? AND m.id=? AND ${visibleMedia('m')}`,gid,target):
      ['MESSAGE','POST'].includes(kind) && one(`SELECT e.author FROM entries e WHERE e.gid=? AND e.id=? AND e.kind=? AND ${visibleEntry('e')}`,gid,target,kind==='POST'?'posts':'messages');
    allowed(row?.author && row.author!==uid);
    run("INSERT OR IGNORE INTO reports(id,gid,reporter,kind,target,reason,created) VALUES(?,?,?,?,?,?,?)",randomUUID(),gid,uid,kind,target,reason,now());
    return {ok:true};
  }
  function command(actor, args) {
    const {p_group_id:gid,p_action:action,p_data:d={}}=args;
    check(id(gid) && typeof action==='string' && d && typeof d==='object' && !Array.isArray(d));
    const uid=actor.id;
    const g=one('SELECT * FROM clubs WHERE id=?',gid);
    if (!g) settlements.clearEvidence(gid);
    let aid=d.activityId, linkedEntryId;
    if (action==='create-standalone') aid=createStandalone(gid,actor,g,d);
    else if (['publish','create-group','edit-group'].includes(action)) saveGroup(gid,actor,g,d,action);
    else {
      check(g,404,'P0002');
      if(['join','withdraw','leave','approve','decline','block','unblock','unpublish','transfer','set-role'].includes(action)) membership(g,actor,action,d);
      else if (action==='withdraw-public-review') aid=withdrawPublicReview(g,uid,d.postId);
      else if (['create-invite','accept-invite','revoke-invite'].includes(action)) aid=manageInvite(g,actor,action,d);
      else if (action==='close-temporary' || action==='restore-temporary') return manageTemporary(g,uid,aid,action,d);
      else {
        allowed(member(gid,uid));
        const profile=JSON.parse(g.profile);
        allowed(profile.spaceType!=='ACTIVITY' || (aid && action!=='create-appointment' && action!=='repeat-appointment'));
        if (profile.archived && !['mark-read','settlement','post','like','comment','album-photo','album-video','album-comment','delete-message'].includes(action)) allowed(false);
        if (activityExtraActions.has(action)) {
          activityExtras.command(g,uid,action,d);
        } else if (workspaceToolActions.has(action)) {
          workspaceTools.command(g,uid,action,d);
        } else if (action==='settlement') {
          check(!aid || id(aid));
          settlements.change(gid,aid||'',uid,d.revision,d.change);
        } else if (action==='mark-read') {
          markRead(gid,aid || '',uid,d.messageId);
        } else if (action==='group-place') {
          check(!aid);
          groupPlace(g,uid,d);
        } else if (action==='activity-place') {
          linkedEntryId=changeActivityPlace(g,actor,d);
        } else if (action==='avatar') {
          allowed(['HOBBY','GUIDE'].includes(JSON.parse(g.profile).kind));
          const ref='avatar:'+uid;
          if(Object.hasOwn(d,'nickname')) {
            const nickname=text(d.nickname,40,true).trim();
            check(nickname && !/[\u0000-\u001f\u007f]/u.test(nickname));
            run('UPDATE people SET nickname=? WHERE gid=? AND uid=?',nickname,gid,uid);
          }
          if(Object.hasOwn(d,'url')) {
            check(typeof d.url==='string' && (d.url==='' || d.url.startsWith('data:image/') || d.url.startsWith('/api/media/')));
            cover(gid,uid,ref,d.url);
          }
          check(Object.hasOwn(d,'nickname') || Object.hasOwn(d,'url'));
        } else if (action==='repeat-appointment') {
          repeatAppointments(g,uid,d);
        } else if(['create-appointment','edit-appointment','appointment-status','rsvp','arrival','waitlist'].includes(action)) {
          appointment(g,uid,action,d);
          aid=aid||d.id;
        } else aid=writeEntry(g,uid,action,d)||aid;
      }
    }
    return {groupId:gid,activityId:id(aid)?aid:undefined,kind:action,entryId:action==='send'||action==='post'?d.id:linkedEntryId};
  }
  function onDelete(uid) {
    activityExtras.onDelete(uid);
    settlements.clearEvidence();
    // Called inside the transaction that invalidates ALL sessions and deletes the account.
    check(!one("SELECT 1 FROM clubs g JOIN people p ON p.gid=g.id WHERE g.owner=? AND p.uid<>? AND p.status='APPROVED' LIMIT 1",uid,uid),409,'transfer-required');
    // Capture affected rooms after reauthentication, before foreign-key cascades.
    const affected=all(`SELECT gid FROM people WHERE uid=?
      UNION SELECT gid FROM entries WHERE author=?
      UNION SELECT gid FROM media WHERE uid=?
      UNION SELECT e.gid FROM comments c JOIN entries e ON c.post=e.id WHERE c.uid=?
      UNION SELECT e.gid FROM mention_refs m JOIN entries e ON e.id=m.entry WHERE m.uid=?
      UNION SELECT e.gid FROM marks m JOIN entries e ON e.id=m.entry WHERE m.uid=?`,uid,uid,uid,uid,uid,uid);
    run('DELETE FROM clubs WHERE owner=?',uid);
    for (const {gid} of all('SELECT gid FROM people WHERE uid=?',uid)) releaseSeats(gid,uid);
    for(const group of workspaceTools.removeAuthor(uid)) if(!affected.some(item=>item.gid===group.gid)) affected.push(group);
    run("DELETE FROM entries WHERE author=? AND kind='album'",uid);
    for(const row of all('SELECT * FROM entries WHERE author=?',uid)) redact(row);
    run("UPDATE comments SET body='',uid=NULL WHERE uid=?",uid);
    for(const row of all('SELECT seq,payload FROM entries WHERE id IN (SELECT entry FROM mention_refs WHERE uid=?)',uid)) {
      const data=JSON.parse(row.payload);
      if(data.mentions?.some(tag=>tag.userId===uid)) {
        // Canonical tags are sorted UTF-16 spans. Preserve other members' tags and
        // ordinary text, including names typed without selecting a member.
        const replacement='@탈퇴회원';
        let body='', offset=0, spare=4000-data.body.length;
        const mentions=[];
        for (const tag of data.mentions) {
          body+=data.body.slice(offset,tag.start);
          if (tag.userId===uid) {
            const label=spare+tag.text.length>=replacement.length ? replacement : '탈퇴';
            spare+=tag.text.length-label.length;
            body+=label;
          } else {
            mentions.push({...tag,start:body.length,end:body.length+tag.text.length});
            body+=tag.text;
          }
          offset=tag.end;
        }
        data.body=body+data.body.slice(offset);
        if (mentions.length) data.mentions=mentions;
        else delete data.mentions;
        run('UPDATE entries SET payload=? WHERE seq=?',encode(data),row.seq);
      }
    }
    for(const row of all("SELECT id,payload FROM appointments WHERE id IN (SELECT substr(ref,13) FROM media WHERE uid=? AND ref LIKE 'appointment:%')",uid)) {
      const data=JSON.parse(row.payload);
      delete data.cover; data.revision++;
      run('UPDATE appointments SET payload=? WHERE id=?',encode(data),row.id);
    }
    for(const row of all("SELECT * FROM clubs WHERE id IN (SELECT gid FROM media WHERE uid=? AND ref='cover')",uid)) {
      run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode({...JSON.parse(row.profile),cover:''}),row.id);
    }
    return affected;
  }
  // The server serializes cloud transactions on each DB connection until the upload
  // and SQL commit complete. Only approved, fully-validated commands reach storage.
  async function cloudTransaction(fn) {
    check(!staged,503,'TRANSACTION_IN_PROGRESS');
    staged=[];
    let started=false;
    const attempted=[];
    try {
      db.exec('BEGIN IMMEDIATE');
      started=true;
      const result=fn();
      // Upload attachments concurrently to shorten the write lock, and wait for
      // every attempt before rollback so no late upload escapes garbage collection.
      const results=await Promise.allSettled(staged.map(async object=>{
        attempted.push(object.key);
        await storage.put(object.key,object.data,object.mime);
      }));
      const failed=results.find(result=>result.status==='rejected');
      if (failed) throw failed.reason;
      db.exec('COMMIT');
      started=false;
      return result;
    } catch(err) {
      if (started) db.exec('ROLLBACK');
      for (const key of attempted) run('INSERT OR IGNORE INTO garbage VALUES(?)',key);
      if(err.errcode===2067 || err.errcode===1555) current(false);
      throw err;
    } finally { staged=undefined; }
  }
  function transaction(fn) {
    if (storage) return cloudTransaction(fn);
    staged=[];
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      db.exec('COMMIT');
      return result;
    } catch(err) {
      db.exec('ROLLBACK');
      for(const key of staged) run('INSERT OR IGNORE INTO garbage VALUES(?)',key);
      if(err.errcode===2067 || err.errcode===1555) current(false);
      throw err;
    } finally { staged=undefined; collect(); }
  }
  return {read,member,media,collect,reconcileOrphans,onDelete,closeDueTemporary,publicGuide:activityExtras.publicGuide,
    publicHidden,contentHidden,restriction,
    importSample:load=>transaction(()=>load(storePhoto)),
    activityGroup:aid=>one('SELECT gid FROM appointments WHERE id=?',aid)?.gid,
    wasRelevant:(gid,uid)=>!!one('SELECT 1 FROM people WHERE gid=? AND uid=?',gid,uid),
    command:(actor,args)=>transaction(()=>{
      const change=command(actor,args);
      if (change.kind!=='mark-read') options.onChange?.(change);
      return change;
    }),
    report:(uid,data)=>transaction(()=>report(uid,data))};
}
