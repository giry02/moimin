const ticketKinds = ['INQUIRY', 'REPORT_APPEAL', 'ACTION_APPEAL'] as const;
const reportKinds = ['MESSAGE', 'POST', 'COMMENT', 'MEDIA'] as const;
const actionKinds = ['HIDE_CONTENT', 'HIDE_GROUP', 'RESTRICT_ACCOUNT'] as const;
type TicketKind = typeof ticketKinds[number];
type ReportKind = typeof reportKinds[number];
type ActionKind = typeof actionKinds[number];

export type SupportTicket = {
  id: string; kind: TicketKind; status: 'OPEN' | 'ANSWERED'; title: string; body: string;
  reply: string | null; createdAt: string; answeredAt: string | null; userReadAt: string | null;
  reportId: string | null; actionId: string | null;
};
export type SupportReport = {
  id: string; kind: ReportKind; status: 'OPEN' | 'RESOLVED' | 'DISMISSED'; reason: string;
  groupName: string; createdAt: string; reviewedAt: string | null; appealId: string | null; unread: boolean; revision: string | null;
};
export type SupportAction = {
  id: string; kind: ActionKind; targetType: string; groupName: string; createdAt: string;
  expiresAt: string | null; restoredAt: string | null; active: boolean; appealId: string | null; unread: boolean; revision: string;
};
export type SupportOverview = {
  tickets: SupportTicket[]; reports: SupportReport[]; actions: SupportAction[];
  nextCursor: string | null; unreadCount: number;
};
export type SupportDraft = {
  kind: TicketKind; title: string; body: string; reportId?: string; actionId?: string; requestId: string;
};
export type SettlementScopeOption = { groupId: string; groupName: string; appointmentId: string|null; appointmentName: string };
export type SupportSettlementShare = {
  scope: (SettlementScopeOption & { linkedAt: string; revokedAt: string|null; available: boolean }) | null;
  items: SettlementScopeOption[];
};

const object = (x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x));
const text = (x: unknown): x is string => typeof x === 'string';
const id = (x: unknown): x is string => text(x) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const date = (x: unknown): x is string => text(x) && Number.isFinite(Date.parse(x));
const nullable = <T>(x: unknown, validate: (x: unknown) => x is T): x is T | null => x === null || validate(x);
const includes = <T extends string>(choices: readonly T[], x: unknown): x is T => text(x) && choices.some(value => value === x);

class SupportError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function invalid(): never { throw new SupportError(500, 'SUPPORT_RESPONSE_INVALID'); }

function readTicket(value: unknown): SupportTicket {
  if (!object(value)) return invalid();
  const { id: key, kind, status, title, body, reply, createdAt, answeredAt, userReadAt, reportId, actionId } = value;
  if (!id(key) || !includes(ticketKinds, kind) || (status !== 'OPEN' && status !== 'ANSWERED') || !text(title) || !text(body)
    || !nullable(reply, text) || !date(createdAt) || !nullable(answeredAt, date) || !nullable(userReadAt, date)
    || !nullable(reportId, id) || !nullable(actionId, id)) return invalid();
  return { id: key, kind, status, title, body, reply, createdAt, answeredAt, userReadAt, reportId, actionId };
}

function readReport(value: unknown): SupportReport {
  if (!object(value)) return invalid();
  const { id: key, kind, status, reason, groupName, createdAt, reviewedAt, appealId, unread, revision } = value;
  if (!id(key) || !includes(reportKinds, kind) || !includes(['OPEN', 'RESOLVED', 'DISMISSED'] as const, status)
    || !text(reason) || !text(groupName) || !date(createdAt) || !nullable(reviewedAt, date)
    || !nullable(appealId, id) || typeof unread !== 'boolean' || !nullable(revision, text)) return invalid();
  return { id: key, kind, status, reason, groupName, createdAt, reviewedAt, appealId, unread, revision };
}

function readAction(value: unknown): SupportAction {
  if (!object(value)) return invalid();
  const { id: key, kind, targetType, groupName, createdAt, expiresAt, restoredAt, active, appealId, unread, revision } = value;
  if (!id(key) || !includes(actionKinds, kind) || !text(targetType) || !text(groupName) || !date(createdAt)
    || !nullable(expiresAt, date) || !nullable(restoredAt, date) || typeof active !== 'boolean' || !text(revision)
    || !nullable(appealId, id) || typeof unread !== 'boolean') return invalid();
  return { id: key, kind, targetType, groupName, createdAt, expiresAt, restoredAt, active, appealId, unread, revision };
}

