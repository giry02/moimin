import { createPrivateKey, randomUUID } from 'node:crypto';
import { createFcmDelivery, publicAndroidConfig, validFcmToken } from './fcmDelivery.mjs';
import { allowedPushEndpoint, deliverPush, vapidSigner } from '../../../supabase/functions/moimin-web-push/index.ts';
import { visibleEntry, visibleMessageAttachment } from './operator-visibility.mjs';
import { createOperatorChatPush } from './operator-chat-push.mjs';

const names = new Set([
  'moimin_push_register', 'moimin_push_remove', 'moimin_push_sync_muted', 'moimin_alert_reads', 'moimin_alert_mark_read', 'moimin_alert_feed',
  'moimin_android_push_status', 'moimin_android_push_register', 'moimin_android_push_remove', 'moimin_android_push_open',
]);
const roomId = /^(group|activity):[a-zA-Z0-9_-]{1,128}$/;
const entryId = /^[a-zA-Z0-9_-]{1,128}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const alertPrefix = 'group-notification:v1:';
const maxAttempts = 5;
const openWindow = 7 * 24 * 60 * 60_000;
const batchSize = 24;
const alertWindow = 90 * 24 * 60 * 60_000;
function shortText(value, length) {
  return String(value || '').replace(/[\s\u0000-\u001f\u007f]+/g,' ').trim().slice(0,length).replace(/[\ud800-\udbff]$/u,'');
}

function check(condition, status = 400, code = 'invalid-notification-request') {
  if (!condition) throw Object.assign(new Error(code), { status, code });
}

function subscriptionRooms(value) {
  check(Array.isArray(value) && value.length <= 500 && value.every(id => typeof id === 'string' && roomId.test(id)));
  return JSON.stringify([...new Set(value)]);
}

function alertParts(uid, id) {
  check(typeof id === 'string' && id.length <= 400 && id.startsWith(alertPrefix));
  let fields;
  try { fields = JSON.parse(id.slice(alertPrefix.length)); } catch { check(false); }
  check(Array.isArray(fields) && fields.length === 4 && fields[0] === uid
    && ['message', 'notice'].includes(fields[1]) && typeof fields[2] === 'string' && roomId.test(fields[2])
    && typeof fields[3] === 'string' && entryId.test(fields[3]));
  return fields.slice(1);
}

function pushSettings(options) {
  const value = options.vapidJwk ?? process.env.MOIMIN_WEB_PUSH_VAPID_JWK;
  const subject = options.subject ?? process.env.MOIMIN_WEB_PUSH_SUBJECT;
  if (!value && !subject) return null;
  try {
    const jwk = typeof value === 'string' ? JSON.parse(value) : value;
    if (typeof subject !== 'string' || subject.length > 400 || !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(subject)
      || jwk?.kty !== 'EC' || jwk.crv !== 'P-256'
      || ![jwk.x, jwk.y, jwk.d].every(part => typeof part === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(part))) throw new Error();
    createPrivateKey({ key: jwk, format: 'jwk' });
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
    return { jwk, subject, publicKey };
  } catch {
    options.onError?.(new Error('Invalid Moimin Web Push configuration.'));
    return null;
  }
}

