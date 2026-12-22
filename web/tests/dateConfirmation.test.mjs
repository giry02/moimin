import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyState } from '../src/together/model.ts';
import { buildPersonalPlan, setPlanDates } from '../src/tripPlan.ts';
import { createMeetingDecision, submitDecisionResponse, previewMeetingDecisionApplication, applyMeetingDecision } from '../src/together/meetingDecision.ts';
import { createRoomPoll, confirmRoomPoll } from '../src/together/polls.ts';
import { previewPollActivityApplication, applyPollActivityApplication } from '../src/together/pollActivityApplication.ts';

const at = new Date('2026-12-20T10:00:00+09:00');
const scope = { groupId: 'group', activityId: 'appointment' };
const place = (id, name) => ({ id, name, kind: 'CAFE', area: '서울', address: '서울숲', lat: 37.54, lng: 127.04, image: '', description: '', duration: '', note: '' });
const places = [place('first', '첫 번째 장소'), place('second', '두 번째 장소')];

function fixture(startTime, journey) {
  const state = createEmptyState('owner', '모임장');
  state.members.push({ id: 'member', name: '모임원' });
  state.groups.push({ id: scope.groupId, name: '모임', kind: 'HOBBY', region: '서울', introduction: '', cover: '', visibility: 'PRIVATE',
    ownerId: 'owner', memberIds: ['owner', 'member'], managerIds: [], archived: false, promotionPublished: false });
  const activity = { id: scope.activityId, groupId: scope.groupId, title: '약속', kind: journey ? 'TRIP' : 'MEETUP', status: 'PLANNED',
    date: '2026-12-24', endDate: journey ? '2026-12-25' : '2026-12-24', ...(startTime ? { startTime } : {}),
    leadId: 'owner', editorIds: [], participants: { owner: 'JOINED', member: 'JOINED' }, arrivedIds: [], revision: 1, meetingPoint: places[0].name,
    venuePlaceId: places[0].id, description: '', ...(journey ? { journey: setPlanDates(buildPersonalPlan(places, 2, '여행', 'owner'), '2026-12-24') } : {}) };
  state.activities.push(activity);
  return { state, activity };
}

function applyDecision(state, selectedDate) {
  const decisionId = createMeetingDecision(state, 'owner', scope, {
    title: '장소와 날짜', candidates: places.map(item => ({ placeId: item.id })), dateOptions: [{ id: 'selected', ...selectedDate }],
    expectedActivityRevision: 1,
  }, places, at);
  const decision = state.decisions[0];
  for (const actor of ['owner', 'member']) {
    submitDecisionResponse(state, actor, scope, decisionId, {
      availablePlaceIds: places.map(item => item.id), availableDateIds: ['selected'], expectedRevision: decision.revision,
    }, places, at);
  }
  const preview = previewMeetingDecisionApplication(state, 'owner', scope, decisionId,
    { placeId: places[1].id, dateOptionId: 'selected', acknowledgeMissing: false }, places, at);
  applyMeetingDecision(state, 'owner', preview, places, at);
  return preview;
}

function applyPoll(state, selectedDate) {
  const poll = createRoomPoll(state, 'owner', scope, { question: '날짜 선택', kind: 'DATE', options: [selectedDate, { date: '2026-12-29' }] }, at);
  confirmRoomPoll(state, 'owner', poll.id, poll.options[0].id, at);
  const preview = previewPollActivityApplication(state, 'owner', { ...scope, pollId: poll.id }, places, at);
  applyPollActivityApplication(state, 'owner', preview, places, at);
  return preview;
}

test('changing only the meeting place on the same date retains the original start time', () => {
  const { state, activity } = fixture('11:00', false);
  const preview = applyDecision(state, { date: activity.date });
  assert.match(preview.after.dateLabel, /11:00/);
  assert.equal(activity.startTime, '11:00');
  assert.equal(activity.date, '2026-12-24');
  assert.equal(activity.venuePlaceId, places[1].id);
});

for (const [method, apply] of [['meeting decision', applyDecision], ['date poll', applyPoll]]) {
  test(`${method} shifts a multi-day journey without discarding the existing start time`, () => {
    const { state, activity } = fixture('11:00', true);
    const oldStops = activity.journey.days.map(day => day.places.map(stop => stop.visitId));
    const preview = apply(state, { date: '2026-12-26' });
    assert.match(preview.afterLabel ?? preview.after.dateLabel, /11:00/);
    assert.equal(activity.startTime, '11:00');
    assert.equal(activity.date, '2026-12-26');
    assert.equal(activity.endDate, '2026-12-27');
    assert.deepEqual(activity.journey.days.map(day => day.date), ['2026-12-26', '2026-12-27']);
    assert.deepEqual(activity.journey.days.map(day => day.places.map(stop => stop.visitId)), oldStops);
    assert.deepEqual(activity.participants, { owner: 'JOINED', member: 'JOINED' });
  });

  test(`${method} applies an explicitly selected time`, () => {
    const { state, activity } = fixture('11:00', false);
    const preview = apply(state, { date: '2026-12-26', time: '14:30' });
    assert.match(preview.afterLabel ?? preview.after.dateLabel, /14:30/);
    assert.equal(activity.startTime, '14:30');
  });

  test(`${method} maintains an undetermined time when neither source supplies one`, () => {
    const { state, activity } = fixture(undefined, false);
    const preview = apply(state, { date: '2026-12-26' });
    assert.match(preview.afterLabel ?? preview.after.dateLabel, /시각 미정/);
    assert.equal(activity.startTime, undefined);
  });
}
