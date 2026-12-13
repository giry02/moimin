import assert from 'node:assert/strict';
import test from 'node:test';
import { selectHomeAppointments } from '../src/group-site/homeAppointmentModel.ts';
import { createEmptyState } from '../src/together/model.ts';

const at = new Date('2026-12-10T03:00:00Z');
const day = '2026-12-10';
const nextDay = '2026-12-11';
const viewer = 'viewer';

function fixture() {
  const state = createEmptyState(viewer, '검수 사용자');
  const group = (id, settings = {}) => {
    state.groups.push({
      id, name: `공간 ${id}`, kind: 'HOBBY', region: '', introduction: '', cover: '', visibility: 'PRIVATE',
      ownerId: viewer, memberIds: [viewer], managerIds: [], archived: false, promotionPublished: false, ...settings,
    });
  };
  const activity = (id, groupId, settings = {}) => {
    state.activities.push({
      id, groupId, title: `일정 ${id}`, date: nextDay, endDate: nextDay, description: '', meetingPoint: '',
      status: 'PLANNED', leadId: 'other', editorIds: [], participants: {}, arrivedIds: [], revision: 1, ...settings,
    });
  };
  return { state, group, activity };
}

test('home classifies family, friends, hobbies, guides, personal meetings and explicit one-off rooms without mixing them', () => {
  const { state, group, activity } = fixture();
  group('family', { kind: 'FAMILY' });
  group('friends', { kind: 'FRIENDS' });
  group('hobby');
  group('guide', { kind: 'GUIDE' });
  group('personal', { kind: 'FRIENDS', spaceType: 'ACTIVITY' });
  group('meal', { kind: 'FRIENDS', spaceType: 'ACTIVITY', temporaryRoom: { purpose: 'DINNER' } });
  activity('1-family', 'family', { participants: { viewer: 'JOINED' } });
  activity('2-friends', 'friends', { participants: { viewer: 'MAYBE' } });
  activity('3-hobby', 'hobby');
  activity('4-guide', 'guide');
  activity('5-personal', 'personal');
  activity('6-meal', 'meal', { leadId: viewer });
  const values = selectHomeAppointments(state, viewer, at);
  assert.deepEqual(values.map(item => item.kind), ['FAMILY','FRIENDS','GROUP','GROUP','PERSONAL','ONE_OFF']);
  assert.deepEqual(values.map(item => item.status), ['참석','참석 미정','응답 전','응답 전','응답 전','내가 잡은 약속']);
  assert.equal(values.at(-1).context, '회식');
  assert.deepEqual(state.activities.at(-1).participants, {});
});

test('home excludes guest, pending application, revoked access, expired or stored one-offs, canceled, declined and historical appointments', () => {
  const { state, group, activity } = fixture();
  group('joined');
  group('pending-public', { visibility: 'PUBLIC', promotionPublished: true, memberIds: ['other'] });
  state.applications.push({ id: 'pending', groupId: 'pending-public', userId: viewer, status: 'PENDING' });
  group('blocked', { blockedMemberIds: [viewer] });
  group('archived', { archived: true });
  group('ended', { spaceType: 'ACTIVITY', temporaryRoom: { purpose: 'DINNER', closedAt: '2026-12-10T01:59:00Z' } });
  group('expired', { spaceType: 'ACTIVITY', temporaryRoom: { purpose: 'BUSINESS', expiresAt: '2026-12-10T02:00:00Z' } });
  group('removed', { spaceType: 'ACTIVITY', temporaryRoom: { purpose: 'DINNER', disposition: 'TRASH' } });
  for (const name of ['pending-public','blocked','archived','ended','expired','removed']) {
    activity(name, name, { participants: { viewer: 'JOINED' } });
  }
  activity('declined', 'joined', { participants: { viewer: 'DECLINED' } });
  activity('cancelled', 'joined', { status: 'CANCELLED' });
  activity('completed', 'joined', { status: 'COMPLETED' });
  activity('past', 'joined', { date: '2026-12-09', endDate: '2026-12-09' });
  activity('upcoming', 'joined');
  assert.deepEqual(selectHomeAppointments(state, viewer, at).map(item => item.id), ['upcoming']);
  assert.deepEqual(selectHomeAppointments(state, '', at), []);
  assert.deepEqual(selectHomeAppointments(state, 'unknown', at), []);
});

test('home keeps a multi-day appointment visible on its last KST day and sorts date-missing after dated rows', () => {
  const { state, group, activity } = fixture();
  group('family', { kind: 'FAMILY' });
  activity('later', 'family', { startTime: '15:00' });
  activity('earlier', 'family', { startTime: '09:00' });
  activity('ongoing', 'family', { date: '2026-12-08', endDate: day });
  activity('undated', 'family', { date: '', endDate: '', startTime: '11:00' });
  activity('impossible', 'family', { date: '2026-02-31', endDate: nextDay, startTime: '11:00' });
  const beforeMidnight = selectHomeAppointments(state, viewer, new Date('2026-12-10T14:59:59Z'));
  assert.deepEqual(beforeMidnight.map(item => item.id), ['ongoing','earlier','later','impossible','undated']);
  assert.equal(beforeMidnight[0].isToday, true);
  assert.ok(beforeMidnight.slice(-2).every(item => item.range === null && item.startTime === undefined));
  assert.equal(selectHomeAppointments(state, viewer, new Date('2026-12-10T15:00:00Z')).some(item => item.id === 'ongoing'), false);
});
