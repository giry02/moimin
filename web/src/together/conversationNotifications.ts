import type { TogetherMessage, TogetherState } from './model.ts';
import { memberName, roomIdForActivity, roomIdForGroup } from './model.ts';
import { selectConversationInbox, type ConversationInboxItem } from './conversationInbox.ts';
import { selectReadableChatMentions } from './chatMentions.ts';
import { readChatEntity } from './chatEntities.ts';

export type ConversationNotificationType = 'MENTION' | 'REPLY' | 'NOTICE' | 'ACTIVITY';
export interface ConversationNotification {
  id: string;
  type: ConversationNotificationType;
  createdAt: string;
  title: string;
  preview: string;
  route: string;
  roomId: string;
  groupId: string;
  groupName: string;
  roomTitle: string;
  senderName?: string;
  activityId?: string;
  messageId?: string;
  noticeId?: string;
}
export const MAX_CONVERSATION_NOTIFICATIONS = 100;

const safeId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 300
  && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const shortText = (value: string, limit: number): string => {
  const result = value.replace(/[\u0000-\u001f\u007f\s]+/gu, ' ').trim().slice(0, limit);
  return /[\ud800-\udbff]$/u.test(result) ? result.slice(0, -1) : result;
};
function sourceTime(value: string, at: number): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return null;
  const instant = Date.parse(value), day = Date.parse(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(instant) && instant <= at && Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) ? instant : null;
}
function uniqueById<T extends { id: string }>(rows: ReadonlyArray<T>): Map<string, T> {
  const values = new Map<string, T>(), ambiguous = new Set<string>();
  for (const row of rows) {
    if (!safeId(row.id)) continue;
    if (values.has(row.id)) ambiguous.add(row.id);
    else values.set(row.id, row);
  }
  ambiguous.forEach(id => values.delete(id));
  return values;
}
/** Actor and exact room are part of the ID. A read marker cannot apply to another account/room. */
function notificationId(actorId: string, source: 'message' | 'notice', roomId: string, sourceId: string): string {
  return `group-notification:v1:${JSON.stringify([actorId, source, roomId, sourceId])}`;
}
function roomFields(room: ConversationInboxItem) {
  return { route: room.route, roomId: room.roomId, groupId: room.groupId,
    groupName: shortText(room.groupName, 100), roomTitle: shortText(room.title, 100),
    ...(room.type === 'ACTIVITY' ? { activityId: room.roomId.slice('activity:'.length) } : {}) };
}

/**
 * Current, private room sources only. No writes, push delivery, account scans or @text parsing.
 * Read IDs belong to the host's separate actor store; room readCursors never mark these read.
 * An ACTIVITY item means an actual shared chat card, never a guessed schedule-change event.
 */
