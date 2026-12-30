import { createOperatorModeration, operatorObjectId as immutableId, operatorPreview as previewText,
  operatorUuid as reportId, requireOperator as require } from './operator-moderation.mjs';
import { publicChatPreview, readPublicChatContext } from './operator-chat-reports.mjs';

// Private target previews are scoped to a report. The moderation record is
// separate from the source and from the decision stored on the report.
const statuses = new Set(['OPEN', 'RESOLVED', 'DISMISSED']);
const decisions = new Set(['RESOLVED', 'DISMISSED']);
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };
const pageSize = 25;
const automaticSource = 'AUTOMATIC_CHAT';

function readCursor(value, status, source) {
  if (value === null || value === '') return null;
  require(typeof value === 'string' && value.length <= 512 && /^[A-Za-z0-9_-]+$/.test(value), 400, 'INVALID_REPORT_CURSOR');
  let cursor;
  try {
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.toString('base64url') !== value) throw new Error();
    cursor = JSON.parse(decoded.toString('utf8'));
  } catch { fail(400, 'INVALID_REPORT_CURSOR'); }
  const keys = source ? 'createdAt,id,source,status,v' : 'createdAt,id,status,v';
  require(cursor && !Array.isArray(cursor) && Object.keys(cursor).sort().join(',') === keys
    && cursor.v === 1 && cursor.status === status && cursor.source === (source || undefined) && reportId(cursor.id)
    && typeof cursor.createdAt === 'string' && cursor.createdAt.length <= 40
    && Number.isFinite(Date.parse(cursor.createdAt)), 400, 'INVALID_REPORT_CURSOR');
  return cursor;
}

function pageCursor(item, status, source) {
  return Buffer.from(JSON.stringify({ v: 1, status, createdAt: item.createdAt, id: item.id, source: source || undefined })).toString('base64url');
}

const selection = `SELECT r.id, r.gid, r.kind, r.target, r.reason, r.created, r.status,
  CASE WHEN json_valid(g.profile) THEN json_extract(g.profile,'$.name') ELSE '' END AS group_name,
  v.reviewed_at, c.risk_level, c.categories,
  CASE WHEN c.report_id IS NOT NULL THEN (SELECT count(*) FROM operator_public_chat_entries related
    JOIN reports pending ON pending.id=related.report_id WHERE related.gid=r.gid AND pending.status='OPEN') END AS related_count
  FROM reports r JOIN clubs g ON g.id=r.gid
  LEFT JOIN operator_report_reviews v ON v.report_id=r.id
  LEFT JOIN operator_public_chat_entries c ON c.report_id=r.id`;
const reportItem = row => ({
  id: row.id, groupId: row.gid, groupName: previewText(row.group_name, 180), kind: row.kind,
  targetId: row.target, reason: previewText(row.reason, 120), createdAt: row.created,
  status: row.status, reviewedAt: row.reviewed_at ?? null,
  ...(row.risk_level ? { source: automaticSource, roomName: previewText(row.group_name, 180), riskLevel: row.risk_level,
    detectionCategories: JSON.parse(row.categories), relatedCount: Number(row.related_count) } : {}),
});

const pendingAutoReports = `FROM operator_public_chat_entries c JOIN reports r ON r.id=c.report_id WHERE r.status='OPEN'`;

function openChatAlertCount(db) {
  return db.prepare(`SELECT count(*) AS count, count(DISTINCT c.gid) AS roomCount ${pendingAutoReports}`).get();
}

