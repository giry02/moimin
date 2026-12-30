import { calculateSettlement, isSettlementLedger } from '../../src/settlementModel.ts';
import { operatorObjectId, operatorPreview, operatorUuid, requireOperator as require } from './operator-moderation.mjs';

const pageSize = 25;
const dayMs = 86_400_000;
const minuteMs = 60_000;
const offset = 9 * 3_600_000;
const channels = ['SIGNUP', 'MAIL', 'PUSH_WEB', 'PUSH_ANDROID', 'AI', 'MAP', 'BUSINESS'];
const outcomes = ['SUCCESS', 'FAILED', 'BLOCKED', 'RETRY', 'EXPIRED'];
const kinds = ['MESSAGE', 'POST', 'COMMENT', 'MEDIA'];
const kstDay = now => Math.floor((now + offset) / dayMs);
const iso = value => new Date(value).toISOString();
const title = value => operatorPreview(value, 120);

function query(params, keys) {
  require([...params.keys()].every(key => keys.includes(key))
    && keys.every(key => params.getAll(key).length <= 1), 400, 'INVALID_WORKBENCH_FILTER');
}

function cursorFrom(raw, check) {
  if (!raw) return undefined;
  require(raw.length <= 1100 && /^[A-Za-z\d_-]+$/u.test(raw), 400, 'INVALID_WORKBENCH_CURSOR');
  let value;
  try { value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); }
  catch { require(false, 400, 'INVALID_WORKBENCH_CURSOR'); }
  require(Array.isArray(value) && check(value), 400, 'INVALID_WORKBENCH_CURSOR');
  return value;
}

const timestamp = value => typeof value === 'string' && value.length <= 35 && Number.isFinite(Date.parse(value));
function pack(rows, cursor, select = row => row) {
  const page = rows.slice(0, pageSize);
  return { items: page.map(select), nextCursor: rows.length > pageSize
    ? Buffer.from(JSON.stringify(cursor(page.at(-1)))).toString('base64url') : null };
}

