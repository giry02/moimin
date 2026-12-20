import { isRecord, requestJson, ServiceError } from '../serviceRequest.ts';

export type RoomKnowledgeMode = 'retrieve' | 'answer';
export interface RoomKnowledgeScope { groupId: string; activityId?: string }
export interface RoomKnowledgeEvidence {
  id: string;
  kind: 'message' | 'notice' | 'post' | 'appointment' | 'place' | 'budget';
  groupId: string;
  activityId: string;
  roomId: string;
  label: string;
  excerpt: string;
  createdAt?: string;
}
export interface RoomKnowledgeResult {
  mode: 'retrieval' | 'generated';
  answer: string;
  evidence: RoomKnowledgeEvidence[];
  modelAvailable: boolean;
  reason?: string;
}
export const ROOM_KNOWLEDGE_QUESTION_LIMIT = 500;
const evidenceKinds = ['message', 'notice', 'post', 'appointment','place','budget'];
const evidenceLimit = 12;

export function knowledgeEvidenceInScope(evidence: RoomKnowledgeEvidence, scope: RoomKnowledgeScope) {
  if (evidence.groupId !== scope.groupId || (evidence.kind === 'appointment' && evidence.id !== evidence.activityId)) return false;
  if (scope.activityId) return evidence.activityId === scope.activityId && evidence.roomId === 'activity:' + scope.activityId;
  if (evidence.kind === 'appointment') return !!evidence.activityId && evidence.roomId === 'activity:' + evidence.activityId;
  return evidence.activityId === '' && evidence.roomId === 'group:' + scope.groupId;
}

export function parseRoomKnowledgeResult(value: unknown, scope: RoomKnowledgeScope): RoomKnowledgeResult {
  if (!isRecord(value) || (value.mode !== 'retrieval' && value.mode !== 'generated') || typeof value.answer !== 'string'
      || typeof value.modelAvailable !== 'boolean' || !Array.isArray(value.evidence) || value.evidence.length > evidenceLimit) {
    throw new ServiceError(502, 'invalid-response');
  }
  const evidence = value.evidence.map(raw => {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.kind !== 'string'
        || !evidenceKinds.includes(raw.kind) || typeof raw.groupId !== 'string' || typeof raw.activityId !== 'string'
        || typeof raw.roomId !== 'string' || typeof raw.label !== 'string' || typeof raw.excerpt !== 'string'
        || raw.excerpt.length > 700 || (raw.createdAt !== undefined && raw.createdAt !== null && typeof raw.createdAt !== 'string')) {
      throw new ServiceError(502, 'invalid-response');
    }
    const item: RoomKnowledgeEvidence = {
      id: raw.id, kind: raw.kind as RoomKnowledgeEvidence['kind'], groupId: raw.groupId, activityId: raw.activityId,
      roomId: raw.roomId, label: raw.label, excerpt: raw.excerpt,
      ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
    };
    if (!knowledgeEvidenceInScope(item, scope)) throw new ServiceError(502, 'invalid-response');
    return item;
  });
  if (value.mode === 'generated' && (!value.modelAvailable || !evidence.length || !value.answer.trim())) {
    throw new ServiceError(502, 'invalid-response');
  }
  return { mode: value.mode, answer: value.answer, evidence, modelAvailable: value.modelAvailable,
    ...(typeof value.reason === 'string' ? { reason: value.reason } : {}) };
}

export async function askRoomKnowledge(scope: RoomKnowledgeScope, question: string, mode: RoomKnowledgeMode, signal?: AbortSignal) {
  const trimmed = question.trim();
  if (!scope.groupId || !trimmed || trimmed.length > ROOM_KNOWLEDGE_QUESTION_LIMIT) throw new ServiceError(400, 'invalid-question');
  const result = await requestJson('/api/room-knowledge', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' }, signal,
    body: JSON.stringify({ groupId: scope.groupId, ...(scope.activityId ? { activityId: scope.activityId } : {}), question: trimmed, mode }),
  }, mode === 'answer' ? 35_000 : 15_000);
  const parsed = parseRoomKnowledgeResult(result, scope);
  if (mode === 'retrieve' && parsed.mode !== 'retrieval') throw new ServiceError(502, 'invalid-response');
  return parsed;
}

export function roomKnowledgeError(error: unknown) {
  if (error instanceof ServiceError) {
    if (error.status === 401 || error.status === 403 || error.status === 404) return '현재 이 모임의 기록에 접근할 수 없어요. 가입 상태를 확인해 주세요.';
    if (error.status === 429) return '질문이 많아요. 잠시 후 다시 시도해 주세요.';
    if (error.status === 400) return '질문을 500자 이내로 입력해 주세요.';
    if (error.status === 504) return '답변 시간이 길어졌어요. 다시 시도하거나 기록 검색을 이용해 주세요.';
  }
  return '모임 기록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
}