export function createOperatorReports(db, { operatorIds, now = Date.now,
  moderation = createOperatorModeration(db, { operatorIds, now }) } = {}) {
  const configuredIds = (typeof operatorIds === 'string' ? operatorIds.split(',') : Array.isArray(operatorIds) ? operatorIds : [])
    .filter(id => typeof id === 'string').map(id => id.trim()).filter(immutableId).slice(0, 100);
  db.exec(`CREATE TABLE IF NOT EXISTS operator_report_reviews(
    report_id TEXT PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
    operator_id TEXT NOT NULL, previous_status TEXT NOT NULL CHECK(previous_status='OPEN'),
    decision TEXT NOT NULL CHECK(decision IN ('RESOLVED','DISMISSED')),
    note TEXT NOT NULL, reviewed_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS operator_report_review_time ON operator_report_reviews(reviewed_at,report_id);
  CREATE TABLE IF NOT EXISTS operator_report_assignments(
    report_id TEXT PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
    assignee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assigned_at TEXT NOT NULL
  ) STRICT;`);

  function authorize(req, expectedOrigin, readActor) {
    require(req.headers.authorization === undefined && req.headers['x-moimin-client'] === undefined,
      403, 'OPERATOR_BROWSER_REQUIRED');
    require(!req.headers.origin || req.headers.origin === expectedOrigin, 403, 'OPERATOR_ORIGIN_REQUIRED');
    const site = req.headers['sec-fetch-site'];
    require(site === undefined || site === 'same-origin' || site === 'none', 403, 'OPERATOR_ORIGIN_REQUIRED');
    if (req.method === 'POST') require(req.headers.origin === expectedOrigin
      && req.headers['x-requested-with'] === 'Spotlog', 403, 'OPERATOR_ORIGIN_REQUIRED');
    const cookies = typeof req.headers.cookie === 'string' ? req.headers.cookie.split(';') : [];
    const sessions = cookies.map(value => value.trim()).filter(value => value.startsWith('moimin_sid='));
    require(sessions.length === 1 && /^moimin_sid=[a-zA-Z0-9_-]{43}$/.test(sessions[0]), 401, 'OPERATOR_LOGIN_REQUIRED');
    const actor = readActor(req);
    require(actor && immutableId(actor.id), 401, 'OPERATOR_LOGIN_REQUIRED');
    const role = moderation.assertRole(actor);
    if (req.headers['x-moimin-actor'] !== undefined) require(req.headers['x-moimin-actor'] === actor.id, 401, 'ACCOUNT_CHANGED');
    return { id: actor.id, role, displayName: previewText(actor.displayName, 80) };
  }

  function list(params, operator) {
    moderation.assertRole(operator, 'OWNER', 'MODERATOR');
    const keys = ['status', 'cursor', 'source'];
    require([...params.keys()].every(key => keys.includes(key))
      && keys.every(key => params.getAll(key).length <= 1), 400, 'INVALID_REPORT_FILTER');
    const status = params.get('status') ?? 'OPEN';
    const source = params.get('source') ?? '';
    require(statuses.has(status) && (!source || source === automaticSource), 400, 'INVALID_REPORT_FILTER');
    const cursor = readCursor(params.get('cursor'), status, source);
    const filterAuto = source ? ' AND c.report_id IS NOT NULL' : '';
    db.exec('BEGIN');
    try {
      const counts = { OPEN: 0, RESOLVED: 0, DISMISSED: 0 };
      const scope = source ? 'JOIN operator_public_chat_entries c ON c.report_id=r.id' : '';
      for (const row of db.prepare(`SELECT r.status, count(*) AS total FROM reports r ${scope}
        WHERE r.status IN ('OPEN','RESOLVED','DISMISSED') GROUP BY r.status`).all()) {
        counts[row.status] = Number(row.total);
      }
      const rows = cursor
        ? db.prepare(selection + ` WHERE r.status=?${filterAuto} AND (r.created>? OR (r.created=? AND r.id>?)) ORDER BY r.created,r.id LIMIT ?`)
          .all(status, cursor.createdAt, cursor.createdAt, cursor.id, pageSize + 1)
        : db.prepare(selection + ` WHERE r.status=?${filterAuto} ORDER BY r.created,r.id LIMIT ?`).all(status, pageSize + 1);
      const items = rows.slice(0, pageSize).map(reportItem);
      const nextCursor = rows.length > pageSize ? pageCursor(items[items.length - 1], status, source) : null;
      const summary = { autoChatAlerts: Number(openChatAlertCount(db).count) };
      db.exec('COMMIT');
      return { counts, items, nextCursor, summary, operator: moderation.session(operator).operator };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function alerts(operator) {
    moderation.assertRole(operator, 'OWNER', 'MODERATOR');
    db.exec('BEGIN');
    try {
      const { count, roomCount } = openChatAlertCount(db);
      const latest = count ? db.prepare(`SELECT r.id,r.reason,c.risk_level,json_extract(g.profile,'$.name') AS group_name
        FROM operator_public_chat_entries c JOIN reports r ON r.id=c.report_id JOIN clubs g ON g.id=r.gid
        WHERE r.status='OPEN' ORDER BY (c.risk_level='URGENT') DESC,r.created DESC,r.id DESC LIMIT 1`).get() : null;
      db.exec('COMMIT');
      return { count: Number(count), roomCount: Number(roomCount), latest: latest ? {
        id: latest.id, groupName: previewText(latest.group_name, 180), reason: previewText(latest.reason, 120), riskLevel: latest.risk_level,
      } : null };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function targetPreview(row) {
    const unavailable = { available: false, title: '확인할 수 없는 신고 대상', body: '' };
    if (row.kind === 'MEDIA') {
      return db.prepare('SELECT 1 AS present FROM media WHERE id=? AND gid=?').get(row.target, row.gid)
        ? { available: true, title: '신고된 첨부 자료', body: '' } : unavailable;
    }
    if (row.kind === 'COMMENT') {
      const comment = db.prepare(`SELECT substr(c.body,1,4000) AS body, c.uid IS NOT NULL AS active,
        substr(e.payload,1,64001) AS parent_payload FROM comments c JOIN entries e ON e.id=c.post
        WHERE c.id=? AND e.gid=?`).get(row.target, row.gid);
      if (!comment?.active) return unavailable;
      try { if (JSON.parse(comment.parent_payload).deleted) return unavailable; }
      catch { return unavailable; }
      return { available: true, title: '신고된 댓글', body: previewText(comment.body, 4000) };
    }
    if (row.kind !== 'MESSAGE' && row.kind !== 'POST') return unavailable;
    const entry = db.prepare(`SELECT author IS NOT NULL AS active, substr(payload,1,64001) AS payload
      FROM entries WHERE id=? AND gid=? AND kind=?`).get(row.target, row.gid, row.kind === 'MESSAGE' ? 'messages' : 'posts');
    if (!entry?.active) return unavailable;
    let item;
    try { item = JSON.parse(entry.payload); }
    catch { return unavailable; }
    if (!item || typeof item !== 'object' || item.deleted) return unavailable;
    return { available: true, title: row.kind === 'POST' ? previewText(item.title, 180) || '신고된 게시글' : '신고된 대화',
      body: row.risk_level ? publicChatPreview(item.body, 4000) : previewText(item.body, 4000) };
  }

  function reportAssignee(uid) {
    if (!uid || !['OWNER', 'MODERATOR'].includes(moderation.roleFor(uid))) return null;
    const row = db.prepare('SELECT id, display_name FROM users WHERE id=?').get(uid);
    return row ? { id: row.id, displayName: previewText(row.display_name, 80) } : null;
  }

  function eligibleAssignees(operator) {
    const bootstrap = JSON.stringify([...new Set([...configuredIds, operator.id])]);
    const rows = db.prepare(`SELECT u.id,u.display_name,r.role FROM users u LEFT JOIN operator_roles r ON r.user_id=u.id
      WHERE r.role='MODERATOR' OR u.id IN (SELECT value FROM json_each(?)) ORDER BY u.display_name,u.id LIMIT 100`).all(bootstrap);
    return rows.filter(row => row.role === 'MODERATOR' || moderation.roleFor(row.id) === 'OWNER')
      .map(row => ({ id: row.id, displayName: previewText(row.display_name, 80) }));
  }

  function detail(id, operator) {
    require(reportId(id), 400, 'INVALID_REPORT_ID');
    db.exec('BEGIN IMMEDIATE');
    try {
      moderation.assertRole(operator, 'OWNER', 'MODERATOR');
      const row = db.prepare(selection + ' WHERE r.id=?').get(id);
      require(row, 404, 'REPORT_NOT_FOUND');
      const review = db.prepare('SELECT note, reviewed_at FROM operator_report_reviews WHERE report_id=?').get(id);
      const account = moderation.reportAccount(row);
      const assignment = db.prepare('SELECT assignee_id FROM operator_report_assignments WHERE report_id=?').get(id);
      const chatContext = row.risk_level ? readPublicChatContext(db, row) : null;
      const result = { report: { ...reportItem(row), ...(chatContext ? { chatContext } : {}) },
        target: { ...targetPreview(row), account }, actions: moderation.actionsForReport(row, account),
        assignee: reportAssignee(assignment?.assignee_id), assignees: row.status === 'OPEN' ? eligibleAssignees(operator) : [],
        review: review ? { note: previewText(review.note, 1000), reviewedAt: review.reviewed_at } : null };
      moderation.record(operator, 'VIEW_REPORT', 'REPORT', row.id, row.id);
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function assign(id, input, operator) {
    require(reportId(id), 400, 'INVALID_REPORT_ID');
    require(input && !Array.isArray(input) && Object.keys(input).join(',') === 'assigneeId'
      && (input.assigneeId === null || immutableId(input.assigneeId)), 400, 'INVALID_REPORT_ASSIGNEE');
    db.exec('BEGIN IMMEDIATE');
    try {
      moderation.assertRole(operator, 'OWNER', 'MODERATOR');
      const row = db.prepare('SELECT status FROM reports WHERE id=?').get(id);
      require(row, 404, 'REPORT_NOT_FOUND');
      require(row.status === 'OPEN', 409, 'REPORT_ALREADY_REVIEWED');
      const assignee = reportAssignee(input.assigneeId);
      require(input.assigneeId === null || assignee, 400, 'INVALID_REPORT_ASSIGNEE');
      const previous = db.prepare('SELECT assignee_id FROM operator_report_assignments WHERE report_id=?').get(id)?.assignee_id ?? null;
      require(previous !== input.assigneeId, 409, 'REPORT_ASSIGNEE_UNCHANGED');
      const changedAt = new Date(now()).toISOString();
      if (assignee) db.prepare(`INSERT INTO operator_report_assignments(report_id,assignee_id,assigned_at) VALUES(?,?,?)
        ON CONFLICT(report_id) DO UPDATE SET assignee_id=excluded.assignee_id,assigned_at=excluded.assigned_at`).run(id, assignee.id, changedAt);
      else db.prepare('DELETE FROM operator_report_assignments WHERE report_id=?').run(id);
      moderation.record(operator, assignee ? 'REPORT_ASSIGNED' : 'REPORT_UNASSIGNED', 'REPORT', id, id,
        `${previous || 'NONE'} → ${assignee?.id || 'NONE'}`, changedAt);
      db.exec('COMMIT');
      return { id, assignee };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function decide(id, input, operator) {
    require(reportId(id), 400, 'INVALID_REPORT_ID');
    require(input && !Array.isArray(input) && Object.keys(input).sort().join(',') === 'decision,note'
      && decisions.has(input.decision) && typeof input.note === 'string' && input.note.length <= 1000
      && input.note.trim() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input.note),
    400, 'INVALID_REPORT_REVIEW');
    db.exec('BEGIN IMMEDIATE');
    try {
      moderation.assertRole(operator, 'OWNER', 'MODERATOR');
      const row = db.prepare('SELECT status FROM reports WHERE id=?').get(id);
      require(row, 404, 'REPORT_NOT_FOUND');
      require(row.status === 'OPEN', 409, 'REPORT_ALREADY_REVIEWED');
      const reviewedAt = new Date(now()).toISOString();
      const note = previewText(input.note.trim(), 1000);
      const changed = db.prepare("UPDATE reports SET status=? WHERE id=? AND status='OPEN'").run(input.decision, id);
      require(changed.changes === 1, 409, 'REPORT_ALREADY_REVIEWED');
      db.prepare(`INSERT INTO operator_report_reviews(report_id,operator_id,previous_status,decision,note,reviewed_at)
        VALUES(?,?,'OPEN',?,?,?)`).run(id, operator.id, input.decision, note, reviewedAt);
      moderation.record(operator, input.decision, 'REPORT', id, id, note, reviewedAt);
      db.exec('COMMIT');
      return { id, status: input.decision, reviewedAt };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  return { authorize, list, alerts, detail, decide, assign };
}
