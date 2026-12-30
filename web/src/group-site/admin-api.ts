import { isRecord, requestJson, ServiceError } from '../serviceRequest';

export type Role = 'OWNER' | 'MODERATOR' | 'SUPPORT';
export type Operator = { id: string; displayName: string; role: Role };
export type Assignee = Pick<Operator, 'id' | 'displayName'>;
export type View = 'overview' | 'reports' | 'support' | 'members' | 'groups' | 'operators' | 'audit' | 'catalog' | 'workbench' | 'commerce' | 'security';
export type ActionKind = 'HIDE_CONTENT' | 'HIDE_GROUP' | 'RESTRICT_ACCOUNT';
export type CaseAction = {
  id: string; kind: ActionKind; targetType: string; targetId: string; groupId: string | null;
  reportId: string | null; note: string; createdAt: string; expiresAt: string | null;
  restoredAt: string | null; restoreNote: string | null; active: boolean;
};
export type Member = {
  id: string; displayName: string; email: string | null; createdAt: string; providers: string[];
  groupCount: number; restricted: boolean; operatorRole?: Role | null;
};
export type Group = {
  id: string; name: string; region: string; kind: string; public: boolean; memberCount: number;
  owner: { id: string; displayName: string }; createdAt: string; hidden: boolean;
};
export type ManagedOperator = Operator & { managed: boolean };
export type AuditEvent = {
  id: string; operatorId: string; operatorName: string; event: string; entityType: string; entityId: string;
  reportId: string | null; note: string; createdAt: string;
};
export type Page<T> = { items: T[]; nextCursor: string | null };
export type SupportKind = 'INQUIRY' | 'REPORT_APPEAL' | 'ACTION_APPEAL';
export type SupportStatus = 'OPEN' | 'ANSWERED';
export type SupportSummary = {
  id: string; kind: SupportKind; status: SupportStatus; title: string; createdAt: string; requester: Assignee;
};
export type SupportTicket = SupportSummary & {
  body: string; answeredAt: string | null; reply: string | null;
  reportId: string | null; actionId: string | null;
};

export const roleLabel: Record<Role, string> = { OWNER: '책임 관리자', MODERATOR: '신고 담당자', SUPPORT: '고객지원' };
export const actionLabel: Record<ActionKind, string> = { HIDE_CONTENT: '콘텐츠 숨김', HIDE_GROUP: '모임 공개 숨김', RESTRICT_ACCOUNT: '회원 이용 제한' };
export const noteLimit = 1000;
export const supportReplyLimit = 2000;
export const supportKindLabel: Record<SupportKind, string> = {
  INQUIRY: '일반 문의', REPORT_APPEAL: '신고 결과 이의제기', ACTION_APPEAL: '운영 조치 이의제기',
};
export const formatCount = new Intl.NumberFormat('ko-KR');
const clock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '시각 확인 불가' : clock.format(date);
}

export function invalidResponse(): never {
  throw new ServiceError(502, 'invalid-response');
}

export function isRole(value: unknown): value is Role {
  return value === 'OWNER' || value === 'MODERATOR' || value === 'SUPPORT';
}

export function decodeOperator(value: unknown): Operator {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.displayName !== 'string' || !isRole(value.role)) return invalidResponse();
  return { id: value.id, displayName: value.displayName, role: value.role };
}

export function decodeAssignee(value: unknown): Assignee {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.displayName !== 'string') return invalidResponse();
  return { id: value.id, displayName: value.displayName };
}

export function decodeAction(value: unknown): CaseAction {
  if (!isRecord(value)) return invalidResponse();
  const { id, kind, targetType, targetId, groupId, reportId, note, createdAt, expiresAt, restoredAt, restoreNote, active } = value;
  if (typeof id !== 'string' || !id || !(kind === 'HIDE_CONTENT' || kind === 'HIDE_GROUP' || kind === 'RESTRICT_ACCOUNT')
    || typeof targetType !== 'string' || typeof targetId !== 'string' || typeof note !== 'string' || typeof createdAt !== 'string'
    || !nullableString(groupId) || !nullableString(reportId) || !nullableString(expiresAt) || !nullableString(restoredAt)
    || !(restoreNote === undefined || nullableString(restoreNote)) || typeof active !== 'boolean') return invalidResponse();
  return { id, kind, targetType, targetId, groupId, reportId, note, createdAt, expiresAt, restoredAt, restoreNote: restoreNote ?? null, active };
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function decodeMember(value: unknown): Member {
  if (!isRecord(value)) return invalidResponse();
  const { id, displayName, email, createdAt, providers, groupCount, restricted, operatorRole } = value;
  if (typeof id !== 'string' || typeof displayName !== 'string' || !nullableString(email) || typeof createdAt !== 'string'
    || !Array.isArray(providers) || !providers.every(item => typeof item === 'string') || !validCount(groupCount)
    || typeof restricted !== 'boolean' || !(operatorRole === undefined || operatorRole === null || isRole(operatorRole))) return invalidResponse();
  return { id, displayName, email, createdAt, providers, groupCount, restricted, operatorRole };
}

export function decodeGroup(value: unknown): Group {
  if (!isRecord(value)) return invalidResponse();
  const { id, name, region, kind, public: isPublic, memberCount, owner, createdAt, hidden } = value;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof region !== 'string' || typeof kind !== 'string' || typeof isPublic !== 'boolean'
    || !validCount(memberCount) || !isRecord(owner) || typeof owner.id !== 'string' || typeof owner.displayName !== 'string'
    || typeof createdAt !== 'string' || typeof hidden !== 'boolean') return invalidResponse();
  return { id, name, region, kind, public: isPublic, memberCount, owner: { id: owner.id, displayName: owner.displayName }, createdAt, hidden };
}