export function selectConversationNotifications(state: TogetherState, actorId: string, at = Date.now(), limit = MAX_CONVERSATION_NOTIFICATIONS): ConversationNotification[] {
  if (!safeId(actorId) || !Number.isFinite(at) || !state.members.some(member => member.id === actorId)) return [];
  const count = Number.isFinite(limit) ? Math.min(MAX_CONVERSATION_NOTIFICATIONS, Math.max(0, Math.floor(limit))) : MAX_CONVERSATION_NOTIFICATIONS;
  if (!count) return [];
  const groups = uniqueById(state.groups), activities = uniqueById(state.activities), messages = uniqueById(state.messages);
  const nativeNoticeIds = new Set(state.notices.map(notice => notice.id));
  const serverNotices = state.posts.filter(post => post.category === 'NOTICE' && groups.get(post.groupId)?.sourceKind === 'SERVER' && !nativeNoticeIds.has(post.id));
  const notices = uniqueById([...state.notices, ...serverNotices]);
  const roomRows = selectConversationInbox(state, actorId, at).filter(room => groups.has(room.groupId)
    && (room.type === 'GROUP' || activities.get(room.roomId.slice('activity:'.length))?.groupId === room.groupId));
  const roomCounts = new Map<string, number>();
  roomRows.forEach(room => roomCounts.set(room.roomId, (roomCounts.get(room.roomId) ?? 0) + 1));
  const rooms = new Map(roomRows.filter(room => roomCounts.get(room.roomId) === 1).map(room => [room.roomId, room]));
  const readableMessages = [...messages.values()].filter(message => {
    const room = rooms.get(message.roomId), group = room && groups.get(room.groupId);
    return Boolean(room && group && !message.deleted && safeId(message.authorId)
      && state.members.some(member => member.id === message.authorId) && !group.blockedMemberIds?.includes(message.authorId)
      && sourceTime(message.createdAt, at) !== null);
  });
  const readableById = new Map(readableMessages.map(message => [message.id, message]));
  const rows: ConversationNotification[] = [];
  const addMessage = (message: TogetherMessage, type: ConversationNotificationType, title: string, preview: string) => {
    const room = rooms.get(message.roomId)!;
    rows.push({ id: notificationId(actorId, 'message', room.roomId, message.id), type,
      createdAt: message.createdAt, title, preview: shortText(preview, 180), ...roomFields(room), messageId: message.id,
      senderName: shortText(memberName(state, message.authorId, room.groupId, room.type === 'ACTIVITY' ? room.roomId.slice('activity:'.length) : undefined), 60) });
  };

  for (const message of readableMessages) {
    if (message.authorId === actorId) continue;
    const room = rooms.get(message.roomId)!;
    // A mention and reply in the same original yield one row; edits keep its stable read ID.
    if (selectReadableChatMentions(state, actorId, room.roomId, message).some(mention => mention.userId === actorId && mention.groupId === room.groupId)) {
      addMessage(message, 'MENTION', '나를 태그했어요', message.body);
      continue;
    }
    const original = message.replyToMessageId && readableById.get(message.replyToMessageId);
    if (original && original.roomId === room.roomId && original.authorId === actorId) {
      addMessage(message, 'REPLY', '내 대화에 답장이 왔어요', message.body || (message.stickerId ? '이모티콘 답장' : '답장 원문 보기'));
      continue;
    }
    if (message.entity?.type === 'ACTIVITY' && activities.has(message.entity.id)) {
      const entity = readChatEntity(state, actorId, room.roomId, message);
      if (entity?.type === 'ACTIVITY') addMessage(message, 'ACTIVITY', '약속 일정이 공유됐어요', message.body || entity.value.title);
    }
  }

  for (const notice of notices.values()) {
    if (sourceTime(notice.createdAt, at) === null || !groups.has(notice.groupId) || ('authorId' in notice && notice.authorId === actorId)) continue;
    const activity = notice.activityId ? activities.get(notice.activityId) : undefined;
    if (notice.activityId && (!activity || activity.groupId !== notice.groupId)) continue;
    const roomId = activity ? roomIdForActivity(activity.id) : roomIdForGroup(notice.groupId), room = rooms.get(roomId);
    if (!room || room.groupId !== notice.groupId) continue;
    const shares = readableMessages.filter(message => message.roomId === roomId && message.entity?.type === 'NOTICE'
      && message.entity.id === notice.id && readChatEntity(state, actorId, roomId, message)?.type === 'NOTICE')
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
    // New notices are shared atomically by their creator. Legacy notices have no author field:
    // retain neutral notice information instead of inventing a creator or a change timestamp.
    if (shares[0]?.authorId === actorId) continue;
    rows.push({ id: notificationId(actorId, 'notice', roomId, notice.id), type: 'NOTICE',
      createdAt: notice.createdAt, title: '공지가 있어요', preview: shortText([notice.title, notice.body].filter(Boolean).join(' · '), 180),
      ...roomFields(room), noticeId: notice.id, ...(shares[0] ? { messageId: shares[0].id } : {}) });
  }
  return rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id)).slice(0, count);
}

/** Fresh source resolution before opening. Cached route/title/body never grant continued access. */
export function resolveConversationNotification(state: TogetherState, actorId: string, id: string, at = Date.now()): ConversationNotification | null {
  if (typeof id !== 'string' || id.length > 2048) return null;
  return selectConversationNotifications(state, actorId, at).find(row => row.id === id) ?? null;
}
