import { randomUUID } from 'node:crypto';
import { operatorObjectId, operatorPreview, operatorUuid, requireOperator as require } from './operator-moderation.mjs';

const pageSize = 25;
const kinds = ['INQUIRY', 'REPORT_APPEAL', 'ACTION_APPEAL'];
const statuses = ['OPEN', 'ANSWERED'];
const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const newest = 'ORDER BY created_at DESC,id DESC';

function fields(input, required, optional = []) {
  require(input && typeof input === 'object' && !Array.isArray(input)
    && required.every(key => Object.hasOwn(input, key))
    && Object.keys(input).every(key => required.includes(key) || optional.includes(key)), 400, 'INVALID_SUPPORT_INPUT');
}

function supportText(input, length) {
  require(typeof input === 'string' && input.trim() && input.trim().length <= length && !invalidText.test(input), 400, 'INVALID_SUPPORT_INPUT');
  return input.trim();
}

function queryParams(params, allowed) {
  require([...params.keys()].every(key => allowed.includes(key))
    && allowed.every(key => params.getAll(key).length <= 1), 400, 'INVALID_SUPPORT_FILTER');
}

function cursorFrom(params, scope) {
  const encoded = params.get('cursor');
  if (!encoded) return { at: null, id: null };
  require(encoded.length <= 512 && /^[A-Za-z0-9_-]+$/u.test(encoded), 400, 'INVALID_SUPPORT_CURSOR');
  let cursor;
  try { cursor = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); }
  catch { require(false, 400, 'INVALID_SUPPORT_CURSOR'); }
  require(Array.isArray(cursor) && cursor.length === 3 && cursor[0] === scope && operatorUuid(cursor[2])
    && typeof cursor[1] === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(cursor[1])
    && Number.isFinite(Date.parse(cursor[1])), 400, 'INVALID_SUPPORT_CURSOR');
  return { at: cursor[1], id: cursor[2] };
}

function nextCursor(rows, scope) {
  return rows.length > pageSize
    ? Buffer.from(JSON.stringify([scope, rows[pageSize - 1].created_at, rows[pageSize - 1].id])).toString('base64url') : null;
}

function ticketData(row, operator = false) {
  return { id: row.id, kind: row.kind, status: row.status, title: row.title, body: row.body,
    reply: row.reply, createdAt: row.created_at, answeredAt: row.answered_at, userReadAt: row.user_read_at,
    reportId: row.report_id, actionId: row.action_id,
    ...(operator ? { requester: { id: row.requester, displayName: operatorPreview(row.requester_name, 80) } } : {}) };
}

const userCanSeeGroup = `(g.owner=:uid OR EXISTS(SELECT 1 FROM people p WHERE p.gid=g.id AND p.uid=:uid AND p.status='APPROVED'))`;
const userReportRows = `SELECT r.id,r.kind,r.status,r.reason,r.created,v.reviewed_at,
  CASE WHEN ${userCanSeeGroup} THEN json_extract(g.profile,'$.name') ELSE '' END AS group_name,
  t.id AS appeal_id, seen.read_revision
  FROM reports r JOIN clubs g ON g.id=r.gid LEFT JOIN operator_report_reviews v ON v.report_id=r.id
  LEFT JOIN support_tickets t ON t.requester=:uid AND t.kind='REPORT_APPEAL' AND t.report_id=r.id
  LEFT JOIN support_outcome_reads seen ON seen.uid=:uid AND seen.kind='REPORT' AND seen.subject_id=r.id
  WHERE r.reporter=:uid`;