export function createLocalNotifications(db, options = {}) {
  const settings = pushSettings(options);
  const clock = options.now ?? Date.now;
  const android = createFcmDelivery({ now:clock,onError:options.onError,...options.fcm });
  const androidConfig=publicAndroidConfig(android,options.fcm?.androidConfig);
  db.exec([
    'CREATE TABLE IF NOT EXISTS moimin_push_devices(',
    ' id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
    ' endpoint TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, muted TEXT NOT NULL, updated INTEGER NOT NULL,',
    " provider TEXT NOT NULL DEFAULT 'WEB', installation TEXT NOT NULL DEFAULT ''",
    ') STRICT;',
    'CREATE INDEX IF NOT EXISTS moimin_push_user ON moimin_push_devices(uid,updated DESC,id);',
    'CREATE TABLE IF NOT EXISTS moimin_push_jobs(',
    ' device TEXT NOT NULL REFERENCES moimin_push_devices(id) ON DELETE CASCADE,',
    ' gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE, aid TEXT NOT NULL,',
    ' entry TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,',
    ' ready INTEGER NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL,',
    ' PRIMARY KEY (device, gid, aid)',
    ') STRICT;',
    'CREATE INDEX IF NOT EXISTS moimin_push_due ON moimin_push_jobs(ready);',
    'CREATE INDEX IF NOT EXISTS moimin_push_entry ON moimin_push_jobs(entry);',
    'CREATE TABLE IF NOT EXISTS moimin_android_push_targets(',
    ' id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES moimin_push_devices(id) ON DELETE CASCADE,',
    ' entry TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE, expires INTEGER NOT NULL, UNIQUE(device,entry)',
    ') STRICT;',
    'CREATE INDEX IF NOT EXISTS moimin_android_target_expiry ON moimin_android_push_targets(expires);',
    'CREATE INDEX IF NOT EXISTS moimin_android_target_entry ON moimin_android_push_targets(entry);',
    'CREATE TABLE IF NOT EXISTS moimin_alert_reads(',
    ' uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
    ' entry TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE, marked INTEGER NOT NULL,',
    ' PRIMARY KEY (uid, entry)',
    ') STRICT;',
    'CREATE INDEX IF NOT EXISTS moimin_alert_recent ON moimin_alert_reads(uid,marked DESC,entry);',
    "CREATE INDEX IF NOT EXISTS moimin_source_reply ON entries(json_extract(payload,'$.replyToMessageId'),seq DESC) WHERE kind='messages';",
    "CREATE INDEX IF NOT EXISTS moimin_source_notice ON entries(gid,seq DESC) WHERE kind='posts' AND json_extract(payload,'$.category')='NOTICE';",
    'CREATE TRIGGER IF NOT EXISTS moimin_enqueue_received_entry AFTER INSERT ON entries',
    " WHEN NEW.author IS NOT NULL AND (NEW.kind='messages' OR (NEW.kind='posts' AND json_extract(NEW.payload,'$.category')='NOTICE'))",
    " AND coalesce(json_extract(NEW.payload,'$.deleted'),0)=0",
    ' BEGIN',
    '  INSERT INTO moimin_push_jobs(device,gid,aid,entry,ready,expires,attempts)',
    "  SELECT s.id,NEW.gid,NEW.aid,NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER)+900000,0",
    "  FROM people p JOIN moimin_push_devices s ON s.uid=p.uid WHERE p.gid=NEW.gid AND p.status='APPROVED' AND p.uid<>NEW.author",
    "  AND NOT EXISTS(SELECT 1 FROM json_each(s.muted) WHERE value=CASE WHEN NEW.aid='' THEN 'group:'||NEW.gid ELSE 'activity:'||NEW.aid END)",
    '  ON CONFLICT(device,gid,aid) DO UPDATE SET entry=excluded.entry,ready=excluded.ready,expires=excluded.expires,attempts=0;',
    ' END;',
  ].join('\n'));
  const columns = new Set(db.prepare('PRAGMA table_info(moimin_push_devices)').all().map(column=>column.name));
  if (!columns.has('provider')) db.exec("ALTER TABLE moimin_push_devices ADD COLUMN provider TEXT NOT NULL DEFAULT 'WEB'");
  if (!columns.has('installation')) db.exec("ALTER TABLE moimin_push_devices ADD COLUMN installation TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS moimin_android_installation ON moimin_push_devices(uid,provider,installation)');
  const upsertDevice = db.prepare([
    'INSERT INTO moimin_push_devices(id,uid,endpoint,public_key,muted,updated,provider,installation) VALUES(?,?,?,?,?,?,?,?)',
    'ON CONFLICT(endpoint) DO UPDATE SET public_key=excluded.public_key,muted=excluded.muted,updated=excluded.updated,installation=excluded.installation',
    'WHERE moimin_push_devices.uid=excluded.uid AND moimin_push_devices.provider=excluded.provider RETURNING id',
  ].join(' '));
  const trimDevices = db.prepare([
    'DELETE FROM moimin_push_devices WHERE uid=? AND id<>? AND id NOT IN(',
    'SELECT id FROM moimin_push_devices WHERE uid=? AND id<>? ORDER BY updated DESC,id LIMIT 7)',
  ].join(' '));
  const removeDevice = db.prepare("DELETE FROM moimin_push_devices WHERE uid=? AND id=? AND provider='WEB'");
  const removeInstallation = db.prepare("DELETE FROM moimin_push_devices WHERE uid=? AND installation=? AND provider='ANDROID'");
  const trimInstallation = db.prepare("DELETE FROM moimin_push_devices WHERE uid=? AND installation=? AND provider='ANDROID' AND id<>?");
  const installed = db.prepare("SELECT 1 AS present FROM moimin_push_devices WHERE uid=? AND installation=? AND provider='ANDROID' AND public_key=?");
  const removeAccountDevices = db.prepare('DELETE FROM moimin_push_devices WHERE uid=?');
  const muteDevice = db.prepare("UPDATE moimin_push_devices SET muted=? WHERE uid=? AND id=? AND provider='WEB'");
  const readableGroup = "(g.owner=p.uid OR coalesce(json_extract(g.profile,'$.temporaryRoom.disposition'),'')<>'TRASH')";
  const entryRoom = "(e.aid<>'' AND EXISTS(SELECT 1 FROM appointments a WHERE a.id=e.aid AND a.gid=e.gid)"
    + " OR e.aid='' AND coalesce(json_extract(g.profile,'$.spaceType'),'')<>'ACTIVITY')";
  const readableEntry = [
    "JOIN people p ON p.gid=e.gid AND p.uid=? AND p.status='APPROVED' JOIN clubs g ON g.id=e.gid",
    `WHERE e.author IS NOT NULL AND e.author<>p.uid AND ${readableGroup} AND ${entryRoom}`,
    "AND coalesce(json_extract(e.payload,'$.deleted'),0)=0",
    `AND ${visibleEntry('e')} AND ${visibleMessageAttachment('e')}`,
  ].join(' ');
  const listReads = db.prepare([
    'SELECT e.id,e.gid,e.aid,e.kind FROM moimin_alert_reads r JOIN entries e ON e.id=r.entry',
    readableEntry, "AND r.uid=p.uid AND (e.kind='messages' OR (e.kind='posts' AND json_extract(e.payload,'$.category')='NOTICE'))",
    'ORDER BY r.marked DESC,r.entry LIMIT 300',
  ].join(' '));
  const accessibleAlert = [
    "JOIN people p ON p.gid=e.gid AND p.uid=$uid AND p.status='APPROVED' JOIN clubs g ON g.id=e.gid",
    `WHERE e.author<>$uid AND ${readableGroup} AND ${entryRoom} AND coalesce(json_extract(e.payload,'$.deleted'),0)=0`,
    "AND json_extract(e.payload,'$.createdAt') BETWEEN $since AND $now",
    `AND ${visibleEntry('e')} AND ${visibleMessageAttachment('e')}`,
  ].join(' ');
  const feed = db.prepare([
    'WITH mentions AS (',
    " SELECT e.id,e.seq,'MENTION' type FROM mention_refs m JOIN entries e ON e.id=m.entry",
    accessibleAlert, "AND m.uid=$uid AND e.kind='messages' ORDER BY e.seq DESC LIMIT 100",
    '), replies AS (',
    " SELECT e.id,e.seq,'REPLY' type FROM entries original JOIN entries e ON json_extract(e.payload,'$.replyToMessageId')=original.id",
    accessibleAlert, `AND original.author=$uid AND original.kind='messages' AND e.kind='messages' AND e.gid=original.gid AND e.aid=original.aid AND ${visibleEntry('original')}`,
    ' ORDER BY e.seq DESC LIMIT 100',
    '), notices AS (',
    " SELECT e.id,e.seq,'NOTICE' type FROM entries e",
    accessibleAlert, "AND e.kind='posts' AND json_extract(e.payload,'$.category')='NOTICE' ORDER BY e.seq DESC LIMIT 100",
    "), sources AS (SELECT * FROM mentions UNION ALL SELECT * FROM replies UNION ALL SELECT * FROM notices)",
    "SELECT e.id,e.gid,e.aid,s.type,json_extract(e.payload,'$.createdAt') created_at,",
    " json_extract(g.profile,'$.name') group_name,json_extract(a.payload,'$.title') activity_name,",
    " CASE WHEN json_extract(g.profile,'$.kind') IN ('HOBBY','GUIDE') THEN coalesce(nullif(author.nickname,''),u.display_name) ELSE u.display_name END sender,",
    " substr(json_extract(e.payload,'$.body'),1,360) body,json_extract(e.payload,'$.title') title,json_extract(e.payload,'$.stickerId') sticker",
    'FROM sources s JOIN entries e ON e.id=s.id JOIN clubs g ON g.id=e.gid JOIN users u ON u.id=e.author',
    'LEFT JOIN appointments a ON a.id=e.aid AND a.gid=e.gid LEFT JOIN people author ON author.gid=e.gid AND author.uid=e.author',
    "WHERE (e.aid<>'' AND a.id IS NOT NULL OR e.aid='' AND coalesce(json_extract(g.profile,'$.spaceType'),'')<>'ACTIVITY')",
    " AND coalesce(author.status,'')<>'BLOCKED' ORDER BY e.seq DESC, s.type LIMIT 300",
  ].join(' '));
  const insertRead = db.prepare([
    'INSERT INTO moimin_alert_reads(uid,entry,marked) SELECT p.uid,e.id,? FROM entries e',
    readableEntry, 'AND e.id=?',
    "AND CASE WHEN e.aid='' THEN 'group:'||e.gid ELSE 'activity:'||e.aid END=?",
    "AND CASE WHEN e.kind='messages' THEN 'message' WHEN e.kind='posts' AND json_extract(e.payload,'$.category')='NOTICE' THEN 'notice' END=?",
    'ON CONFLICT(uid,entry) DO UPDATE SET marked=excluded.marked',
  ].join(' '));
  const trimReads = db.prepare([
    'DELETE FROM moimin_alert_reads WHERE uid=? AND entry IN(',
    'SELECT entry FROM moimin_alert_reads WHERE uid=? ORDER BY marked DESC,entry LIMIT -1 OFFSET 300)',
  ].join(' '));
  const prune = db.prepare('DELETE FROM moimin_push_jobs WHERE expires<=? OR attempts>=?');
  const ready = db.prepare('SELECT device,gid,aid,entry FROM moimin_push_jobs WHERE ready<=? AND expires>? ORDER BY ready,device,gid,aid LIMIT ?');
  const claim = options.cloud && db.prepare('UPDATE moimin_push_jobs SET ready=? WHERE device=? AND gid=? AND aid=? AND entry=? AND ready<=? AND expires>?');
  const current = db.prepare([
    'SELECT s.endpoint,s.public_key,s.provider FROM moimin_push_jobs j JOIN moimin_push_devices s ON s.id=j.device',
    "JOIN people p ON p.gid=j.gid AND p.uid=s.uid AND p.status='APPROVED'",
    'JOIN entries e ON e.id=j.entry AND e.gid=j.gid AND e.aid=j.aid JOIN clubs g ON g.id=e.gid',
    'WHERE j.device=? AND j.gid=? AND j.aid=? AND j.entry=? AND j.expires>?',
    'AND e.author IS NOT NULL AND e.author<>s.uid',
    `AND ${readableGroup} AND ${entryRoom}`,
    "AND coalesce(json_extract(e.payload,'$.deleted'),0)=0",
    `AND ${visibleEntry('e')} AND ${visibleMessageAttachment('e')}`,
    "AND NOT EXISTS(SELECT 1 FROM json_each(s.muted) WHERE value=CASE WHEN j.aid='' THEN 'group:'||j.gid ELSE 'activity:'||j.aid END)",
  ].join(' '));
  const discard = db.prepare('DELETE FROM moimin_push_jobs WHERE device=? AND gid=? AND aid=? AND entry=?');
  const retry = db.prepare([
    'UPDATE moimin_push_jobs SET ready=? + (15000 << attempts), attempts=attempts+1',
    'WHERE device=? AND gid=? AND aid=? AND entry=?',
  ].join(' '));
  const expireDevice = db.prepare('DELETE FROM moimin_push_devices WHERE id=? AND endpoint=?');
  const rememberTarget = db.prepare([
    'INSERT INTO moimin_android_push_targets(id,device,entry,expires) VALUES(?,?,?,?)',
    'ON CONFLICT(device,entry) DO UPDATE SET expires=excluded.expires',
  ].join(' '));
  const readTarget = db.prepare('SELECT id FROM moimin_android_push_targets WHERE device=? AND entry=?');
  const trimTargets = db.prepare([
    'DELETE FROM moimin_android_push_targets WHERE device=? AND id IN(',
    'SELECT id FROM moimin_android_push_targets WHERE device=? ORDER BY expires DESC,id LIMIT -1 OFFSET 300)',
  ].join(' '));
  const pruneTargets = db.prepare('DELETE FROM moimin_android_push_targets WHERE expires<=?');
  const openAndroidTarget = db.prepare([
    "SELECT e.id,e.gid,e.aid,e.kind,json_extract(e.payload,'$.title') title,json_extract(e.payload,'$.body') body,",
    "json_extract(e.payload,'$.createdAt') createdAt, CASE WHEN NOT EXISTS(SELECT 1 FROM people sender WHERE sender.gid=e.gid AND sender.uid=e.author AND sender.status='BLOCKED')",
    "AND (e.kind='posts' AND json_extract(e.payload,'$.category')='NOTICE' OR e.kind='messages' AND (",
    'EXISTS(SELECT 1 FROM mention_refs m WHERE m.entry=e.id AND m.uid=p.uid)',
    `OR EXISTS(SELECT 1 FROM entries original WHERE original.id=json_extract(e.payload,'$.replyToMessageId') AND original.author=p.uid AND original.kind='messages' AND original.gid=e.gid AND original.aid=e.aid AND ${visibleEntry('original')})))`,
    'THEN 1 ELSE 0 END AS alertEligible',
    'FROM moimin_android_push_targets t JOIN moimin_push_devices d ON d.id=t.device',
    'JOIN entries e ON e.id=t.entry',readableEntry,
    "AND t.id=? AND t.expires>? AND d.uid=p.uid AND d.installation=? AND d.provider='ANDROID'",
  ].join(' '));
  function lookupAndroidTarget(uid,target,installation) {
    const lookup=()=>openAndroidTarget.get(uid,target,clock(),installation);
    const unexpected=error=>![error?.status,error?.statusCode].some(status=>Number.isInteger(status)&&status>=400&&status<500)
      && !['SQLITE_AUTH','SQLITE_PERM','UNAUTHORIZED','FORBIDDEN'].includes(error?.code);
    const failure=()=>Object.assign(new Error('Moimin notification open lookup failed.'),{code:'PUSH_OPEN_READ'});
    try { return lookup(); }
    catch(error) {
      if(!options.cloud || !unexpected(error)) throw error;
      options.onError?.(failure());
      // A remote read can lose its stream. Retry only the same authorized
      // lookup once, with a fresh clock so expired targets cannot be reopened.
      try { return lookup(); }
      catch(retryError) { if(!unexpected(retryError)) throw retryError; throw failure(); }
    }
  }
  let closed = false;
  const operatorChat = typeof options.operatorRole === 'function' ? createOperatorChatPush(db,{
    android, clock, operatorRole:options.operatorRole, closed:()=>closed, onError:options.onError,onMetric:options.onMetric,
  }) : null;
  let pending;
  let signer;
  let signerUntil = 0;

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function markOpenedAlert(entry,uid,target,installation) {
    if(!entry.alertEligible) return false;
    try {
      return transaction(()=>{
        const at=clock();
        const current=openAndroidTarget.get(uid,target,at,installation);
        if(!current?.alertEligible || typeof current.createdAt!=='string' || current.createdAt<new Date(at-alertWindow).toISOString() || current.createdAt>new Date(at).toISOString()) return false;
        const room=current.aid?'activity:'+current.aid:'group:'+current.gid;
        const source=current.kind==='posts'?'notice':'message';
        const {changes}=insertRead.run(at,uid,current.id,room,source);
        if(changes) trimReads.run(uid,uid);
        return changes>0;
      });
    } catch {
      // Marking a read is optional for opening the already authorized target.
      options.onError?.(Object.assign(new Error('Moimin notification open read marking failed.'),{code:'PUSH_OPEN_MARK'}));
      return false;
    }
  }

  function request(name, body, uid, androidSessionDigest = null) {
    check(Boolean(uid),401,'ACCOUNT_CHANGED');
    if (name === 'moimin_alert_feed') {
      const at = clock();
      const sourceRows = feed.all({ uid, since: new Date(at-alertWindow).toISOString(), now: new Date(at).toISOString() });
      const alerts = new Map();
      for (const item of sourceRows) {
        const isNotice = item.type === 'NOTICE';
        const room = item.aid ? 'activity:' + item.aid : 'group:' + item.gid;
        const id = alertPrefix + JSON.stringify([uid,isNotice?'notice':'message',room,item.id]);
        if (alerts.has(id)) continue;
        const title = isNotice ? '공지가 있어요' : item.type === 'MENTION' ? '나를 태그했어요' : '내 대화에 답장이 왔어요';
        const preview = isNotice ? [item.title,item.body].filter(Boolean).join(' · ') : item.body || (item.sticker ? '이모티콘 답장' : '');
        alerts.set(id,{ id,type:item.type,createdAt:item.created_at,title,preview:shortText(preview,180),
          route:item.aid?'activitychat-'+item.aid:'groupchat-'+item.gid,roomId:room,groupId:item.gid,
          groupName:shortText(item.group_name,100),roomTitle:shortText(item.activity_name || item.group_name,100),
          ...(isNotice?{noticeId:item.id}:{messageId:item.id,senderName:shortText(item.sender,60)}),
          ...(item.aid?{activityId:item.aid}:{}),
        });
        if (alerts.size===100) break;
      }
      return [...alerts.values()];
    }
    if (name === 'moimin_alert_reads') {
      return listReads.all(uid).map(item => alertPrefix + JSON.stringify([
        uid, item.kind === 'messages' ? 'message' : 'notice', item.aid ? 'activity:' + item.aid : 'group:' + item.gid, item.id,
      ]));
    }
    if (name === 'moimin_alert_mark_read') {
      check(Array.isArray(body.p_alert_ids) && body.p_alert_ids.length <= 100);
      const items = body.p_alert_ids.map(id => alertParts(uid,id));
      transaction(() => {
        const stamp = clock();
        for (const [source, room, entry] of items) insertRead.run(stamp,uid,entry,room,source);
        trimReads.run(uid,uid);
      });
      return { ok: true };
    }
    if (name.startsWith('moimin_android_push_')) {
      const installation = body.p_installation_id;
      check(typeof installation === 'string' && uuid.test(installation));
      if (name === 'moimin_android_push_status') {
        const available=!!android && body.p_project === android.project;
        const canReceive=available && androidSessionDigest && operatorChat?.canReceive(uid);
        return { available, enabled: !!android && !!installed.get(uid,installation,android.project),
          ...(canReceive ? {operatorAlertsAvailable:true,operatorAlertsEnabled:operatorChat.enabled(uid,installation,androidSessionDigest)} : {}) };
      }
      if (name === 'moimin_android_push_remove') {
        removeInstallation.run(uid,installation);
        return { ok: true };
      }
      if (name === 'moimin_android_push_open') {
        check(typeof body.p_target === 'string' && uuid.test(body.p_target));
        const entry = lookupAndroidTarget(uid,body.p_target,installation);
        check(entry,404,'push-target-not-found');
        const alertRead=markOpenedAlert(entry,uid,body.p_target,installation);
        return { groupId:entry.gid,activityId:entry.aid,entryId:entry.id,notice:entry.kind==='posts',
          ...(alertRead?{alertRead:true}:{}),
          ...(entry.kind==='posts'?{ title:entry.title,body:entry.body }:{}) };
      }
      check(android,503,'FCM_NOT_CONFIGURED');
      check(body.p_project === android.project && validFcmToken(body.p_token));
      const muted = subscriptionRooms(body.p_muted_rooms ?? []);
      const operatorAlerts=body.p_operator_alerts;
      check(!Object.hasOwn(body,'p_operator_alerts') || typeof operatorAlerts === 'boolean');
      return transaction(() => {
        const canReceive=androidSessionDigest && operatorChat?.canReceive(uid);
        check(operatorAlerts!==true || canReceive,403,'OPERATOR_PUSH_FORBIDDEN');
        const item = upsertDevice.get(randomUUID(),uid,body.p_token,android.project,muted,clock(),'ANDROID',installation);
        check(item,403,'push-endpoint-already-registered');
        trimInstallation.run(uid,installation,item.id);
        trimDevices.run(uid,item.id,uid,item.id);
        operatorChat?.configure(item.id,installation,operatorAlerts,androidSessionDigest);
        return { ok:true,...(operatorAlerts!==undefined ? {operatorAlertsEnabled:operatorAlerts} : {}) };
      });
    }
    if (name === 'moimin_push_register') {
      check(settings,503,'PUSH_NOT_CONFIGURED');
      const endpoint = typeof body.p_endpoint === 'string' && allowedPushEndpoint(body.p_endpoint);
      check(endpoint);
      const muted = subscriptionRooms(body.p_muted_rooms ?? []);
      return transaction(() => {
        const item = upsertDevice.get(randomUUID(),uid,endpoint.href,settings.publicKey,muted,clock(),'WEB','');
        check(item,403,'push-endpoint-already-registered');
        trimDevices.run(uid,item.id,uid,item.id);
        return item.id;
      });
    }
    check(typeof body.p_subscription_id === 'string' && uuid.test(body.p_subscription_id));
    if (name === 'moimin_push_remove') removeDevice.run(uid, body.p_subscription_id);
    else if (name === 'moimin_push_sync_muted') {
      const changed = muteDevice.run(subscriptionRooms(body.p_room_ids), uid, body.p_subscription_id).changes;
      check(changed,404,'push-device-not-found');
    } else check(false,404);
    return { ok: true };
  }

  async function drain() {
    const at = clock();
    prune.run(at,maxAttempts);
    pruneTargets.run(at);
    if (!settings && !android) return;
    const jobs = ready.all(at,at,batchSize);
    if (!jobs.length) return;
    if (settings && (!signer || at >= signerUntil)) {
      signer = await vapidSigner(settings.jwk,settings.subject);
      signerUntil = at + 45 * 60_000;
    }
    for (let offset=0; !closed && offset<jobs.length; offset+=8) {
      await Promise.all(jobs.slice(offset,offset+8).map(async job => {
        const key = [job.device,job.gid,job.aid,job.entry];
        let stage='CLAIM', claimed=!claim;
        let channel;
        try {
          // Each delivery has a short, recoverable cross-instance lease. New entries replace the old job atomically.
          if (claim) {
            const claimedAt=clock();
            if(claim.run(claimedAt+60_000,...key,claimedAt,claimedAt).changes!==1)return;
            claimed=true;
          }
          stage='SCOPE';
          const active = () => !closed && current.get(...key,clock());
          const target = active();
          if (!target) { if (!closed) discard.run(...key); return; }
          let outcome = 'discard';
          if (target.provider==='ANDROID' && target.public_key===android?.project) {
            channel='PUSH_ANDROID';
            // Use a separate read after the upsert so remote SQLite RETURNING results
            // cannot leave a committed target without a usable delivery pointer.
            stage='TARGET';
            rememberTarget.run(randomUUID(),job.device,job.entry,clock()+openWindow);
            const pointer=readTarget.get(job.device,job.entry);
            if (pointer) {
              stage='TRIM';
              trimTargets.run(job.device,job.device);
              stage='FCM';
              outcome=await android.send(target.endpoint,pointer.id,()=>active()?.endpoint===target.endpoint);
            } else {
              outcome='retry';
            }
          } else if (target.provider==='WEB' && target.public_key===settings?.publicKey) {
            channel='PUSH_WEB';
            stage='WEB';
            const send = (url,init) => active()?.endpoint === url.href
              ? (options.fetcher ?? fetch)(url,init) : new Response(null,{ status: 400 });
            outcome=await deliverPush(target.endpoint,signer,send);
          }
          if (closed) return;
          if(channel)options.onMetric?.(channel,({delivered:'SUCCESS',expired:'EXPIRED',retry:'RETRY',discard:'FAILED'})[outcome]||'FAILED');
          stage='SETTLE';
          if (outcome === 'expired') expireDevice.run(job.device,target.endpoint);
          else if (outcome === 'retry') retry.run(clock(),...key);
          else discard.run(...key);
        } catch {
          if(channel&&stage!=='SETTLE')options.onMetric?.(channel,'FAILED');
          // Do not strand the batch behind one failed job or log device/user data.
          options.onError?.(Object.assign(new Error('Moimin notification delivery failed.'),{code:'PUSH_'+stage}));
          if (claimed && !closed) {
            try { retry.run(clock(),...key); }
            catch { options.onError?.(Object.assign(new Error('Moimin notification retry failed.'),{code:'PUSH_RETRY'})); }
          }
        }
      }));
    }
  }

  return {
    handles: name => names.has(name),
    config: () => ({ publicKey: settings?.publicKey ?? '', ...(androidConfig&&{android:androidConfig}) }),
    request,
    revokeAccount: uid => removeAccountDevices.run(uid),
    kick() {
      if (closed) return;
      pending ??= Promise.allSettled([drain(),operatorChat?.drain()]).then(results=>{
        if (results.some(result=>result.status==='rejected')) options.onError?.(new Error('Moimin notification delivery failed.'));
      }).finally(() => { pending = undefined; });
      return pending;
    },
    close() { closed = true; },
  };
}