export function createOperatorWorkbench(db, { moderation, now = Date.now, isMember, configured = () => ({}) }) {
  db.exec(`CREATE TABLE IF NOT EXISTS operator_service_events(
    bucket_ms INTEGER NOT NULL, channel TEXT NOT NULL, outcome TEXT NOT NULL,
    last_ms INTEGER NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY(bucket_ms,channel,outcome)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS operator_workbench_metadata(id INTEGER PRIMARY KEY CHECK(id=1), began_ms INTEGER NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS operator_settlement_shares(
    ticket_id TEXT PRIMARY KEY REFERENCES support_tickets(id) ON DELETE CASCADE,
    gid TEXT NOT NULL, aid TEXT NOT NULL, linked_at TEXT NOT NULL, revoked_at TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS operator_duplicate_report_target ON reports(gid,kind,target,created DESC,id DESC);`);
  db.prepare('INSERT OR IGNORE INTO operator_workbench_metadata(id,began_ms) VALUES(1,?)').run(now());

  const addEvent = db.prepare(`INSERT INTO operator_service_events(bucket_ms,channel,outcome,last_ms,count)
    VALUES(?,?,?,?,1) ON CONFLICT(bucket_ms,channel,outcome) DO UPDATE SET
    last_ms=max(last_ms,excluded.last_ms),count=count+1`);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const member = (gid, uid) => typeof isMember === 'function' ? isMember(gid, uid)
    : Boolean(one("SELECT 1 FROM people WHERE gid=? AND uid=? AND status='APPROVED'", gid, uid));
  let prunedDay;

  function record(channel, outcome) {
    if (!channels.includes(channel) || !outcomes.includes(outcome)) return false;
    const at = now();
    addEvent.run(Math.floor(at / minuteMs) * minuteMs, channel, outcome, at);
    const day = kstDay(at);
    if (prunedDay !== day) {
      db.prepare('DELETE FROM operator_service_events WHERE bucket_ms<?').run((day - 30) * dayMs - offset);
      prunedDay = day;
    }
    return true;
  }

  function reportGroups(params, operator) {
    moderation.assertRole(operator, 'OWNER', 'MODERATOR');
    query(params, ['status', 'cursor']);
    const status = params.get('status') ?? 'OPEN';
    require(status === 'OPEN' || status === 'ALL', 400, 'INVALID_WORKBENCH_FILTER');
    const cursor = cursorFrom(params.get('cursor'), row => row.length === 5 && row[0] === status && timestamp(row[1])
      && operatorObjectId(row[2]) && kinds.includes(row[3]) && operatorObjectId(row[4]));
    const [ , at, gid, kind, target ] = cursor ?? [];
    const rows = all(`WITH targets AS (
      SELECT gid,kind,target,max(created) AS latest,min(created) AS oldest,count(*) AS total,
        sum(status='OPEN') AS pending,sum(status='RESOLVED') AS resolved,sum(status='DISMISSED') AS dismissed
      FROM reports GROUP BY gid,kind,target HAVING count(*)>1 AND (?='ALL' OR sum(status='OPEN')>0)
    ) SELECT x.*,json_extract(g.profile,'$.name') AS group_name FROM targets x JOIN clubs g ON g.id=x.gid
      WHERE (? IS NULL OR x.latest<? OR (x.latest=? AND (x.gid,x.kind,x.target)>(?,?,?)))
      ORDER BY x.latest DESC,x.gid,x.kind,x.target LIMIT ?`, status, at ?? null, at ?? null, at ?? null,
    gid ?? null, kind ?? null, target ?? null, pageSize + 1);
    return pack(rows, row => [status,row.latest,row.gid,row.kind,row.target], row => ({
      groupId:row.gid, groupName:title(row.group_name), kind:row.kind, targetId:row.target,
      latestAt:row.latest, firstAt:row.oldest, total:Number(row.total), pending:Number(row.pending),
      resolved:Number(row.resolved), dismissed:Number(row.dismissed),
    }));
  }

  function reportCases(params, operator) {
    moderation.assertRole(operator, 'OWNER', 'MODERATOR');
    query(params, ['groupId', 'kind', 'targetId', 'cursor']);
    const groupId = params.get('groupId'), kind = params.get('kind'), targetId = params.get('targetId');
    require(operatorObjectId(groupId) && kinds.includes(kind) && operatorObjectId(targetId), 400, 'INVALID_WORKBENCH_FILTER');
    const cursor = cursorFrom(params.get('cursor'), row => row.length === 5 && row[0] === groupId && row[1] === kind
      && row[2] === targetId && timestamp(row[3]) && operatorUuid(row[4]));
    const at = cursor?.[3] ?? null, id = cursor?.[4] ?? null;
    const rows = all(`SELECT id,reason,status,created FROM reports WHERE gid=? AND kind=? AND target=?
      AND (? IS NULL OR (created,id)<(?,?)) ORDER BY created DESC,id DESC LIMIT ?`,
    groupId, kind, targetId, at, at, id, pageSize + 1);
    return pack(rows, row => [groupId,kind,targetId,row.created,row.id], row => ({
      id:row.id, reason:title(row.reason), status:row.status, createdAt:row.created,
    }));
  }

  function diagnostics(params, operator) {
    moderation.assertRole(operator, 'OWNER');
    query(params, ['days', 'channel']);
    const days = Number(params.get('days') ?? '1'), channel = params.get('channel') ?? '';
    require([1,7,30].includes(days) && (!channel || channels.includes(channel)), 400, 'INVALID_WORKBENCH_FILTER');
    const at = now(), day = kstDay(at), start = (day - days + 1) * dayMs - offset;
    const cfg = configured() || {};
    const daySettings = one('SELECT began_ms FROM operator_workbench_metadata WHERE id=1');
    // The application counters represent admission to a local budget and include upstream errors.
    const aggregate = table => {
      const row = one(`SELECT coalesce(sum(requests),0) AS total,count(*) AS accounts FROM ${table} WHERE day=?`, day);
      return { used:Number(row.total), accounts:Number(row.accounts) };
    };
    const configuredFlag = value => typeof value === 'boolean' ? value : null;
    const ai = aggregate('room_ai_daily'), map = aggregate('route_daily'), business = aggregate('business_search_daily');
    const registry = one(`SELECT count(*) AS total,coalesce(sum(attempts>0),0) AS retrying
      FROM moimin_push_jobs WHERE expires>?`, at);
    const devices = all('SELECT provider,count(*) AS count FROM moimin_push_devices GROUP BY provider');
    const activity = all(`SELECT channel,outcome,sum(count) AS count FROM operator_service_events
      WHERE bucket_ms>=? GROUP BY channel,outcome`, start);
    const recent = all(`SELECT channel,outcome,count,last_ms FROM operator_service_events
      WHERE bucket_ms>=? AND (?='' OR channel=?) ORDER BY bucket_ms DESC,last_ms DESC,channel,outcome LIMIT 60`, start, channel, channel);
    return { measuredFrom:iso(daySettings.began_ms), from:iso(start), asOf:iso(at), days,
      quotas: {
        ai:{ ...ai, globalUsed:Number(one('SELECT requests FROM room_ai_global_daily WHERE id=1 AND day=?',day)?.requests ?? 0), dailyLimit:500, perAccount:30, configured:configuredFlag(cfg.ai) },
        map:{ ...map, globalUsed:null, dailyLimit:null, perAccount:60, configured:configuredFlag(cfg.map) },
        business:{ ...business, globalUsed:Number(one('SELECT requests FROM business_search_global_daily WHERE id=1 AND day=?',day)?.requests ?? 0), dailyLimit:5000, perAccount:100, configured:configuredFlag(cfg.business) },
      },
      push:{ queued:Number(registry.total), retrying:Number(registry.retrying),
        webDevices:Number(devices.find(item => item.provider === 'WEB')?.count ?? 0),
        androidDevices:Number(devices.find(item => item.provider === 'ANDROID')?.count ?? 0),
        webConfigured:configuredFlag(cfg.webPush), androidConfigured:configuredFlag(cfg.androidPush) },
      signup:{ available:configuredFlag(cfg.emailSignup), mailConfigured:configuredFlag(cfg.emailDelivery) },
      activity:activity.map(item => ({ channel:item.channel,outcome:item.outcome,count:Number(item.count) })),
      events:recent.map(item => ({ channel:item.channel,outcome:item.outcome,count:Number(item.count),at:iso(item.last_ms) })),
    };
  }

  function currentTicket(uid, id) {
    require(operatorUuid(id), 400, 'INVALID_WORKBENCH_FILTER');
    const row = one("SELECT id,status FROM support_tickets WHERE requester=? AND id=? AND kind='INQUIRY'", uid, id);
    require(row, 404, 'SUPPORT_TICKET_NOT_FOUND');
    return row;
  }

  const scopeRows = `SELECT s.gid,s.aid,s.revision,json_extract(c.profile,'$.name') AS group_name,
    json_extract(a.payload,'$.title') AS appointment_name,json_extract(a.payload,'$.date') AS appointment_date,
    json_extract(a.payload,'$.status') AS appointment_status
    FROM settlements s JOIN clubs c ON c.id=s.gid LEFT JOIN appointments a ON a.gid=s.gid AND a.id=s.aid
    JOIN people p ON p.gid=s.gid AND p.uid=@uid AND p.status='APPROVED'
    WHERE (s.aid='' AND coalesce(json_extract(c.profile,'$.spaceType'),'')<>'ACTIVITY' OR a.id IS NOT NULL
      AND (json_extract(a.payload,'$.leadId')=@uid OR EXISTS(SELECT 1 FROM json_each(a.payload,'$.participants') rec
        WHERE rec.key=@uid AND rec.value='JOINED')))`;
  const scopeOutput = row => ({ groupId:row.gid, groupName:title(row.group_name), appointmentId:row.aid || null,
    appointmentName:title(row.appointment_name) });

  function validScope(uid, gid, aid) {
    const row=one(scopeRows+' AND s.gid=@gid AND s.aid=@aid', {uid,gid,aid});
    require(row && member(gid,uid), 404, 'SETTLEMENT_SHARE_UNAVAILABLE');
    return row;
  }

  function visibleScope(uid, scope) {
    if (!scope) return null;
    if (scope.revoked_at) return { groupId:scope.gid,groupName:'',appointmentId:scope.aid || null,appointmentName:'',
      linkedAt:scope.linked_at,revokedAt:scope.revoked_at,available:false };
    const row=one(scopeRows+' AND s.gid=@gid AND s.aid=@aid', {uid,gid:scope.gid,aid:scope.aid});
    const available=Boolean(row && member(scope.gid,uid));
    return { ...(available ? scopeOutput(row) : {groupId:scope.gid,groupName:'',appointmentId:scope.aid || null,appointmentName:''}),
      linkedAt:scope.linked_at,revokedAt:null,available };
  }

  function settlementScopes(uid, ticketId) {
    const ticket=currentTicket(uid,ticketId);
    const scope=visibleScope(uid,one('SELECT * FROM operator_settlement_shares WHERE ticket_id=?',ticketId));
    const rows=scope || ticket.status!=='OPEN' ? [] : all(scopeRows+` ORDER BY
      coalesce(json_extract(a.payload,'$.date'),c.created) DESC,s.gid,s.aid LIMIT 100`, {uid});
    return { scope, items:rows.map(scopeOutput) };
  }

  function linkSettlement(uid,ticketId,input) {
    require(input && typeof input==='object' && !Array.isArray(input),400,'INVALID_WORKBENCH_FILTER');
    const keys=Object.keys(input).sort().join(',');
    require(keys==='revoke' && input.revoke===true || keys==='appointmentId,groupId' && operatorObjectId(input.groupId)
      && (input.appointmentId===null || operatorObjectId(input.appointmentId)),400,'INVALID_WORKBENCH_FILTER');
    db.exec('BEGIN IMMEDIATE');
    try {
      const ticket=currentTicket(uid,ticketId);
      const existing=one('SELECT * FROM operator_settlement_shares WHERE ticket_id=?',ticketId);
      if (input.revoke) {
        require(existing,404,'SETTLEMENT_SHARE_UNAVAILABLE');
        db.prepare(`UPDATE operator_settlement_shares SET revoked_at=? WHERE ticket_id=? AND revoked_at IS NULL`).run(iso(now()),ticketId);
      } else {
        const aid=input.appointmentId || '';
        if (existing) {
          require(!existing.revoked_at && existing.gid===input.groupId && existing.aid===aid,409,'SETTLEMENT_SHARE_EXISTS');
        } else {
          require(ticket.status==='OPEN',409,'SETTLEMENT_SHARE_CLOSED');
          validScope(uid,input.groupId,aid);
          db.prepare('INSERT INTO operator_settlement_shares(ticket_id,gid,aid,linked_at) VALUES(?,?,?,?)')
            .run(ticketId,input.groupId,aid,iso(now()));
        }
      }
      const response=settlementScopes(uid,ticketId);
      db.exec('COMMIT');
      return response;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function settlement(params,operator) {
    moderation.assertRole(operator,'OWNER','SUPPORT');
    query(params,['ticketId']);
    const ticketId=params.get('ticketId');
    require(operatorUuid(ticketId),400,'INVALID_WORKBENCH_FILTER');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row=one(`SELECT s.gid,s.aid,s.linked_at,t.requester,t.status FROM operator_settlement_shares s
        JOIN support_tickets t ON t.id=s.ticket_id AND t.kind='INQUIRY' WHERE s.ticket_id=? AND s.revoked_at IS NULL`,ticketId);
      require(row,404,'SETTLEMENT_SHARE_UNAVAILABLE');
      require(row.requester!==operator.id,404,'SETTLEMENT_SHARE_UNAVAILABLE');
      const scope=validScope(row.requester,row.gid,row.aid);
      const stored=one('SELECT payload FROM settlements WHERE gid=? AND aid=?',row.gid,row.aid);
      const ledger=stored && JSON.parse(stored.payload);
      require(isSettlementLedger(ledger),404,'SETTLEMENT_SHARE_UNAVAILABLE');
      const calculation=calculateSettlement(ledger);
      const transfers = ledger.final?.transfers ?? calculation.transfers;
      const response={ ticketId,status:row.status,linkedAt:row.linked_at,scope:{ ...scopeOutput(scope),
        appointmentDate:scope.appointment_date ?? null,appointmentStatus:scope.appointment_status ?? null }, summary:{
        state:ledger.final?'FINALIZED':'OPEN',closedAt:ledger.final?.closedAt ?? null,budget:ledger.budget,
        deposits:calculation.depositTotal,spent:calculation.spent,balance:calculation.potBalance,
        expenses:ledger.expenses.length,participants:calculation.participants.filter(item => item.active !== false).length,
        transfers:transfers.length,paidTransfers:transfers.filter(item => item.paid).length,
      } };
      moderation.record(operator,'VIEW_SETTLEMENT_SUPPORT','SUPPORT',ticketId,null);
      db.exec('COMMIT');
      return response;
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }

  return { record, reportGroups, reportCases, diagnostics, settlement, settlementScopes, linkSettlement };
}