const affectedAction = `(
  (a.kind='RESTRICT_ACCOUNT' AND a.target_id=:uid)
  OR (a.kind='HIDE_GROUP' AND g.owner=:uid)
  OR (a.kind='HIDE_CONTENT' AND (
    (a.target_type IN ('POST','MESSAGE') AND EXISTS(SELECT 1 FROM entries e WHERE e.id=a.target_id AND e.gid=a.group_id AND e.author=:uid
      AND e.kind=CASE a.target_type WHEN 'POST' THEN 'posts' ELSE 'messages' END))
    OR (a.target_type='COMMENT' AND EXISTS(SELECT 1 FROM comments c JOIN entries e ON e.id=c.post WHERE c.id=a.target_id AND e.gid=a.group_id AND c.uid=:uid))
    OR (a.target_type='MEDIA' AND EXISTS(SELECT 1 FROM media m WHERE m.id=a.target_id AND m.gid=a.group_id AND m.uid=:uid)))))`;
const userActionRows = `SELECT a.id,a.kind,a.target_type,a.created_at,a.expires_at,a.restored_at,
  CASE WHEN ${userCanSeeGroup} THEN json_extract(g.profile,'$.name') ELSE '' END AS group_name,
  t.id AS appeal_id, seen.read_revision
  FROM operator_actions a LEFT JOIN clubs g ON g.id=a.group_id
  LEFT JOIN support_tickets t ON t.requester=:uid AND t.kind='ACTION_APPEAL' AND t.action_id=a.id
  LEFT JOIN support_outcome_reads seen ON seen.uid=:uid AND seen.kind='ACTION' AND seen.subject_id=a.id
  WHERE ${affectedAction}`;

function reportOutcome(row) {
  const revision = row.status === 'OPEN' ? '' : `${row.status}:${row.reviewed_at || row.created}`;
  return { revision, result: { id: row.id, kind: row.kind, status: row.status, reason: row.reason,
    groupName: operatorPreview(row.group_name, 180), createdAt: row.created, reviewedAt: row.reviewed_at ?? null,
    appealId: row.appeal_id ?? null, revision: revision || null, unread: Boolean(revision && revision !== row.read_revision) } };
}

function actionOutcome(row, at) {
  const expired = row.expires_at && row.expires_at <= at;
  const revision = row.restored_at ? `RESTORED:${row.restored_at}`
    : expired ? `EXPIRED:${row.expires_at}` : `APPLIED:${row.created_at}`;
  return { revision, result: { id: row.id, kind: row.kind, targetType: row.target_type, groupName: operatorPreview(row.group_name, 180),
    createdAt: row.created_at, expiresAt: row.expires_at, restoredAt: row.restored_at,
    active: !row.restored_at && !expired, appealId: row.appeal_id ?? null, revision, unread: revision !== row.read_revision } };
}

