import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isTogetherState } from '../../src/together/repository.ts';
import { isSafeTogetherImageUrl, isTogetherPhotoAttachments } from '../../src/together/contentMedia.ts';
import { isChatMemberMentions } from '../../src/together/chatMentions.ts';
import { isChatStickerId } from '../../src/together/chatExpressionContract.ts';
import { ALLOWED_MESSAGE_REACTIONS } from '../../src/together/chatActions.ts';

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
export function createGroups(db, objects) {
  mkdirSync(objects, { recursive:true, mode:0o700 });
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
    CREATE TABLE IF NOT EXISTS appointments(
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS appointment_club ON appointments(gid);
    CREATE TABLE IF NOT EXISTS entries(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE,
      aid TEXT NOT NULL, kind TEXT NOT NULL, author TEXT REFERENCES users ON DELETE SET NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS entry_room ON entries(gid,kind,aid,seq);
    CREATE INDEX IF NOT EXISTS entry_group ON entries(gid,kind,seq);
    CREATE INDEX IF NOT EXISTS entry_author ON entries(author);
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
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  function collect() {
    for (const {id:key} of all('SELECT id FROM garbage LIMIT 200')) {
      if (!uuid(key)) continue;
      try { unlinkSync(join(objects,key)); } catch (err) { if (err.code !== 'ENOENT') continue; }
      run('DELETE FROM garbage WHERE id=?',key);
    }
  }
  for (const key of readdirSync(objects)) {
    if (uuid(key) && !one('SELECT 1 FROM media WHERE id=?',key)) run('INSERT OR IGNORE INTO garbage VALUES(?)',key);
  }
  collect();
  const member = (gid,uid) => !!uid && !!one("SELECT 1 FROM people WHERE gid=? AND uid=? AND status='APPROVED'",gid,uid);
  async function media(key, uid) {
    check(uuid(key),404);
    const item = one('SELECT m.*, c.published FROM media m JOIN clubs c ON m.gid=c.id WHERE m.id=?',key);
    check(item && (item.ref==='cover' && item.published || member(item.gid,uid))
      && (!item.ref.startsWith('avatar:') || member(item.gid,item.uid)),404);
    try {
      return { mime:item.mime, data:await readFile(join(objects,key)) };
    } catch (err) {
      if (err.code==='ENOENT') check(false,404,'PHOTO_NOT_FOUND');
      throw err;
    }
  }
  let staged;
  function storePhoto(gid, uid, ref, data, mime, caption='', key=randomUUID()) {
    check(uuid(key));
    writeFileSync(join(objects,key),data,{flag:'wx',mode:0o600});
    staged.push(key);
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
  function comments(key) {
    return all("SELECT id,uid,parent,body,created FROM comments WHERE post=? ORDER BY created,rowid LIMIT 200",key)
      .map(c=>({id:c.id,authorId:c.uid || 'former-member',body:c.uid?c.body:'삭제된 댓글입니다.',createdAt:c.created,parentId:c.parent || undefined}));
  }
  const replySource = db.prepare("SELECT author,payload FROM entries WHERE id=? AND gid=? AND aid=? AND kind='messages'");
  function replyPreview(row, originalId) {
    const original = replySource.get(originalId, row.gid, row.aid);
    if (!original) return undefined;
    const source = JSON.parse(original.payload);
    if (source.deleted || !original.author) return { deleted: true };
    const body = source.body.replace(/\s+/gu, ' ').trim();
    const preview = body || (source.stickerId ? '이모티콘' : '메시지');
    return { authorId: original.author, text: preview.slice(0, 240).replace(/[\ud800-\udbff]$/u, '').trimEnd(), deleted: false };
  }
  function detail(row) {
    const item=JSON.parse(row.payload);
    const marks=all('SELECT uid,emoji FROM marks WHERE entry=?',row.id);
    if (row.kind==='posts') {
      item.likes=marks.map(mark=>mark.uid);
      item.comments=comments(row.id);
      const photo = one('SELECT id,caption,count(*) OVER () AS count FROM media WHERE gid=? AND ref=? ORDER BY rowid LIMIT 1',row.gid,'post:'+row.id);
      item.photoCount=photo?.count ?? 0;
      if (photo) item.previewPhoto={id:photo.id,url:'/api/media/'+photo.id,caption:photo.caption};
    } else if (!item.deleted && marks.length) {
      item.reactions={};
      for(const mark of marks) (item.reactions[mark.emoji]??=[]).push(mark.uid);
    }
    const preview = row.kind === 'messages' && !item.deleted && uuid(item.replyToMessageId)
      ? replyPreview(row, item.replyToMessageId) : undefined;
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
    const rows=all('SELECT * FROM entries WHERE '+scope+cursor+' ORDER BY seq '+(after?'ASC':'DESC')+' LIMIT ?',...params,limit+1);
    const items=rows.slice(0,limit).map(detail);
    if (!after && kind==='messages') items.reverse();
    return {items,hasMore:rows.length>limit};
  }
  const unreadMessages = db.prepare(
    'SELECT count(*) AS n FROM (SELECT 1 FROM entries WHERE gid=? AND aid=? AND kind=\'messages\''
    + ' AND seq>coalesce((SELECT seq FROM chat_reads WHERE gid=? AND aid=? AND uid=?),0)'
    + ' AND author IS NOT NULL AND author<>? ORDER BY seq DESC LIMIT 100)');
  const unread = (gid, aid, uid) => unreadMessages.get(gid,aid,gid,aid,uid,uid).n;
  function markRead(gid, aid, uid, messageId) {
    check((!aid || id(aid)) && uuid(messageId));
    if (aid) check(one('SELECT 1 FROM appointments WHERE gid=? AND id=?',gid,aid),404,'P0002');
    const message = one("SELECT seq FROM entries WHERE gid=? AND aid=? AND id=? AND kind='messages'",gid,aid,messageId);
    check(message,404,'P0002');
    run('INSERT INTO chat_reads VALUES(?,?,?,?) ON CONFLICT(gid,aid,uid)'
      + ' DO UPDATE SET seq=excluded.seq WHERE excluded.seq>chat_reads.seq',gid,aid,uid,message.seq);
  }
  function groupFeed(uid,gid) {
    const rows=gid ? all('SELECT * FROM clubs WHERE id=?',gid)
      : all("SELECT * FROM clubs WHERE published=1 OR id IN (SELECT gid FROM people WHERE uid=? AND status='APPROVED') ORDER BY id IN (SELECT gid FROM people WHERE uid=? AND status='APPROVED') DESC, created DESC LIMIT 300",uid,uid);
    return rows.flatMap(g=>{
      const joined=member(g.id,uid), owner=g.owner===uid;
      if (!joined && !g.published || uid && one("SELECT 1 FROM people WHERE gid=? AND uid=? AND status='BLOCKED'",g.id,uid)) return [];
      const profile=JSON.parse(g.profile);
      const ownRoom=['HOBBY','GUIDE'].includes(profile.kind);
      const members=joined?all(`
        SELECT p.uid AS id,CASE WHEN ? THEN coalesce(nullif(p.nickname,''),u.display_name) ELSE u.display_name END AS name,
          (SELECT '/api/media/' || m.id FROM media m WHERE m.gid=p.gid AND m.uid=p.uid AND m.ref='avatar:' || p.uid ORDER BY m.rowid DESC LIMIT 1) AS avatar
        FROM people p JOIN users u ON u.id=p.uid WHERE p.gid=? AND p.status='APPROVED'
      `,+ownRoom,g.id).map(row=>compact({...row,avatar:row.avatar || undefined})):[];
      const applications=uid?all(`
        SELECT uid AS userId,nickname AS name,status,intro AS message,mode AS joinMode,created AS createdAt
        FROM people
        WHERE gid=? AND mode='APPROVAL' AND status IN ('PENDING','APPROVED','DECLINED') AND (uid=? OR ?=1)
        ORDER BY (status='PENDING') DESC, created DESC, uid
        LIMIT 300
      `,g.id,uid,+owner)
        .map(a=>({...a,id:g.id+':'+a.userId,groupId:g.id})):[];
      return [{...profile,id:g.id,ownerId:g.owner,published:!!g.published,revision:g.revision,createdAt:g.created,
        members,applications,memberCount:one("SELECT count(*) n FROM people WHERE gid=? AND status='APPROVED'",g.id).n,
        blockedMemberIds:owner?all("SELECT uid FROM people WHERE gid=? AND status='BLOCKED'",g.id).map(x=>x.uid):[],
        messages:joined?page(g.id,'','messages',null,null,gid?30:1).items:[],
        ...(joined ? {unread:unread(g.id,'',uid)} : {})}];
    });
  }
  function membershipRequests(uid) {
    const received = all("SELECT c.id AS groupId, json_extract(c.profile,'$.name') AS name,"
      + " sum(p.status='PENDING') AS pending, sum(p.status<>'PENDING') AS processed"
      + " FROM clubs c JOIN people p ON p.gid=c.id WHERE c.owner=? AND p.mode='APPROVAL'"
      + " AND p.status IN ('PENDING','APPROVED','DECLINED') GROUP BY c.id"
      + ' ORDER BY pending DESC, c.created DESC, c.id LIMIT 150',uid);
    const sent = all("SELECT c.id AS groupId, p.status, p.created AS createdAt,"
      + " (c.published=1 OR p.status='APPROVED') AS openable,"
      + " CASE WHEN c.published=1 OR p.status='APPROVED' THEN json_extract(c.profile,'$.name')"
      + " ELSE '공개가 종료된 모임' END AS name"
      + " FROM people p JOIN clubs c ON c.id=p.gid WHERE p.uid=? AND p.mode='APPROVAL'"
      + " AND p.status IN ('PENDING','APPROVED','DECLINED')"
      + " ORDER BY (p.status='PENDING') DESC, p.created DESC, c.id LIMIT 300",uid);
    return {received, sent:sent.map(row=>({...row,openable:!!row.openable}))};
  }
  function read(name,args,uid) {
    const gid=args.p_group_id || '', aid=args.p_activity_id || '';
    check((!gid||id(gid)) && (!aid||id(aid)));
    if(name==='moimin_group_feed') return groupFeed(uid,gid);
    allowed(uid);
    if(name==='moimin_membership_requests') {
      check(!gid && !aid);
      return membershipRequests(uid);
    }
    if(name==='moimin_workspace_feed') {
      const projection=aid ? 'a.payload' : "json_remove(a.payload,'$.journey')";
      const activities=all('SELECT '+projection+" AS payload FROM appointments a JOIN people p ON p.gid=a.gid WHERE p.uid=? AND p.status='APPROVED' "+(aid?'AND a.id=? ':'')+(gid?'AND a.gid=? ':'')+'ORDER BY a.rowid DESC LIMIT 150',uid,...(aid?[aid]:[]),...(gid?[gid]:[])).map(a=>JSON.parse(a.payload));
      const group=gid || activities[0]?.groupId || '';
      const access=(gid || aid) && member(group,uid) && (!aid || activities.length);
      const previews=!gid && !aid ? activities.flatMap(a=>page(a.groupId,a.id,'messages',null,null,1).items) : [];
      const media=access?all("SELECT id,payload,author FROM entries WHERE gid=? AND kind='album' "+(aid?'AND aid=? ':'')+'ORDER BY seq DESC LIMIT 60',group,...(aid?[aid]:[]))
        .map(row=>({...JSON.parse(row.payload),authorId:row.author,comments:comments(row.id)})).reverse():[];
      return {activities:activities.map(a=>({...a,unread:unread(a.groupId,a.id,uid)})),
        previews,media,posts:access?page(group,aid,'posts').items:[],messages:aid && access?page(group,aid,'messages').items:[]};
    }
    allowed(member(gid,uid));
    if(name==='moimin_board_photos') {
      check(id(args.p_post_id));
      return all('SELECT id,caption FROM media WHERE gid=? AND ref=? ORDER BY rowid',gid,'post:'+args.p_post_id)
        .map(p=>({...p,url:'/api/media/'+p.id}));
    }
    if(name==='moimin_history') {
      check(args.p_before || args.p_after || (args.p_latest===true && args.p_limit===1));
      return page(gid,aid,args.p_kind,args.p_before,args.p_after,args.p_limit);
    }
    check(false,404);
  }
  function publish(gid, actor, g, d) {
    if (g) allowed(g.owner===actor.id);
    current(d.revision===(g?.revision ?? 0));
    const profile=pick(d,['name','kind','region','introduction']);
    text(profile.name,100,true); text(profile.region,100,true); text(profile.introduction,5000,true);
    check(Array.isArray(d.publicActivities) && d.publicActivities.length<=30 && d.discovery && Array.isArray(d.discovery.topics));
    profile.discovery=pick(d.discovery,['topics','subtopics','district','style','recruitment','welcome','joinGuide','neighborhood','joinMode']);
    check(['APPROVAL','DIRECT'].includes(profile.discovery.joinMode));
    profile.publicActivities=d.publicActivities.map(a=>{
      check(a && a.groupId===gid && id(a.id) && ['PLANNED','COMPLETED'].includes(a.status));
      return pick(a,['id','groupId','title','date','endDate','description','status','kind','startTime','endTime']);
    });
    validate('groups',{...profile,id:gid,ownerId:actor.id,memberIds:[actor.id],managerIds:[],visibility:'PUBLIC',
      promotionPublished:true,archived:false,cover:'',promotionActivitySnapshots:profile.publicActivities});
    if(!g) {
      run("INSERT INTO clubs VALUES(?,?,1,0,?,'{}')",gid,actor.id,now());
      run("INSERT INTO people VALUES(?,?,'APPROVED',?,'','DIRECT',?)",gid,actor.id,text(d.nickname || actor.displayName,40,true),now());
    }
    profile.cover=cover(gid,actor.id,'cover',d.cover);
    run('UPDATE clubs SET profile=?,published=1,revision=revision+1 WHERE id=?',encode(profile,65000),gid);
    if (d.nickname) run('UPDATE people SET nickname=? WHERE gid=? AND uid=?',text(d.nickname,40,true),gid,actor.id);
  }
  function releaseSeats(gid,uid) {
    for (const row of all('SELECT id,payload FROM appointments WHERE gid=?',gid)) {
      const data=JSON.parse(row.payload);
      if (data.leadId!==uid && !data.editorIds.includes(uid) && !Object.hasOwn(data.participants,uid) && !data.arrivedIds.includes(uid)) continue;
      if (data.leadId===uid) {
        data.leadId='former-member';
        if (data.journey) data.journey.author='모임';
      }
      data.editorIds=data.editorIds.filter(id=>id!==uid);
      data.arrivedIds=data.arrivedIds.filter(id=>id!==uid);
      delete data.participants[uid];
      data.revision++;
      run('UPDATE appointments SET payload=? WHERE id=?',encode(data),row.id);
    }
  }
  function membership(g,actor,action,d) {
    const gid=g.id,uid=actor.id;
    if(action==='leave' && member(gid,uid) && uid!==g.owner) releaseSeats(gid,uid);
    if(action==='join') {
      const {discovery}=JSON.parse(g.profile);
      const prev=one('SELECT status FROM people WHERE gid=? AND uid=?',gid,uid);
      allowed(g.published && discovery.recruitment==='OPEN' && (!prev || prev.status==='DECLINED'));
      current(d.revision===g.revision && d.joinMode===discovery.joinMode);
      run('INSERT OR REPLACE INTO people VALUES(?,?,?,?,?,?,?)',gid,uid,d.joinMode==='DIRECT'?'APPROVED':'PENDING',
        text(d.nickname?.trim() || actor.displayName,40,true),text(d.message || '',500),d.joinMode,now());
    } else if(action==='withdraw'||action==='leave') {
      allowed(uid!==g.owner && run('DELETE FROM people WHERE gid=? AND uid=? AND status=?',gid,uid,action==='leave'?'APPROVED':'PENDING').changes);
    } else {
      allowed(g.owner===uid);
      if(action==='unpublish') run('UPDATE clubs SET published=0,revision=revision+1 WHERE id=?',gid);
      else {
        check(uuid(d.userId) && d.userId!==uid);
        if(action==='transfer') {
          allowed(member(gid,d.userId));
          run('UPDATE clubs SET owner=?,revision=revision+1 WHERE id=?',d.userId,gid);
        } else {
          const steps={approve:['PENDING','APPROVED'],decline:['PENDING','DECLINED'],block:['APPROVED','BLOCKED'],unblock:['BLOCKED','DECLINED']};
          check(Object.hasOwn(steps,action));
          const [from,to]=steps[action];
          if (action==='block') releaseSeats(gid,d.userId);
          current(run('UPDATE people SET status=? WHERE gid=? AND uid=? AND status=?',to,gid,d.userId,from).changes);
        }
      }
    }
  }
  function appointment(g, uid, action, d) {
    const create=action==='create-appointment', key=create?d.id:d.activityId;
    check(id(key));
    const existing=one('SELECT payload FROM appointments WHERE id=? AND gid=?',key,g.id);
    current(create?!existing:existing);
    const item=create?{id:key,groupId:g.id,leadId:uid,revision:0,status:'PLANNED',participants:{[uid]:'JOINED'},editorIds:[],arrivedIds:[]}:JSON.parse(existing.payload);
    if(action==='arrival'||action==='rsvp') {
      allowed(active(item));
      if(action==='arrival') {
        check(item.date===today());
        allowed(item.participants[uid]==='JOINED');
        if(!item.arrivedIds.includes(uid)) item.arrivedIds.push(uid);
      } else {
        check(['JOINED','MAYBE','DECLINED'].includes(d.status));
        item.participants[uid]=d.status;
        current(!item.capacity || Object.values(item.participants).filter(v=>v==='JOINED').length<=item.capacity);
        if(d.status!=='JOINED') item.arrivedIds=item.arrivedIds.filter(v=>v!==uid);
      }
    } else {
      allowed(create || g.owner===uid || item.leadId===uid || item.editorIds.includes(uid));
      current(create || d.revision===item.revision);
      if(action==='appointment-status') item.status=d.status;
      else {
        item.title=text(d.title,180,true);
        for(const field of ['meetingPoint','description','date','endDate']) item[field]=text(d[field]??'',field==='description'?5000:300);
        for(const date of [item.date,item.endDate]) if(date) check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date);
        check(!item.endDate || !!item.date && item.endDate>=item.date);
        item.startTime=d.startTime||undefined; item.endTime=d.endTime||undefined;
        item.kind=d.kind||item.kind||'MEETUP';
        item.capacity=d.capacity ? Number(d.capacity) : undefined;
        current(!item.capacity || Object.values(item.participants).filter(v=>v==='JOINED').length<=item.capacity);
        item.venuePlaceId=d.venuePlaceId||undefined;
        if(d.editorIds) {
          check(Array.isArray(d.editorIds) && d.editorIds.length<=100 && d.editorIds.every(v=>uuid(v)&&member(g.id,v)));
          if(g.owner!==uid && item.leadId!==uid) allowed(JSON.stringify(item.editorIds)===JSON.stringify(d.editorIds));
          item.editorIds=[...new Set(d.editorIds)];
        }
        if(d.journey) { encode(d.journey,400000); item.journey=d.journey; }
        if(Object.hasOwn(d,'cover')) item.cover=cover(g.id,uid,'appointment:'+key,d.cover)||undefined;
      }
    }
    item.revision++;
    validate('activities',item);
    if(create) run('INSERT INTO appointments VALUES(?,?,?)',key,g.id,encode(item));
    else {
      run('UPDATE appointments SET payload=? WHERE id=?',encode(item),key);
      const profile=JSON.parse(g.profile);
      if (!['rsvp','arrival'].includes(action) && profile.publicActivities.some(a=>a.id===key)) {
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
      const item={id:d.id,body:text(d.body??'',chat?4000:12000,!chat||!d.stickerId),createdAt:now()};
      if(chat) {
        item.roomId=roomId; item.deleted=false;
        if(d.replyTo) {
          allowed(uuid(d.replyTo) && one("SELECT 1 FROM entries WHERE gid=? AND aid=? AND id=? AND kind='messages' AND json_extract(payload,'$.deleted')=0",gid,aid,d.replyTo));
          item.replyToMessageId=d.replyTo;
        }
        if(d.stickerId) { check(isChatStickerId(d.stickerId)); item.stickerId=d.stickerId; }
        if(d.mentions?.length) {
          check(isChatMemberMentions(item.body,d.mentions,roomId) && d.mentions.every(m=>m.groupId===gid && member(gid,m.userId)));
          item.mentions=d.mentions;
        }
      } else {
        if(d.category==='NOTICE') allowed(g.owner===uid || appointment?.leadId===uid);
        Object.assign(item,{groupId:gid,activityId:aid||undefined,category:d.category,title:text(d.title,180,true),placeRatings:d.placeRatings?.length?d.placeRatings:undefined});
        validate('posts',{...item,authorId:uid,likes:[],comments:[]});
        const photos=d.attachments??[];
        check(isTogetherPhotoAttachments(photos));
        for(const attachment of photos) {
          check(attachment.url.startsWith('data:'));
          photo(gid,uid,'post:'+d.id,attachment.url,attachment.caption);
        }
      }
      run('INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,?,?,?)',item.id,gid,aid,chat?'messages':'posts',uid,encode(item,64000));
      for(const m of item.mentions??[]) run('INSERT OR IGNORE INTO mention_refs VALUES(?,?)',m.userId,item.id);
      return;
    }
    const album=action==='album-comment';
    const board=album||action==='comment'||action==='like';
    const key=board?d.postId:d.id;
    check(id(key));
    const row=one('SELECT * FROM entries WHERE gid=? AND id=? AND kind=?',gid,key,album?'album':board?'posts':'messages');
    allowed(row && (board||row.aid===aid) && !JSON.parse(row.payload).deleted);
    if (board && aid) allowed(row.aid===aid);
    if (board && !aid && row.aid) scoped(row.aid);
    if(action==='delete-message') {
      allowed(row.author===uid || g.owner===uid);
      redact(row);
    } else if(action==='comment'||album) {
      check(id(d.id) && one('SELECT count(*) n FROM comments WHERE post=?',key).n<200);
      if(d.parentId) check(id(d.parentId) && one('SELECT 1 FROM comments WHERE post=? AND id=? AND parent IS NULL',key,d.parentId));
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
  }
  function report(uid, {groupId:gid,targetType:kind,targetId:target,reason}) {
    check(id(gid) && id(target) && ['욕설·괴롭힘','광고·도배','개인정보 노출','부적절한 사진·내용','기타'].includes(reason));
    allowed(member(gid,uid));
    const row=kind==='COMMENT'?one('SELECT c.uid author FROM comments c JOIN entries e ON c.post=e.id WHERE c.id=? AND e.gid=?',target,gid):
      kind==='MEDIA'?one('SELECT uid author FROM media WHERE gid=? AND id=?',gid,target):
      ['MESSAGE','POST'].includes(kind) && one('SELECT author FROM entries WHERE gid=? AND id=? AND kind=?',gid,target,kind==='POST'?'posts':'messages');
    allowed(row?.author && row.author!==uid);
    run("INSERT OR IGNORE INTO reports(id,gid,reporter,kind,target,reason,created) VALUES(?,?,?,?,?,?,?)",randomUUID(),gid,uid,kind,target,reason,now());
    return {ok:true};
  }
  function command(actor, args) {
    const {p_group_id:gid,p_action:action,p_data:d={}}=args;
    check(id(gid) && typeof action==='string' && d && typeof d==='object' && !Array.isArray(d));
    const uid=actor.id;
    const g=one('SELECT * FROM clubs WHERE id=?',gid);
    let aid=d.activityId;
    if(action==='publish') publish(gid,actor,g,d);
    else {
      check(g,404,'P0002');
      if(['join','withdraw','leave','approve','decline','block','unblock','unpublish','transfer'].includes(action)) membership(g,actor,action,d);
      else {
        allowed(member(gid,uid));
        if (action==='mark-read') {
          markRead(gid,aid || '',uid,d.messageId);
        } else if (action==='avatar') {
          allowed(['HOBBY','GUIDE'].includes(JSON.parse(g.profile).kind));
          const ref='avatar:'+uid;
          check(typeof d.url==='string' && (d.url==='' || d.url.startsWith('data:image/') || d.url.startsWith('/api/media/')));
          cover(gid,uid,ref,d.url);
        } else if(['create-appointment','edit-appointment','appointment-status','rsvp','arrival'].includes(action)) {
          appointment(g,uid,action,d);
          aid=aid||d.id;
        } else aid=writeEntry(g,uid,action,d)||aid;
      }
    }
    return {groupId:gid,activityId:id(aid)?aid:undefined,kind:action,entryId:action==='send'||action==='post'?d.id:undefined};
  }
  function onDelete(uid) {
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
  function transaction(fn) {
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
  return {read,member,media,collect,onDelete,
    importSample:load=>transaction(()=>load(storePhoto)),
    activityGroup:aid=>one('SELECT gid FROM appointments WHERE id=?',aid)?.gid,
    wasRelevant:(gid,uid)=>!!one('SELECT 1 FROM people WHERE gid=? AND uid=?',gid,uid),
    command:(actor,args)=>transaction(()=>command(actor,args)),
    report:(uid,data)=>transaction(()=>report(uid,data))};
}
