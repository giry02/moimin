import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyState } from '../src/together/model.ts';
import { activityMeetingPlaceSearchContext, applyActivityPlaceAction } from '../src/together/activityPlaces.ts';

const at = new Date('2026-12-09T12:00:00+09:00');
const scope = { groupId: 'group', activityId: 'appointment' };
const place = (id, area = '부산 해운대구', extra = {}) => ({ id, kind: 'FOOD', name: '같은 상호', area,
  address: `${area} ${id} 지점`, lat: 35.16, lng: 129.16, image: '', description: '등록된 장소 설명', duration: '', note: '', ...extra });
const catalog = [place('food'), place('another', '부산 수영구'), place('private', '부산', { personal: true })];
function fixture() {
  const state = createEmptyState('owner', '모임장');
  state.members.push({ id: 'member', name: '모임원' }, { id: 'editor', name: '편집자' }, { id: 'outsider', name: '외부인' });
  state.groups.push({ id: 'group', name: '비공개 모임 이름', kind: 'FRIENDS', region: '부산광역시 해운대구', introduction: '모델에 전달하면 안 되는 소개',
    cover: '', ownerId: 'owner', managerIds: [], memberIds: ['owner', 'member', 'editor'], archived: false, visibility: 'PRIVATE', promotionPublished: false });
  state.activities.push({ id: 'appointment', groupId: 'group', title: '비공개 약속 제목', kind: 'TRIP', date: '2026-12-20', endDate: '2026-12-21',
    startTime: '10:00', endTime: '21:00', meetingPoint: '직접 적은 만나는 출구', description: '비공개 준비물', status: 'PLANNED',
    leadId: 'owner', editorIds: ['editor'], participants: { owner: 'GOING', member: 'MAYBE' }, arrivedIds: ['member'], revision: 1,
    journey: { id: 'trip', title: '기존 동선', startDate: '2026-12-20', days: [{ dayId: 'day', day: 1, date: '2026-12-20',
      places: [place('booked-stay', '부산', { kind: 'STAY', visitId: 'booked-visit', bookingFixed: true, time: '19:00', note: '예약 번호' })],
      blocks: [{ id: 'stay-block', type: 'PLACE', visitId: 'booked-visit', placeId: 'booked-stay' }] }] } });
  state.activities.push({ ...structuredClone(state.activities[0]), id: 'sibling' });
  return state;
}
const apply = (state, actor, action) => applyActivityPlaceAction(state, actor, { ...scope, expectedRevision: state.activities[0].revision, ...action }, catalog, at);
const reject = (state, actor, action) => { const before = structuredClone(state); assert.throws(() => apply(state, actor, action)); assert.deepEqual(state, before); };

test('a direct editor venue selection needs no candidate step and changes exactly one revision', () => {
  const state = fixture(), before = structuredClone(state), old = before.activities[0];
  apply(state, 'editor', { type: 'SET_VENUE', placeId: 'food' });
  assert.deepEqual(state.activities[0], { ...old, venuePlaceId: 'food', meetingPoint: '같은 상호 · 부산 해운대구 food 지점', revision: 2 });
  assert.equal(state.activities[0].placeCandidateIds, undefined);
  assert.deepEqual(state.activities[1], before.activities[1]); assert.deepEqual(state.groups, before.groups);
  assert.deepEqual(state.messages, before.messages); assert.deepEqual(state.polls, before.polls); assert.deepEqual(state.invites, before.invites);
});

test('confirming directly does not consume shortlist capacity or modify existing trip stops/bookings', () => {
  const state = fixture(); state.activities[0].placeCandidateIds = Array.from({ length: 40 }, (_, i) => `candidate-${i}`);
  const journey = structuredClone(state.activities[0].journey), candidates = [...state.activities[0].placeCandidateIds];
  apply(state, 'owner', { type: 'SET_VENUE', placeId: 'another' });
  assert.equal(state.activities[0].venuePlaceId, 'another');
  assert.deepEqual(state.activities[0].journey, journey); assert.deepEqual(state.activities[0].placeCandidateIds, candidates);
});

test('ordinary members may propose but cannot confirm or silently change calendar/RSVP', () => {
  const state = fixture(), before = structuredClone(state.activities[0]);
  apply(state, 'member', { type: 'ADD_CANDIDATE', placeId: 'food' });
  assert.deepEqual(state.activities[0], { ...before, placeCandidateIds: ['food'], revision: 2 });
  reject(state, 'member', { type: 'SET_VENUE', placeId: 'food' });
  reject(state, 'outsider', { type: 'SET_VENUE', placeId: 'food' });
});

test('stale selections and lost editing/member rights are rejected before any mutation', () => {
  const stale = fixture(); apply(stale, 'owner', { type: 'ADD_CANDIDATE', placeId: 'another' });
  reject(stale, 'owner', { type: 'SET_VENUE', placeId: 'food', expectedRevision: 1 });
  for (const mutate of [state => state.activities[0].editorIds = [], state => state.groups[0].blockedMemberIds = ['editor'],
    state => state.groups[0].memberIds = ['owner', 'member'], state => state.groups[0].archived = true,
    state => state.activities[0].status = 'CANCELLED', state => state.activities[0].endDate = '2026-12-08']) {
    const state = fixture(); mutate(state); reject(state, 'editor', { type: 'SET_VENUE', placeId: 'food' });
  }
  reject(fixture(), 'owner', { type: 'SET_VENUE', placeId: 'private' });
  reject(fixture(), 'owner', { type: 'SET_VENUE', placeId: 'unknown' });
});

test('search inherits group city/district but projects no private title/calendar/memo', () => {
  const state = fixture(), before = structuredClone(state);
  assert.deepEqual(activityMeetingPlaceSearchContext(state, 'editor', scope, catalog, at), {
    region: '부산', district: '해운대구', originId: '', expectedRevision: 1, canConfirm: true,
  });
  assert.equal(activityMeetingPlaceSearchContext(state, 'member', scope, catalog, at).canConfirm, false);
  assert.deepEqual(state, before);
  assert.throws(() => activityMeetingPlaceSearchContext(state, 'outsider', scope, catalog, at));
  assert.throws(() => activityMeetingPlaceSearchContext(state, 'owner', { ...scope, groupId: 'wrong-group' }, catalog, at));
});

test('a previously selected exact public branch supplies its own city/district and origin ID', () => {
  const state = fixture(); apply(state, 'owner', { type: 'SET_VENUE', placeId: 'another' });
  assert.deepEqual(activityMeetingPlaceSearchContext(state, 'owner', scope, catalog, at), {
    region: '부산', district: '수영구', originId: 'another', expectedRevision: 2, canConfirm: true,
  });
  apply(state, 'owner', { type: 'SET_VENUE', placeId: 'food' });
  assert.equal(state.activities[0].venuePlaceId, 'food'); assert.match(state.activities[0].meetingPoint, /food 지점/);
});

test('a district saved separately in discovery still narrows the default venue search', () => {
  const state = fixture();
  state.groups[0].region = '부산';
  state.groups[0].discovery = { district: '해운대구' };
  assert.equal(activityMeetingPlaceSearchContext(state, 'owner', scope, catalog, at).district, '해운대구');
});

test('historical/private route snapshots are not turned into an automatic public search origin', () => {
  const state = fixture(); state.activities[0].venuePlaceId = 'booked-stay';
  const result = activityMeetingPlaceSearchContext(state, 'owner', scope, catalog, at);
  assert.equal(result.originId, ''); assert.equal(result.region, '부산'); assert.equal(result.district, '해운대구');
  assert.equal(JSON.stringify(result).includes('예약'), false);
});
