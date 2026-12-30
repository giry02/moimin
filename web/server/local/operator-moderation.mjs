import { randomUUID } from 'node:crypto';

export const operatorObjectId = value => typeof value === 'string'
  && /^[A-Za-z0-9_-]{1,128}$/.test(value)
  && !['__proto__', 'constructor', 'prototype'].includes(value);
export const operatorUuid = value => typeof value === 'string'
  && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
export const requireOperator = (condition, status, code) => {
  if (!condition) throw Object.assign(new Error(code), { status, code });
};
export function operatorPreview(value, max) {
  return typeof value === 'string' ? value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[이메일 생략]')
    .replace(/\bBearer\s+\S+/giu, '[인증 정보 생략]')
    .replace(/(?:https?:\/\/|\/api\/media\/)[^\s<>"']+/giu, '[링크 생략]')
    .slice(0, max).replace(/[\ud800-\udbff]$/u, '') : '';
}

const pageSize = 25;
const reportKinds = new Set(['POST', 'COMMENT', 'MESSAGE', 'MEDIA']);
const actionKinds = new Set(['HIDE_CONTENT', 'HIDE_GROUP', 'RESTRICT_ACCOUNT']);
const delegatedRoles = new Set(['MODERATOR', 'SUPPORT']);
const auditFilters = new Set(['', 'REPORT', 'ACCOUNT', 'GROUP', 'CONTENT', 'OPERATOR', 'SUPPORT', 'CATALOG', 'COMMERCE', 'SETTLEMENT']);
const initialized = new WeakSet();
const supportedHours = 720;
const memberColumns = `u.id, u.display_name, u.email, u.created_at, o.provider, o.contact_email,
  (SELECT count(*) FROM people p WHERE p.uid=u.id AND p.status='APPROVED') AS group_count`;
const groupColumns = `g.id, g.owner, g.published, g.created, u.display_name AS owner_name,
  json_extract(g.profile,'$.name') AS name, json_extract(g.profile,'$.kind') AS kind,
  json_extract(g.profile,'$.region') AS region,
  (SELECT count(*) FROM people p WHERE p.gid=g.id AND p.status='APPROVED') AS member_count`;
const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

function bootstrapIds(value) {
  const entries = typeof value === 'string' ? value.split(',').map(id => id.trim()).filter(Boolean)
    : Array.isArray(value) ? value.map(id => typeof id === 'string' ? id.trim() : id) : [];
  if (entries.length > 100 || entries.some(id => !operatorObjectId(id))) return new Set();
  return new Set(entries);
}

export function createOperatorSchema(db) {
  if (initialized.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS operator_roles(
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('MODERATOR','SUPPORT')),
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS operator_actions(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('HIDE_CONTENT','HIDE_GROUP','RESTRICT_ACCOUNT')),
    target_type TEXT NOT NULL, target_id TEXT NOT NULL, group_id TEXT, report_id TEXT,
    note TEXT NOT NULL, operator_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT,
    restored_at TEXT, restored_by TEXT, restore_note TEXT,
    CHECK((kind='HIDE_CONTENT' AND target_type IN ('POST','COMMENT','MESSAGE','MEDIA') AND group_id IS NOT NULL AND report_id IS NOT NULL)
      OR (kind='HIDE_GROUP' AND target_type='GROUP' AND group_id IS NOT NULL AND group_id=target_id)
      OR (kind='RESTRICT_ACCOUNT' AND target_type='ACCOUNT' AND expires_at IS NOT NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS operator_actions_target ON operator_actions(kind,target_id,target_type,group_id,restored_at,expires_at);
  CREATE INDEX IF NOT EXISTS operator_actions_report ON operator_actions(report_id,created_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS operator_audit(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
    operator_id TEXT NOT NULL, event TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
    report_id TEXT, note TEXT NOT NULL, created_at TEXT NOT NULL
  ) STRICT;`);
  initialized.add(db);
}

function searchFilters(params, resource, searchable) {
  const isAudit = resource === 'audit';
  const fields = searchable ? ['q', 'cursor'] : isAudit ? ['entityType', 'cursor'] : ['cursor'];
  requireOperator([...params.keys()].every(key => fields.includes(key))
    && fields.every(key => params.getAll(key).length <= 1), 400, 'INVALID_OPERATOR_FILTER');
  const query = isAudit ? params.get('entityType') || '' : (params.get('q') || '').trim();
  requireOperator(query.length <= 100 && !invalidText.test(query) && (!isAudit || auditFilters.has(query)), 400, 'INVALID_OPERATOR_FILTER');
  const pattern = `%${query.replace(/[!_%]/gu, char => '!' + char)}%`;
  const cursor = params.get('cursor');
  if (!cursor) return { query, pattern, after: '' };
  requireOperator(cursor.length <= 1100 && /^[A-Za-z0-9_-]+$/u.test(cursor), 400, 'INVALID_OPERATOR_CURSOR');
  let value;
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); }
  catch { requireOperator(false, 400, 'INVALID_OPERATOR_CURSOR'); }
  requireOperator(Array.isArray(value) && value.length === 3 && value[0] === resource && value[1] === query
    && (isAudit ? Number.isSafeInteger(value[2]) && value[2] > 0 : operatorObjectId(value[2])),
  400, 'INVALID_OPERATOR_CURSOR');
  return { query, pattern, after: value[2] };
}

function page(rows, resource, query, convert, cursorKey) {
  const visible = rows.slice(0, pageSize);
  const nextCursor = rows.length > pageSize
    ? Buffer.from(JSON.stringify([resource, query, visible.at(-1)[cursorKey]])).toString('base64url') : null;
  return { items: visible.map(convert), nextCursor };
}

function validateNote(input, requiredFields, optionalFields = []) {
  requireOperator(input && !Array.isArray(input) && typeof input === 'object'
    && requiredFields.every(field => Object.hasOwn(input, field))
    && Object.keys(input).every(field => requiredFields.includes(field) || optionalFields.includes(field))
    && typeof input.note === 'string' && input.note.length <= 1000 && input.note.trim()
    && !invalidText.test(input.note), 400, 'INVALID_OPERATOR_NOTE');
  return operatorPreview(input.note.trim(), 1000);
}

function actionItem(row, now) {
  if (!row) return null;
  return { id: row.id, kind: row.kind, targetType: row.target_type, targetId: row.target_id,
    groupId: row.group_id ?? null, reportId: row.report_id ?? null,
    note: row.note, createdAt: row.created_at, expiresAt: row.expires_at ?? null,
    restoredAt: row.restored_at ?? null, restoreNote: row.restore_note ?? null,
    active: !row.restored_at && (!row.expires_at || row.expires_at > now) };
}

function targetRow(db, report) {
  let sql;
  switch (report.kind) {
    case 'POST':
    case 'MESSAGE':
      sql = `SELECT author AS user_id FROM entries WHERE id=? AND gid=? AND kind=? AND author IS NOT NULL
        AND coalesce(json_extract(payload,'$.deleted'),0)=0`;
      return db.prepare(sql).get(report.target, report.gid, report.kind === 'POST' ? 'posts' : 'messages');
    case 'COMMENT':
      sql = `SELECT c.uid AS user_id FROM comments c JOIN entries e ON e.id=c.post WHERE c.id=? AND e.gid=?
        AND c.uid IS NOT NULL AND coalesce(json_extract(e.payload,'$.deleted'),0)=0`;
      break;
    case 'MEDIA':
      sql = 'SELECT uid AS user_id FROM media WHERE id=? AND gid=?';
      break;
    default: return undefined;
  }
  return db.prepare(sql).get(report.target, report.gid);
}

export function createOperatorModeration(db, { operatorIds, now = Date.now, onAction } = {}) {
  createOperatorSchema(db);
  const bootstrap = bootstrapIds(operatorIds);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const time = () => new Date(now()).toISOString();

  function roleFor(uid) {
    // Removing or invalidating the bootstrap configuration closes the entire
    // operator surface, including delegations preserved in the database.
    if (!bootstrap.size || !operatorObjectId(uid)) return null;
    if (bootstrap.has(uid)) return 'OWNER';
    return one('SELECT role FROM operator_roles WHERE user_id=?', uid)?.role ?? null;
  }

  function assertRole(actor, ...roles) {
    const role = actor && roleFor(actor.id);
    requireOperator(role && (!roles.length || roles.includes(role)), 403, 'OPERATOR_FORBIDDEN');
    return role;
  }

  function session(actor) {
    return { operator: { id: actor.id, displayName: actor.displayName, role: assertRole(actor) } };
  }

  function transact(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function record(operator, event, entityType, entityId, reportId = null, note = '', createdAt = time()) {
    run(`INSERT INTO operator_audit(id,operator_id,event,entity_type,entity_id,report_id,note,created_at)
      VALUES(?,?,?,?,?,?,?,?)`, randomUUID(), operator.id, event, entityType, entityId, reportId, note, createdAt);
  }

  function activeAction(kind, id, asOf) {
    return one(`SELECT * FROM operator_actions WHERE kind=? AND target_id=? AND restored_at IS NULL
      AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC,id DESC LIMIT 1`, kind, id, asOf);
  }

  function memberItem(row, viewer, asOf, active) {
    const emailAccount = !row.email.endsWith('@identity.moimin.invalid');
    const address = emailAccount ? row.email : row.contact_email;
    const email = address && viewer !== 'OWNER' ? address.slice(0, 1) + '•••@•••' : address;
    return { id: row.id, displayName: operatorPreview(row.display_name, 80), email: email || null,
      createdAt: new Date(Number(row.created_at)).toISOString(),
      providers: [emailAccount ? 'EMAIL' : null, row.provider].filter(Boolean), groupCount: Number(row.group_count),
      restricted: !!(active ?? row.is_restricted ?? activeAction('RESTRICT_ACCOUNT', row.id, asOf)) };
  }

  function groupItem(row, asOf, active) {
    return { id: row.id, name: operatorPreview(row.name, 180), region: operatorPreview(row.region, 180),
      kind: operatorPreview(row.kind, 40), public: !!row.published, memberCount: Number(row.member_count),
      owner: { id: row.owner, displayName: operatorPreview(row.owner_name, 80) }, createdAt: row.created,
      hidden: !!(active ?? row.is_hidden ?? activeAction('HIDE_GROUP', row.id, asOf)) };
  }

  function members(params, operator) {
    const viewer = assertRole(operator);
    const { query, pattern, after } = searchFilters(params, 'members', true);
    const asOf = time();
    const rows = all(`SELECT ${memberColumns}, EXISTS(SELECT 1 FROM operator_actions a WHERE a.kind='RESTRICT_ACCOUNT'
      AND a.target_id=u.id AND a.restored_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>?)) AS is_restricted
      FROM users u LEFT JOIN oauth_identities o ON o.user_id=u.id WHERE u.id>? AND
      (?='' OR u.id=? OR u.display_name LIKE ? ESCAPE '!' OR (u.email NOT LIKE '%@identity.moimin.invalid' AND u.email=? COLLATE NOCASE)
      OR o.contact_email=? COLLATE NOCASE) ORDER BY u.id LIMIT ?`, asOf, after, query, query, pattern, query, query, pageSize + 1);
    return page(rows, 'members', query, row => memberItem(row, viewer, asOf), 'id');
  }

  function member(id, operator) {
    const viewer = assertRole(operator);
    requireOperator(operatorObjectId(id), 400, 'INVALID_OPERATOR_TARGET');
    const row = one(`SELECT ${memberColumns} FROM users u LEFT JOIN oauth_identities o ON o.user_id=u.id WHERE u.id=?`, id);
    requireOperator(row, 404, 'OPERATOR_TARGET_NOT_FOUND');
    const asOf = time();
    const action = actionItem(activeAction('RESTRICT_ACCOUNT', id, asOf), asOf);
    record(operator, 'VIEW_MEMBER', 'ACCOUNT', id);
    return { member: { ...memberItem(row, viewer, asOf, Boolean(action)), operatorRole: roleFor(id) },
      action: viewer === 'SUPPORT' ? null : action };
  }

  function groups(params, operator) {
    assertRole(operator);
    const { query, pattern, after } = searchFilters(params, 'groups', true);
    const asOf = time();
    const rows = all(`SELECT ${groupColumns}, EXISTS(SELECT 1 FROM operator_actions a WHERE a.kind='HIDE_GROUP'
      AND a.target_id=g.id AND a.restored_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>?)) AS is_hidden
      FROM clubs g JOIN users u ON u.id=g.owner WHERE g.id>? AND (?='' OR g.id=?
      OR json_extract(g.profile,'$.name') LIKE ? ESCAPE '!' OR json_extract(g.profile,'$.region') LIKE ? ESCAPE '!'
      OR json_extract(g.profile,'$.discovery.district') LIKE ? ESCAPE '!') ORDER BY g.id LIMIT ?`,
    asOf, after, query, query, pattern, pattern, pattern, pageSize + 1);
    return page(rows, 'groups', query, row => groupItem(row, asOf), 'id');
  }

  function group(id, operator) {
    const viewer = assertRole(operator);
    requireOperator(operatorObjectId(id), 400, 'INVALID_OPERATOR_TARGET');
    const row = one(`SELECT ${groupColumns} FROM clubs g JOIN users u ON u.id=g.owner WHERE g.id=?`, id);
    requireOperator(row, 404, 'OPERATOR_TARGET_NOT_FOUND');
    const asOf = time();
    const action = actionItem(activeAction('HIDE_GROUP', id, asOf), asOf);
    record(operator, 'VIEW_GROUP', 'GROUP', id);
    return { group: groupItem(row, asOf, Boolean(action)), action: viewer === 'SUPPORT' ? null : action };
  }

  function roles(params, operator) {
    assertRole(operator, 'OWNER');
    const { after } = searchFilters(params, 'operators', false);
    const ids = [...bootstrap];
    const rows = all(`SELECT u.id,u.display_name,r.role FROM users u LEFT JOIN operator_roles r ON u.id=r.user_id
      WHERE u.id>? AND (r.user_id IS NOT NULL OR u.id IN (SELECT value FROM json_each(?))) ORDER BY u.id LIMIT ?`,
    after, JSON.stringify(ids), pageSize + 1);
    return page(rows, 'operators', '', row => ({ id: row.id, displayName: operatorPreview(row.display_name, 80),
      role: bootstrap.has(row.id) ? 'OWNER' : row.role, managed: !bootstrap.has(row.id) }), 'id');
  }

  function role(id, input, operator) {
    const note = validateNote(input, ['role', 'note']);
    requireOperator(operatorObjectId(id) && (input.role === null || delegatedRoles.has(input.role)), 400, 'INVALID_OPERATOR_ROLE');
    return transact(() => {
      assertRole(operator, 'OWNER');
      requireOperator(!bootstrap.has(id), 409, 'OPERATOR_OWNER_PROTECTED');
      requireOperator(one('SELECT id FROM users WHERE id=?', id), 404, 'OPERATOR_TARGET_NOT_FOUND');
      const current = roleFor(id);
      requireOperator(current !== input.role, 409, 'OPERATOR_ROLE_UNCHANGED');
      const asOf = time();
      if (input.role) {
        requireOperator(!activeAction('RESTRICT_ACCOUNT', id, asOf), 409, 'OPERATOR_ACCOUNT_RESTRICTED');
        run(`INSERT INTO operator_roles(user_id,role,updated_at) VALUES(?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,updated_at=excluded.updated_at`, id, input.role, asOf);
      } else run('DELETE FROM operator_roles WHERE user_id=?', id);
      record(operator, input.role ? 'SET_ROLE' : 'REMOVE_ROLE', 'ACCOUNT', id, null,
        `${current || 'NONE'} → ${input.role || 'NONE'} · ${note}`, asOf);
      return { id, role: input.role };
    });
  }

  function audit(params, operator) {
    assertRole(operator, 'OWNER');
    const { after, query } = searchFilters(params, 'audit', false);
    const rows = all(`SELECT a.*,u.display_name AS operator_name FROM operator_audit a LEFT JOIN users u ON u.id=a.operator_id
      WHERE (? IS NULL OR a.seq<?) AND CASE ?
        WHEN '' THEN 1
        WHEN 'CONTENT' THEN a.entity_type IN ('POST','COMMENT','MESSAGE','MEDIA')
        WHEN 'OPERATOR' THEN a.entity_type='OPERATOR' OR a.event IN ('SET_ROLE','REMOVE_ROLE')
        ELSE a.entity_type=? END
      ORDER BY a.seq DESC LIMIT ?`, after || null, after || null, query, query, pageSize + 1);
    return page(rows, 'audit', query, row => ({ id: row.id, operatorId: row.operator_id,
      operatorName: operatorPreview(row.operator_name, 80), event: row.event, entityType: row.entity_type,
      entityId: row.entity_id, reportId: row.report_id, note: row.note, createdAt: row.created_at }), 'seq');
  }

  function reportAccount(report) {
    const target = targetRow(db, report);
    const row = target && one('SELECT id,display_name FROM users WHERE id=?', target.user_id);
    return row ? { id: row.id, displayName: operatorPreview(row.display_name, 80) } : null;
  }

  function actionsForReport(report, account) {
    const asOf = time();
    return all(`SELECT * FROM operator_actions WHERE report_id=?
      OR (kind='HIDE_CONTENT' AND group_id=? AND target_type=? AND target_id=? AND restored_at IS NULL)
      OR (kind='HIDE_GROUP' AND target_id=? AND restored_at IS NULL)
      OR (kind='RESTRICT_ACCOUNT' AND target_id=? AND restored_at IS NULL AND expires_at>?)
      ORDER BY (restored_at IS NULL AND (expires_at IS NULL OR expires_at>?)) DESC,created_at DESC,id DESC LIMIT ?`,
    report.id, report.gid, report.kind, report.target, report.gid, account?.id ?? null, asOf, asOf, pageSize)
      .map(row => actionItem(row, asOf));
  }

  function apply(input, operator) {
    const note = validateNote(input, ['kind', 'note'], ['reportId', 'targetId', 'durationHours']);
    requireOperator(actionKinds.has(input.kind) && (!Object.hasOwn(input, 'reportId') || operatorUuid(input.reportId))
      && (!Object.hasOwn(input, 'targetId') || operatorObjectId(input.targetId)), 400, 'INVALID_OPERATOR_ACTION');
    const hours = Object.hasOwn(input, 'durationHours') ? input.durationHours : 24;
    requireOperator(input.kind === 'RESTRICT_ACCOUNT'
      ? Number.isInteger(hours) && hours >= 1 && hours <= supportedHours
      : !Object.hasOwn(input, 'durationHours'), 400, 'INVALID_OPERATOR_DURATION');

    return transact(() => {
      assertRole(operator, 'OWNER', 'MODERATOR');
      const report = input.reportId ? one('SELECT id,gid,kind,target,status FROM reports WHERE id=?', input.reportId) : null;
      requireOperator(!input.reportId || report, 404, 'REPORT_NOT_FOUND');
      requireOperator(report?.status !== 'DISMISSED', 409, 'REPORT_ALREADY_REVIEWED');
      let groupId = report?.gid ?? null;
      let targetId = input.targetId ?? null;
      let targetType;

      if (input.kind === 'HIDE_CONTENT') {
        requireOperator(report && reportKinds.has(report.kind), 400, 'OPERATOR_REPORT_REQUIRED');
        requireOperator(!targetId || targetId === report.target, 400, 'INVALID_OPERATOR_TARGET');
        requireOperator(targetRow(db, report), 404, 'OPERATOR_TARGET_NOT_FOUND');
        targetId = report.target;
        targetType = report.kind;
      } else if (input.kind === 'HIDE_GROUP') {
        requireOperator(!report || !targetId || targetId === groupId, 400, 'INVALID_OPERATOR_TARGET');
        targetId = targetId ?? groupId;
        requireOperator(targetId && one('SELECT id FROM clubs WHERE id=?', targetId), 404, 'OPERATOR_TARGET_NOT_FOUND');
        groupId = targetId;
        targetType = 'GROUP';
      } else {
        const subject = report ? targetRow(db, report)?.user_id : targetId;
        requireOperator(subject && (!targetId || targetId === subject) && one('SELECT id FROM users WHERE id=?', subject),
          404, 'OPERATOR_TARGET_NOT_FOUND');
        requireOperator(subject !== operator.id && !roleFor(subject), 409, 'OPERATOR_TARGET_PROTECTED');
        targetId = subject;
        targetType = 'ACCOUNT';
      }

      const asOf = time();
      const alreadyActive = one(`SELECT id FROM operator_actions WHERE kind=? AND target_type=? AND target_id=?
        AND restored_at IS NULL AND (expires_at IS NULL OR expires_at>?)`, input.kind, targetType, targetId, asOf);
      requireOperator(!alreadyActive, 409, 'OPERATOR_ACTION_ALREADY_APPLIED');
      const expiresAt = input.kind === 'RESTRICT_ACCOUNT' ? new Date(Date.parse(asOf) + hours * 3600000).toISOString() : null;
      const id = randomUUID();
      run(`INSERT INTO operator_actions(id,kind,target_type,target_id,group_id,report_id,note,operator_id,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`, id, input.kind, targetType, targetId, groupId, report?.id ?? null, note, operator.id, asOf, expiresAt);
      record(operator, input.kind, targetType, targetId, report?.id, note, asOf);
      if (report?.status === 'OPEN') {
        const changed = run("UPDATE reports SET status='RESOLVED' WHERE id=? AND status='OPEN'", report.id);
        requireOperator(changed.changes === 1, 409, 'REPORT_ALREADY_REVIEWED');
        run(`INSERT INTO operator_report_reviews(report_id,operator_id,previous_status,decision,note,reviewed_at)
          VALUES(?,?,'OPEN','RESOLVED',?,?)`, report.id, operator.id, note, asOf);
        record(operator, 'RESOLVED', 'REPORT', report.id, report.id, note, asOf);
      }
      const action = actionItem(one('SELECT * FROM operator_actions WHERE id=?', id), asOf);
      onAction?.(action, 'APPLIED');
      return { action, reportStatus: report ? 'RESOLVED' : null };
    });
  }

  function restore(id, input, operator) {
    const note = validateNote(input, ['note']);
    requireOperator(operatorUuid(id), 400, 'INVALID_OPERATOR_ACTION');
    return transact(() => {
      assertRole(operator, 'OWNER', 'MODERATOR');
      const asOf = time();
      const existing = actionItem(one('SELECT * FROM operator_actions WHERE id=?', id), asOf);
      requireOperator(existing, 404, 'OPERATOR_ACTION_NOT_FOUND');
      requireOperator(existing.active, 409, 'OPERATOR_ACTION_NOT_ACTIVE');
      const changed = run(`UPDATE operator_actions SET restored_at=?,restored_by=?,restore_note=?
        WHERE id=? AND restored_at IS NULL`, asOf, operator.id, note, id);
      requireOperator(changed.changes === 1, 409, 'OPERATOR_ACTION_NOT_ACTIVE');
      record(operator, `RESTORE_${existing.kind}`, existing.targetType, existing.targetId, existing.reportId, note, asOf);
      const action = actionItem(one('SELECT * FROM operator_actions WHERE id=?', id), asOf);
      onAction?.(action, 'RESTORED');
      return { action };
    });
  }

  return { roleFor, assertRole, session, record, members, member, groups, group, roles, role, audit, apply, restore,
    reportAccount, actionsForReport };
}
