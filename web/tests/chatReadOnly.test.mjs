import assert from 'node:assert/strict';
import test from 'node:test';
import { canReplyToMessage, chatReadOnlyReason, postTogetherMessage, toggleMessageReaction } from '../src/together/chatActions.ts';

const reason = '취소된 약속이에요. 기존 대화는 읽을 수 있어요.';
const owner = 'owner';
const member = 'member';
const group = { id: 'group', ownerId: owner, memberIds: [owner, member], archived: false };
const activity = { id: 'appointment', groupId: group.id, date: '2026-12-16', endDate: '', status: 'PLANNED' };
const room = 'activity:appointment';

test('cancellation prevents replying, sending and reactions while retaining existing messages', () => {
  const state = { groups: [group], activities: [{ ...activity }], members: [{ id: owner }, { id: member }], messages: [] };
  const original = postTogetherMessage(state, owner, room, '약속 전에 나눈 대화');
  assert.equal(canReplyToMessage(state, member, room, original.id), true);
  state.activities[0].status = 'CANCELLED';

  assert.equal(chatReadOnlyReason(group, state.activities[0]), reason);
  assert.equal(canReplyToMessage(state, member, room, original.id), false);
  assert.throws(() => postTogetherMessage(state, member, room, '새 대화'), { message: reason });
  assert.throws(() => toggleMessageReaction(state, member, room, original.id, '👍'), { message: reason });
  assert.deepEqual(state.messages, [original]);
  const groupMessage = postTogetherMessage(state, member, 'group:group', '모임 전체 대화');
  assert.equal(groupMessage.roomId, 'group:group');

  state.activities[0].status = 'PLANNED';
  assert.equal(chatReadOnlyReason(group, state.activities[0]), '');
  assert.equal(postTogetherMessage(state, member, room, '다시 열렸어요', undefined, original.id).replyToMessageId, original.id);
});

test('a shared room follows the server limit by the last day in Korea', () => {
  const lastMinute = new Date('2026-12-16T14:59:59Z');
  const nextDay = new Date('2026-12-16T15:00:00Z');
  assert.equal(chatReadOnlyReason(group, activity, true, lastMinute), '');
  assert.match(chatReadOnlyReason(group, activity, true, nextDay), /종료된 약속/);
  assert.equal(chatReadOnlyReason(group, { ...activity, endDate: '2026-12-17' }, true, nextDay), '');
  assert.match(chatReadOnlyReason(group, { ...activity, status: 'COMPLETED' }, true, lastMinute), /종료된 약속/);
  assert.equal(chatReadOnlyReason(group, activity, false, nextDay), '');
  assert.equal(chatReadOnlyReason(group, { ...activity, date: '' }, true, nextDay), '');
});