export function createOperatorSupport(db, { moderation, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS support_tickets(
    id TEXT PRIMARY KEY, requester TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('INQUIRY','REPORT_APPEAL','ACTION_APPEAL')),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','ANSWERED')),
    title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
    report_id TEXT, action_id TEXT, request_key TEXT, reply TEXT, answered_at TEXT, user_read_at TEXT,
    CHECK((kind='INQUIRY' AND report_id IS NULL AND action_id IS NULL)
      OR (kind='REPORT_APPEAL' AND report_id IS NOT NULL AND action_id IS NULL)
      OR (kind='ACTION_APPEAL' AND report_id IS NULL AND action_id IS NOT NULL)),
    CHECK((status='OPEN' AND reply IS NULL AND answered_at IS NULL AND user_read_at IS NULL)
      OR (status='ANSWERED' AND reply IS NOT NULL AND answered_at IS NOT NULL)),
    UNIQUE(requester,kind,report_id), UNIQUE(requester,kind,action_id), UNIQUE(requester,request_key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS support_by_requester ON support_tickets(requester,created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS support_by_status ON support_tickets(kind,status,created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS support_unread_answers ON support_tickets(requester) WHERE status='ANSWERED' AND user_read_at IS NULL;
  CREATE INDEX IF NOT EXISTS support_reports_by_reporter ON reports(reporter,created DESC,id DESC);
  CREATE INDEX IF NOT EXISTS support_actions_by_date ON operator_actions(created_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS support_outcome_reads(
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('REPORT','ACTION')),
    subject_id TEXT NOT NULL, read_revision TEXT NOT NULL, PRIMARY KEY(uid,kind,subject_id)
  ) STRICT;`);

  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const time = () => new Date(now()).toISOString();
  function transaction(work, begin = 'BEGIN IMMEDIATE') {
    db.exec(begin);
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function ownTicket(uid, id) {
    require(operatorUuid(id), 400, 'INVALID_SUPPORT_ID');
    const row = one('SELECT * FROM support_tickets WHERE requester=? AND id=?', uid, id);
    require(row, 404, 'SUPPORT_TICKET_NOT_FOUND');
    return row;
  }

  function ownReport(uid, id) {
    const row = one(userReportRows + ' AND r.id=:id', { uid, id });
    require(row, 404, 'SUPPORT_OUTCOME_NOT_FOUND');
    return reportOutcome(row).result;
  }

  function ownAction(uid, id, at) {
    const row = one(userActionRows + ' AND a.id=:id', { uid, id });
    require(row, 404, 'SUPPORT_OUTCOME_NOT_FOUND');
    return actionOutcome(row, at).result;
  }

  function userOverview(uid, params = new URLSearchParams()) {
    require(operatorObjectId(uid), 401, 'ACCOUNT_CHANGED');
    queryParams(params, ['cursor']);
    const scope = 'member:' + uid;
    const cursor = cursorFrom(params, scope);
    return transaction(() => {
      const rows = all(`SELECT * FROM support_tickets WHERE requester=?
        AND (? IS NULL OR created_at<? OR (created_at=? AND id<?)) ${newest} LIMIT ?`,
      uid, cursor.at, cursor.at, cursor.at, cursor.id, pageSize + 1);
      const at = time();
      const reports = all(userReportRows + ' ORDER BY r.created DESC,r.id DESC LIMIT :limit', { uid, limit: pageSize })
        .map(row => reportOutcome(row).result);
      const actions = all(userActionRows + ' ORDER BY a.created_at DESC,a.id DESC LIMIT :limit', { uid, limit: pageSize })
        .map(row => actionOutcome(row, at).result);
      const unreadAnswers = Number(one(`SELECT count(*) AS n FROM support_tickets
        WHERE requester=? AND status='ANSWERED' AND user_read_at IS NULL`, uid).n);
      return { tickets: rows.slice(0, pageSize).map(row => ticketData(row)), reports, actions, nextCursor: nextCursor(rows, scope),
        unreadCount: unreadAnswers + reports.reduce((n, item) => n + Number(item.unread), 0)
          + actions.reduce((n, item) => n + Number(item.unread), 0) };
    }, 'BEGIN');
  }

  function userDetail(uid, id) { return { ticket: ticketData(ownTicket(uid, id)) }; }

  function create(uid, input) {
    require(operatorObjectId(uid), 401, 'ACCOUNT_CHANGED');
    fields(input, ['kind', 'title', 'body'], ['reportId', 'actionId', 'requestId']);
    const { kind } = input;
    const title = supportText(input.title, 80);
    const body = supportText(input.body, 2000);
    const reportId = input.reportId ?? null;
    const actionId = input.actionId ?? null;
    const requestId = input.requestId ?? null;
    require(kinds.includes(kind) && (requestId === null || operatorUuid(requestId))
      && (kind === 'REPORT_APPEAL' ? operatorUuid(reportId) : reportId === null)
      && (kind === 'ACTION_APPEAL' ? operatorUuid(actionId) : actionId === null), 400, 'INVALID_SUPPORT_INPUT');
    return transaction(() => {
      const existing = requestId && one('SELECT * FROM support_tickets WHERE requester=? AND request_key=?', uid, requestId);
      if (existing) {
        require(existing.kind === kind && existing.title === title && existing.body === body
          && existing.report_id === reportId && existing.action_id === actionId, 409, 'SUPPORT_REQUEST_CHANGED');
        return { ticket: ticketData(existing) };
      }
      const at = time();
      if (reportId) {
        const report = ownReport(uid, reportId);
        require(!report.appealId, 409, 'SUPPORT_APPEAL_EXISTS');
        require(['RESOLVED', 'DISMISSED'].includes(report.status), 409, 'SUPPORT_APPEAL_UNAVAILABLE');
      } else if (actionId) {
        const action = ownAction(uid, actionId, at);
        require(!action.appealId, 409, 'SUPPORT_APPEAL_EXISTS');
        require(action.active, 409, 'SUPPORT_APPEAL_UNAVAILABLE');
      }
      const id = randomUUID();
      run(`INSERT INTO support_tickets(id,requester,kind,title,body,created_at,report_id,action_id,request_key)
        VALUES(?,?,?,?,?,?,?,?,?)`, id, uid, kind, title, body, at, reportId, actionId, requestId);
      return { ticket: ticketData(ownTicket(uid, id)) };
    });
  }

  function markRead(uid, id) {
    return transaction(() => {
      const row = ownTicket(uid, id);
      if (row.status === 'OPEN' || row.user_read_at) return { ticket: ticketData(row) };
      run('UPDATE support_tickets SET user_read_at=? WHERE id=? AND requester=? AND user_read_at IS NULL', time(), id, uid);
      return { ticket: ticketData(ownTicket(uid, id)) };
    });
  }

  function markOutcomeRead(uid, input) {
    fields(input, ['kind', 'id'], ['revision']);
    const { kind, id } = input;
    require(['REPORT', 'ACTION'].includes(kind) && operatorUuid(id)
      && (!Object.hasOwn(input, 'revision') || typeof input.revision === 'string' && input.revision.length > 0
        && input.revision.length <= 80 && !invalidText.test(input.revision)), 400, 'INVALID_SUPPORT_INPUT');
    return transaction(() => {
      const report = kind === 'REPORT';
      const row = one(report ? userReportRows + ' AND r.id=:id' : userActionRows + ' AND a.id=:id', { uid, id });
      require(row, 404, 'SUPPORT_OUTCOME_NOT_FOUND');
      const { revision } = report ? reportOutcome(row) : actionOutcome(row, time());
      if (revision && (input.revision === undefined || input.revision === revision)) run(`INSERT INTO support_outcome_reads(uid,kind,subject_id,read_revision) VALUES(?,?,?,?)
        ON CONFLICT(uid,kind,subject_id) DO UPDATE SET read_revision=excluded.read_revision`, uid, kind, id, revision);
      return { ok: true };
    });
  }

  function allowedKinds(operator) {
    const role = moderation.assertRole(operator);
    if (role === 'OWNER') return kinds;
    return role === 'SUPPORT' ? ['INQUIRY'] : ['REPORT_APPEAL', 'ACTION_APPEAL'];
  }

  function counts(visible) {
    const result = { OPEN: 0, ANSWERED: 0 };
    for (const row of all(`SELECT status,count(*) AS n FROM support_tickets
      WHERE kind IN (SELECT value FROM json_each(?)) GROUP BY status`, JSON.stringify(visible))) result[row.status] = Number(row.n);
    return result;
  }

  function openCount(operator) {
    return counts(allowedKinds(operator)).OPEN;
  }

  function outcomeRecipients(action) {
    const row = one(`SELECT r.reporter,CASE a.kind
      WHEN 'RESTRICT_ACCOUNT' THEN a.target_id
      WHEN 'HIDE_GROUP' THEN g.owner
      WHEN 'HIDE_CONTENT' THEN CASE a.target_type
        WHEN 'COMMENT' THEN (SELECT c.uid FROM comments c JOIN entries e ON e.id=c.post WHERE c.id=a.target_id AND e.gid=a.group_id)
        WHEN 'MEDIA' THEN (SELECT m.uid FROM media m WHERE m.id=a.target_id AND m.gid=a.group_id)
        ELSE (SELECT e.author FROM entries e WHERE e.id=a.target_id AND e.gid=a.group_id
          AND e.kind=CASE a.target_type WHEN 'POST' THEN 'posts' WHEN 'MESSAGE' THEN 'messages' END)
      END END AS subject
      FROM operator_actions a LEFT JOIN clubs g ON g.id=a.group_id LEFT JOIN reports r ON r.id=a.report_id AND r.gid=a.group_id
      WHERE a.id=?`, action.id);
    return row ? [...new Set([row.subject, row.reporter].filter(operatorObjectId))] : [];
  }

  function list(params, operator) {
    queryParams(params, ['status', 'kind', 'cursor']);
    const status = params.get('status') ?? 'OPEN';
    const kind = params.get('kind') ?? 'ALL';
    require([...statuses, 'ALL'].includes(status) && [...kinds, 'ALL'].includes(kind), 400, 'INVALID_SUPPORT_FILTER');
    return transaction(() => {
      const eligible = allowedKinds(operator);
      require(kind === 'ALL' || eligible.includes(kind), 403, 'OPERATOR_FORBIDDEN');
      const selected = kind === 'ALL' ? eligible : [kind];
      const scope = `operator:${operator.id}:${eligible.join(',')}:${status}:${kind}`;
      const cursor = cursorFrom(params, scope);
      const rows = all(`SELECT t.id,t.kind,t.status,t.title,t.created_at,t.requester,u.display_name AS requester_name
        FROM support_tickets t JOIN users u ON u.id=t.requester
        WHERE t.kind IN (SELECT value FROM json_each(?)) AND (?='ALL' OR t.status=?)
        AND (? IS NULL OR t.created_at<? OR (t.created_at=? AND t.id<?)) ORDER BY t.created_at DESC,t.id DESC LIMIT ?`,
      JSON.stringify(selected), status, status, cursor.at, cursor.at, cursor.at, cursor.id, pageSize + 1);
      return { items: rows.slice(0, pageSize).map(row => ({ id:row.id,kind:row.kind,status:row.status,title:row.title,
        createdAt:row.created_at,requester:{ id:row.requester,displayName:operatorPreview(row.requester_name,80) } })),
        nextCursor: nextCursor(rows, scope), counts: counts(selected) };
    }, 'BEGIN');
  }

  function operatorTicket(id, operator) {
    require(operatorUuid(id), 400, 'INVALID_SUPPORT_ID');
    const eligible = allowedKinds(operator);
    const row = one(`SELECT t.*,u.display_name AS requester_name FROM support_tickets t JOIN users u ON u.id=t.requester
      WHERE t.id=? AND t.kind IN (SELECT value FROM json_each(?))`, id, JSON.stringify(eligible));
    require(row, 404, 'SUPPORT_TICKET_NOT_FOUND');
    return row;
  }

  function detail(id, operator) {
    return transaction(() => {
      const row = operatorTicket(id, operator);
      moderation.record(operator, 'VIEW_SUPPORT', 'SUPPORT', id, row.report_id);
      return { ticket: ticketData(row, true) };
    });
  }

  function respond(id, input, operator) {
    fields(input, ['reply']);
    const reply = supportText(input.reply, 2000);
    return transaction(() => {
      const row = operatorTicket(id, operator);
      require(row.requester !== operator.id, 403, 'OPERATOR_SELF_REVIEW');
      require(row.status === 'OPEN', 409, 'SUPPORT_ALREADY_ANSWERED');
      const at = time();
      const changed = run("UPDATE support_tickets SET status='ANSWERED',reply=?,answered_at=? WHERE id=? AND status='OPEN'", reply, at, id);
      require(changed.changes === 1, 409, 'SUPPORT_ALREADY_ANSWERED');
      moderation.record(operator, 'REPLY_SUPPORT', 'SUPPORT', id, row.report_id, '', at);
      return { ticket: ticketData(operatorTicket(id, operator), true) };
    });
  }

  return { userOverview, userDetail, create, markRead, markOutcomeRead, openCount, outcomeRecipients, list, detail, respond };
}