export function decodeManagedOperator(value: unknown): ManagedOperator {
  if (!isRecord(value) || typeof value.managed !== 'boolean') return invalidResponse();
  return { ...decodeOperator(value), managed: value.managed };
}

export function decodeAudit(value: unknown): AuditEvent {
  if (!isRecord(value)) return invalidResponse();
  const { id, operatorId, operatorName, event, entityType, entityId, reportId, note, createdAt } = value;
  if (!(typeof id === 'string' || Number.isSafeInteger(id)) || typeof operatorId !== 'string' || typeof operatorName !== 'string'
    || typeof event !== 'string' || typeof entityType !== 'string' || typeof entityId !== 'string' || !nullableString(reportId)
    || typeof note !== 'string' || typeof createdAt !== 'string') return invalidResponse();
  return { id: String(id), operatorId, operatorName, event, entityType, entityId, reportId, note, createdAt };
}

export async function getOperator(signal: AbortSignal): Promise<Operator> {
  const value = await requestJson('/api/admin/session', { signal });
  return isRecord(value) ? decodeOperator(value.operator) : invalidResponse();
}

export async function getPage<T>(path: string, params: URLSearchParams, decode: (value: unknown) => T, signal: AbortSignal): Promise<Page<T>> {
  const value = await requestJson(`${path}?${params}`, { signal });
  if (!isRecord(value) || !Array.isArray(value.items) || !nullableString(value.nextCursor)) return invalidResponse();
  return { items: value.items.map(decode), nextCursor: value.nextCursor };
}

export async function getOverview(signal: AbortSignal) {
  const value = await requestJson('/api/admin/overview', { signal });
  if (!isRecord(value) || !isRecord(value.counts) || !isRecord(value.signup)) return invalidResponse();
  const { members, groups, openReports, activeActions, openSupport } = value.counts;
  const { policyPublished, emailDeliveryConfigured, emailSignupAvailable } = value.signup;
  if (!validCount(members) || !validCount(groups) || !(openReports === null || validCount(openReports))
    || !(activeActions === null || validCount(activeActions)) || !(openSupport == null || validCount(openSupport)) || typeof policyPublished !== 'boolean'
    || typeof emailDeliveryConfigured !== 'boolean' || typeof emailSignupAvailable !== 'boolean') return invalidResponse();
  return { members, groups, openReports, activeActions, openSupport: openSupport ?? null,
    signup: { policyPublished, emailDeliveryConfigured, emailSignupAvailable } };
}

function decodeSupportSummary(value: unknown, expectedId?: string): SupportSummary {
  if (!isRecord(value)) return invalidResponse();
  const { id, kind, status, title, createdAt, requester } = value;
  if (typeof id !== 'string' || !id || (expectedId && id !== expectedId)
    || !(kind === 'INQUIRY' || kind === 'REPORT_APPEAL' || kind === 'ACTION_APPEAL')
    || !(status === 'OPEN' || status === 'ANSWERED')
    || typeof title !== 'string' || typeof createdAt !== 'string') {
    return invalidResponse();
  }
  return { id, kind, status, title, createdAt, requester: decodeAssignee(requester) };
}

export function decodeSupportDetail(value: unknown, expectedId: string): SupportTicket {
  if (!isRecord(value) || !isRecord(value.ticket)) return invalidResponse();
  const { body, answeredAt, reply, reportId, actionId } = value.ticket;
  if (typeof body !== 'string' || !nullableString(answeredAt) || !nullableString(reply)
    || !nullableString(reportId) || !nullableString(actionId)) return invalidResponse();
  return { ...decodeSupportSummary(value.ticket, expectedId), body, answeredAt, reply, reportId, actionId };
}

export async function getSupportQueue(kind: SupportKind | 'ALL', status: SupportStatus, cursor: string | undefined, signal: AbortSignal) {
  const params = new URLSearchParams({ kind, status });
  if (cursor) params.set('cursor', cursor);
  const value = await requestJson(`/api/admin/support?${params}`, { signal });
  if (!isRecord(value) || !isRecord(value.counts) || !Array.isArray(value.items) || !nullableString(value.nextCursor)
    || !validCount(value.counts.OPEN) || !validCount(value.counts.ANSWERED)) return invalidResponse();
  const items = value.items.map(item => decodeSupportSummary(item));
  if (items.some(item => item.status !== status || (kind !== 'ALL' && item.kind !== kind))) return invalidResponse();
  return { items, counts: { OPEN: value.counts.OPEN, ANSWERED: value.counts.ANSWERED }, nextCursor: value.nextCursor };
}

export function adminPost(path: string, body: Record<string, string | number | boolean | null>, signal: AbortSignal) {
  return requestJson(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' },
    body: JSON.stringify(body), signal,
  });
}

export function operationError(error: unknown, fallback: string) {
  if (error instanceof ServiceError && error.status === 429) return '요청이 많습니다. 잠시 후 다시 시도해 주세요.';
  if (error instanceof ServiceError && error.status === 504) return '응답이 지연되고 있습니다. 다시 시도해 주세요.';
  return fallback;
}