async function request(actorId: string, path: string, signal: AbortSignal, input?: object) {
  const response = await fetch('/api/support' + path, {
    method: input ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
    headers: { 'X-Moimin-Actor': actorId, ...(input ? { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' } : {}) },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new SupportError(response.status, object(payload) && text(payload.code) ? payload.code : '');
  return payload;
}

export async function loadSupport(actorId: string, signal: AbortSignal, cursor?: string): Promise<SupportOverview> {
  const value = await request(actorId, cursor ? '?cursor=' + encodeURIComponent(cursor) : '', signal);
  if (!object(value)) return invalid();
  const { tickets, reports, actions, nextCursor, unreadCount } = value;
  if (!Array.isArray(tickets) || !Array.isArray(reports) || !Array.isArray(actions)
    || [tickets, reports, actions].some(items => items.length > 100) || !nullable(nextCursor, text)
    || typeof unreadCount !== 'number' || !Number.isSafeInteger(unreadCount) || unreadCount < 0) return invalid();
  return { tickets: tickets.map(readTicket), reports: reports.map(readReport), actions: actions.map(readAction), nextCursor, unreadCount };
}

function ticketFrom(value: unknown) { return object(value) ? readTicket(value.ticket) : invalid(); }

export async function loadSupportTicket(actorId: string, key: string, signal: AbortSignal) {
  return ticketFrom(await request(actorId, '/' + encodeURIComponent(key), signal));
}

export async function createSupportTicket(actorId: string, input: SupportDraft, signal: AbortSignal) {
  return ticketFrom(await request(actorId, '', signal, input));
}

export async function markSupportRead(actorId: string, key: string, signal: AbortSignal) {
  await request(actorId, '/' + encodeURIComponent(key) + '/read', signal, {});
}

export async function markSupportOutcomeRead(actorId: string, kind: 'REPORT' | 'ACTION', key: string, revision: string, signal: AbortSignal) {
  await request(actorId, '/outcome-read', signal, { kind, id: key, revision });
}

function settlementOption(value: unknown): SettlementScopeOption {
  if (!object(value) || !text(value.groupId) || !text(value.groupName) || !nullable(value.appointmentId,text)
    || !text(value.appointmentName)) return invalid();
  return {groupId:value.groupId,groupName:value.groupName,appointmentId:value.appointmentId,appointmentName:value.appointmentName};
}

function settlementShare(value: unknown): SupportSettlementShare {
  if (!object(value) || !Array.isArray(value.items) || value.items.length > 100) return invalid();
  const items=value.items.map(settlementOption);
  if(value.scope===null)return {scope:null,items};
  if(!object(value.scope)||!date(value.scope.linkedAt)||!nullable(value.scope.revokedAt,date)
    ||typeof value.scope.available!=='boolean')return invalid();
  return {items,scope:{...settlementOption(value.scope),linkedAt:value.scope.linkedAt,revokedAt:value.scope.revokedAt,available:value.scope.available}};
}

export async function loadSupportSettlement(actorId:string,ticketId:string,signal:AbortSignal) {
  return settlementShare(await request(actorId,'/'+encodeURIComponent(ticketId)+'/settlement-scopes',signal));
}

export async function shareSupportSettlement(actorId:string,ticketId:string,input:Pick<SettlementScopeOption,'groupId'|'appointmentId'>|{revoke:true},signal:AbortSignal) {
  return settlementShare(await request(actorId,'/'+encodeURIComponent(ticketId)+'/settlement-scope',signal,input));
}

export function supportErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof SupportError)) return fallback;
  if (error.status === 401) return '로그인 상태를 다시 확인해 주세요.';
  if (error.status === 403 || error.status === 404) return '이 기록을 열 수 없어요. 내 고객지원 목록을 다시 확인해 주세요.';
  if (error.status === 409) return '이미 접수했거나 처리 상태가 변경됐어요. 목록을 새로고침해 주세요.';
  if (error.status === 429) return '요청이 많아요. 잠시 후 다시 시도해 주세요.';
  if (error.status === 400) return '입력한 내용과 이의제기 대상을 다시 확인해 주세요.';
  return fallback;
}
