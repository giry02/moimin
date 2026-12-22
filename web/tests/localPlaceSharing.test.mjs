import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { previewActivityRepeats } from '../src/together/activityParticipation.ts';
import { roomEntryDocument } from '../server/local/room-knowledge.mjs';

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-place-sharing-'));
  const errors = [];
  const api = createLocalApi({ directory, onError: error => errors.push(error) });
  await listenLoopback(api.server);
  t.after(async () => {
    await api.close();
    rmSync(directory, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const origin = 'http://127.0.0.1:' + api.server.address().port;
  const password = 'local-test-' + randomUUID();
  const request = async (path, data, cookie = '', status = 200) => {
    const response = await fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog',
        ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(data),
    });
    const body = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(body));
    return { response, body };
  };
  async function session(name) {
    const email = name + '@example.test';
    await api.auth.provision({ email, password, displayName: name });
    const { response } = await request('account/email/sign-in', { email, password });
    return response.headers.get('set-cookie').split(';')[0];
  }
  return { api, request, session, password };
}

test('location cards are verified, isolated to the current chat and removed when deleted', async t => {
  const { api, request, session, password } = await fixture(t);
  const owner = await session('owner');
  const member = await session('member');
  const outsider = await session('outsider');
  const gid = 'chat-map-room', aid = 'chat-map-appointment';
  const club = { revision: 0, name: '지도 공유 모임', region: '부산', kind: 'HOBBY', introduction: '지도 공유 연습',
    cover: '', publicActivities: [], discovery: { topics: ['TRAVEL'], district: '', style: 'DESTINATION', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'DIRECT' } };
  const command = (cookie, action, data, status = 200) => request('rpc/moimin_group_command', { p_group_id: gid, p_action: action, p_data: data }, cookie, status);
  const readGroup = async cookie => (await request('rpc/moimin_group_feed', { p_group_id: gid }, cookie)).body[0];
  const readActivity = async cookie => (await request('rpc/moimin_workspace_feed', { p_group_id: gid, p_activity_id: aid }, cookie)).body;
  const place = { id: 'beach', name: '해운대 해수욕장', address: '부산 해운대구 해운대해변로 264', kind: 'LANDMARK', lat: 35.159, lng: 129.162 };
  api.db.prepare('INSERT INTO sample_catalog VALUES (?, ?)').run('places', JSON.stringify([place,
    { ...place, id: 'unverified', locationVerified: false }, { ...place, id: 'sentinel', lat: 0, lng: 0 }]));
  await command(owner, 'publish', club);
  await command(member, 'join', { revision: 1, joinMode: 'DIRECT', nickname: 'member' });
  const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await command(owner, 'create-appointment', { id: aid, title: '지도 공유 약속', kind: 'MEETUP', date, meetingPoint: '정하기 전' });

  const currentLocation = { kind: 'CURRENT', name: '현재 위치', lat: 37.57935, lng: 126.97712 };
  const currentId = randomUUID();
  await command(outsider, 'send', { id: randomUUID(), sharedLocation: currentLocation }, 403);
  for (const invalid of [{ ...currentLocation, lat: 94 }, { ...currentLocation, lng: '126.9' }, { ...currentLocation, lat: 0, lng: 0 },
    { ...currentLocation, placeId: place.id }, { ...currentLocation, address: '개인 주소' }, { ...currentLocation, tracker: true }]) {
    await command(member, 'send', { id: randomUUID(), sharedLocation: invalid }, 400);
  }
  await command(member, 'send', { id: randomUUID(), sharedLocation: currentLocation, stickerId: 'pebble-thanks' }, 400);
  await command(member, 'send', { id: currentId, body: '임의의 좌표 텍스트', sharedLocation: currentLocation });
  await command(member, 'send', { id: currentId, sharedLocation: currentLocation }); // safe identical retry
  await command(member, 'send', { id: currentId, sharedLocation: { ...currentLocation, lat: 37.5 } }, 409);

  const placeId = randomUUID();
  const placeLocation = { kind: 'PLACE', placeId: place.id, name: '위조 명칭', address: '위조 주소', lat: 1, lng: 1 };
  await command(member, 'send', { id: randomUUID(), activityId: aid, sharedLocation: { ...placeLocation, placeId: 'unregistered' } }, 403);
  for (const placeId of ['unverified','sentinel']) await command(member, 'send', { id: randomUUID(), activityId: aid, sharedLocation: { ...placeLocation, placeId } }, 400);
  await command(member, 'send', { id: placeId, activityId: aid, sharedLocation: placeLocation });
  const roomMessages = (await readGroup(owner)).messages;
  assert.equal(roomMessages.length, 1);
  assert.equal(roomMessages[0].body, '현재 위치 공유');
  assert.deepEqual(roomMessages[0].sharedLocation, currentLocation);
  const appointmentMessages = (await readActivity(owner)).messages;
  assert.deepEqual(appointmentMessages.map(message => message.id), [placeId]);
  assert.equal(appointmentMessages[0].body, '장소 공유 · ' + place.name);
  assert.deepEqual(appointmentMessages[0].sharedLocation, { kind: 'PLACE', placeId: place.id, name: place.name, address: place.address, lat: place.lat, lng: place.lng });
  assert.deepEqual((await readGroup(owner)).interestPlaceIds ?? [], []);
  assert.deepEqual((await readActivity(owner)).activities[0].placeCandidateIds ?? [], []);
  assert.deepEqual((await readGroup(outsider)).messages, []);
  assert.deepEqual((await readActivity(outsider)).messages, []);
  await request('rpc/moimin_history', { p_group_id: gid, p_kind: 'messages', p_latest: true, p_limit: 1 }, outsider, 403);
  const history = (await request('rpc/moimin_history', { p_group_id: gid, p_activity_id: aid, p_kind: 'messages', p_latest: true, p_limit: 1 }, member)).body;
  assert.deepEqual(history.items[0].sharedLocation, appointmentMessages[0].sharedLocation);
  const row = api.db.prepare('SELECT author,payload FROM entries WHERE id=?').get(currentId);
  assert.equal(roomEntryDocument({ id: currentId, author: row.author, kind: 'messages', groupId: gid, activityId: '', payload: row.payload }, Date.now()), null);

  await command(outsider, 'delete-message', { id: currentId }, 403);
  await command(member, 'delete-message', { id: currentId });
  const deleted = (await readGroup(owner)).messages.find(message => message.id === currentId);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.sharedLocation, undefined);
  assert.equal(deleted.body, '');
  await command(owner, 'appointment-status', { activityId: aid, revision: (await readActivity(owner)).activities[0].revision, status: 'CANCELLED' });
  await command(member, 'send', { id: randomUUID(), activityId: aid, sharedLocation: currentLocation }, 403);
  assert.equal((await readActivity(owner)).messages[0].sharedLocation.name, place.name);
  const memberId = api.db.prepare('SELECT id FROM users WHERE email=?').get('member@example.test').id;
  await request('account/delete', { confirmed: true, password, expectedUserId: memberId }, member);
  const withdrawn = (await readActivity(owner)).messages.find(message => message.id === placeId);
  assert.equal(withdrawn.deleted, true);
  assert.equal(withdrawn.sharedLocation, undefined);
  assert.equal(JSON.parse(api.db.prepare('SELECT payload FROM entries WHERE id=?').get(placeId).payload).sharedLocation, undefined);
});

test('local members share place lists, appointments, waitlists and repeated occurrences', async t => {
  const { api, request, session } = await fixture(t);
  const owner = await session('owner');
  const member = await session('member');
  const other = await session('other');
  const gid = 'travel-club', aid = 'shared-trip';
  const club = {
    revision: 0, name: '주말 여행 모임', region: '부산', kind: 'HOBBY', introduction: '우리 여행을 함께 계획해요.',
    cover: '', publicActivities: [],
    discovery: { topics: ['TRAVEL'], district: '', style: 'DESTINATION', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'DIRECT' },
  };
  const command = async (cookie, action, data, status = 200, groupId = gid) => {
    await request('rpc/moimin_workspace_command', { p_group_id: groupId, p_action: action, p_data: data }, cookie, status);
  };
  const readGroup = async cookie => (await request('rpc/moimin_group_feed', { p_group_id: gid }, cookie)).body[0];
  const readActivity = async cookie => (await request('rpc/moimin_workspace_feed',
    { p_group_id: gid, p_activity_id: aid }, cookie)).body.activities[0];

  const beach = { id: 'beach', name: '해운대 해수욕장', kind: 'LANDMARK', area: '부산 해운대구', address: '해운대해변로 264',
    lat: 35.159, lng: 129.162, image: '', description: '', duration: '30분', note: '' };
  const cafe = { ...beach, id: 'cafe', name: '바다 카페', kind: 'CAFE', lat: 35.16 };
  api.db.prepare('INSERT INTO sample_catalog VALUES (?, ?)').run('places', JSON.stringify([beach, cafe]));
  await command(owner, 'publish', club);
  await command(owner, 'publish', { ...club, name: '다른 모임' }, 200, 'other-club');
  await command(member, 'join', { revision: 1, joinMode: 'DIRECT', nickname: 'member' });
  await command(member, 'group-place', { placeId: beach.id, selected: true });
  assert.deepEqual((await readGroup(owner)).interestPlaceIds, [beach.id]);
  assert.equal((await readGroup(other)).interestPlaceIds, undefined);
  await command(other, 'group-place', { placeId: cafe.id, selected: true }, 403);
  await command(member, 'group-place', { placeId: 'unchecked-place', selected: true }, 400);
  await command(owner, 'publish', { ...club, revision: 1, interestPlaceIds: [] });
  assert.deepEqual((await readGroup(member)).interestPlaceIds, [beach.id]);

  const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await command(owner, 'create-appointment', { id: aid, title: '주말 해운대', kind: 'TRIP', date, meetingPoint: '정하기 전' });
  const place = async (cookie, type, expectedRevision, input = {}, status = 200, groupId = gid) =>
    command(cookie, 'activity-place', { activityId: aid, type, expectedRevision, ...input }, status, groupId);
  await place(other, 'ADD_CANDIDATE', 1, { placeId: beach.id }, 403);
  await place(owner, 'ADD_CANDIDATE', 1, { placeId: beach.id }, 404, 'other-club');
  await place(member, 'ADD_CANDIDATE', 1, { placeId: beach.id, groupId: 'other-club' });
  await place(member, 'ADD_CANDIDATE', 1, { placeId: beach.id });
  await place(member, 'ADD_CANDIDATE', 2, { placeId: beach.id });
  for(const account of [member,owner]){
    const workspace=(await request('rpc/moimin_workspace_feed',{p_group_id:gid,p_activity_id:aid},account)).body;
    assert.equal(workspace.messages.length,1);
    assert.equal(workspace.messages[0].roomId,'activity:'+aid);
    assert.deepEqual(workspace.messages[0].placeProposal,{name:beach.name,publicPlaceId:beach.id});
    assert.equal(workspace.messages[0].body,'장소 제안 · '+beach.name);
  }
  assert.deepEqual((await readActivity(owner)).placeCandidateIds, [beach.id]);
  assert.equal(await readActivity(other), undefined);
  await place(member, 'ADD_CANDIDATE', 1, { placeId: cafe.id }, 409);
  await place(member, 'REMOVE_CANDIDATE', 2, { placeId: beach.id }, 403);
  await place(member, 'SET_VENUE', 2, { placeId: beach.id }, 403);
  await place(owner, 'SET_VENUE', 2, { placeId: beach.id, meetingPoint: '덮어쓰기', lat: 1, lng: 1 });
  const selected = await readActivity(member);
  assert.deepEqual([selected.venuePlaceId, selected.meetingPoint, selected.lat, selected.lng, selected.title, selected.date],
    [beach.id, beach.name + ' · ' + beach.address, beach.lat, beach.lng, '주말 해운대', date]);

  await place(owner, 'ADD_STOP', 3, { placeId: beach.id });
  const firstDay = (await readActivity(member)).journey.days[0];
  await place(owner, 'ADD_STOP', 4, { placeId: cafe.id, dayId: firstDay.dayId });
  await place(owner, 'MOVE_STOP', 5, { dayId: firstDay.dayId, visitId: firstDay.places[0].visitId, direction: 1 });
  const reordered = (await readActivity(member)).journey.days[0];
  assert.deepEqual(reordered.places.map(item => item.id), [cafe.id, beach.id]);
  assert.deepEqual(reordered.blocks.map(item => item.placeId), [cafe.id, beach.id]);
  await place(owner, 'REMOVE_STOP', 6, { dayId: firstDay.dayId, visitId: reordered.places[0].visitId });
  await place(owner, 'SET_VENUE', 7);
  await command(member, 'group-place', { placeId: beach.id, selected: false });
  const final = await readActivity(member);
  assert.deepEqual(final.journey.days[0].places.map(item => item.id), [beach.id]);
  assert.deepEqual(final.placeCandidateIds, [beach.id]);
  assert.equal(final.venuePlaceId, undefined);
  assert.equal(final.lat, undefined);
  assert.deepEqual((await readGroup(owner)).interestPlaceIds, []);
  const target={dayId:firstDay.dayId,visitId:final.journey.days[0].places[0].visitId};
  await place(member,'SET_STOP_TIME',8,{...target,time:'10:45'},403);
  await place(owner,'SET_STOP_TIME',8,{...target,time:'25:00'},400);
  await place(owner,'SET_STOP_TIME',8,{...target,time:'10:45'});
  const nextDate=new Date(Date.parse(date)+86400000).toISOString().slice(0,10);
  await command(owner,'edit-appointment',{activityId:aid,revision:9,title:'일요일 해운대',date:nextDate,startTime:'09:30'});
  const modified=await readActivity(member);
  assert.equal(modified.journey.days[0].date,nextDate);
  assert.equal(modified.journey.days[0].places[0].time,'10:45');
  await place(owner,'SET_STOP_TIME',10,{...target,time:''});
  assert.equal((await readActivity(member)).journey.days[0].places[0].time,undefined);
  await command(owner, 'appointment-status', { activityId: aid, revision: 11, status: 'CANCELLED' });
  await place(owner, 'ADD_STOP', 12, { placeId: cafe.id }, 403);

  const repeatSourceId = 'weekly-meeting';
  await command(owner, 'create-appointment', { id: repeatSourceId, title: '주간 산책', kind: 'MEETUP', date, capacity: 1 });
  await command(other, 'join', { revision: 2, joinMode: 'DIRECT', nickname: 'other' });
  const readWeekly = async cookie => (await request('rpc/moimin_workspace_feed',
    { p_group_id: gid, p_activity_id: repeatSourceId }, cookie)).body.activities[0];
  const data = { activityId: repeatSourceId };
  const beforeQueue = await readWeekly(member);
  await command(member, 'waitlist', { ...data, join: true });
  await command(member, 'waitlist', { ...data, join: true });
  await command(other, 'waitlist', { ...data, join: true });
  const queue = (await readWeekly(owner)).waitlist;
  assert.equal(queue.length, 2);
  assert.equal((await readWeekly(member)).revision, beforeQueue.revision+2);
  await command(owner, 'rsvp', { ...data, status: 'DECLINED' });
  await command(other, 'rsvp', { ...data, status: 'JOINED' }, 409);
  await command(other, 'rsvp', { ...data, status: 'JOINED', confirmWaitlist: true }, 409);
  await command(member, 'rsvp', { ...data, status: 'JOINED', confirmWaitlist: true });
  assert.equal((await readWeekly(owner)).participants[queue[0]], 'JOINED');
  assert.deepEqual((await readWeekly(owner)).waitlist, [queue[1]]);
  await command(other, 'leave', {});
  assert.deepEqual((await readWeekly(owner)).waitlist, []);

  const source = await readWeekly(owner), group = await readGroup(owner);
  const state = { groups: [{ ...group, memberIds: group.members.map(person => person.id), managerIds: [] }],
    activities: [source], members: group.members };
  const preview = previewActivityRepeats(state, group.ownerId, gid, repeatSourceId, { count: 2, intervalDays: 7 });
  await command(member, 'repeat-appointment', { ...data, preview }, 400);
  await command(owner, 'repeat-appointment', { ...data, preview: { ...preview, sourceRevision: source.revision - 1 } }, 409);
  await command(owner, 'repeat-appointment', { ...data, preview });
  await command(owner, 'repeat-appointment', { ...data, preview });
  const feed = (await request('rpc/moimin_workspace_feed', { p_group_id: gid }, member)).body.activities;
  const occurrences = feed.filter(item => item.repeat?.seriesId === preview.seriesId).sort((a, b) => a.repeat.index-b.repeat.index);
  assert.deepEqual(occurrences.map(item => item.date), preview.dates.map(item => item.date));
  assert.ok(occurrences.every(item => item.repeat.sourceActivityId===repeatSourceId && !Object.keys(item.participants).length));
});

test('private groups are persisted and single-use invitations never accept a different scope or member', async t => {
  const { api, request, session } = await fixture(t);
  const owner = await session('owner');
  const friend = await session('friend');
  const third = await session('third');
  const gid = 'private-family';
  const aid = 'family-meal';
  const spec = { revision: 0, name: '우리 가족', kind: 'FAMILY', region: '', introduction: '',
    discovery: { topics: [], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' } };
  const command = async (session, action, data, status = 200, groupId = gid) =>
    (await request('rpc/moimin_group_command', { p_group_id: groupId, p_action: action, p_data: data }, session, status)).body;
  const group = async session => (await request('rpc/moimin_group_feed', { p_group_id: gid }, session)).body[0];
  const preview = async (session, token, status = 200, groupId = gid) =>
    (await request('rpc/moimin_group_invite', { p_group_id: groupId, p_token: token }, session, status)).body;
  await command(owner, 'create-group', spec);
  await command(owner, 'create-group', spec);
  assert.equal((await group(owner)).revision, 1);
  assert.equal((await group(owner)).published, false);
  assert.equal((await group(owner)).discovery.recruitment, 'PAUSED');
  assert.equal(await group(friend), undefined);
  await command(friend, 'join', { revision: 1, joinMode: 'APPROVAL' }, 403);
  await command(owner, 'create-group', { ...spec, name: '다른 가족' }, 409);
  await command(friend, 'edit-group', { ...spec, revision: 1 }, 403);
  await command(owner, 'edit-group', { ...spec, revision: 1, name: '가족과 친구' });
  assert.equal((await group(owner)).name, '가족과 친구');
  await command(owner, 'edit-group', { ...spec, revision: 1 }, 409);
  await command(owner, 'create-group', spec, 200, 'unrelated-private-group');
  await command(owner, 'create-appointment', {
    id: aid, title: '가족 저녁', date: new Date(Date.now()+86400000).toISOString().slice(0,10),
  });

  const old = randomBytes(32).toString('hex');
  const token = randomBytes(32).toString('hex');
  const activityToken = randomBytes(32).toString('hex');
  await command(friend, 'create-invite', { token }, 403);
  await command(owner, 'create-invite', { token: old });
  await command(owner, 'create-invite', { token });
  await command(owner, 'create-invite', { token: activityToken, activityId: aid });
  assert.equal(api.db.prepare('SELECT count(*) AS count FROM group_invites').get().count, 2);
  assert.notEqual(api.db.prepare("SELECT digest FROM group_invites WHERE aid=''").get().digest, token);
  await preview(friend, old, 404);
  await preview('', token, 401);
  await preview(friend, token, 404, 'unrelated-private-group');
  const offered = await preview(friend, token);
  assert.equal(offered.owner, false);
  assert.equal(offered.name, '가족과 친구');
  assert.ok(Date.parse(offered.expiresAt)>Date.now());
  assert.equal(offered.activityId, undefined);
  await command(friend, 'accept-invite', { token });
  await command(friend, 'accept-invite', { token });
  assert.equal((await preview(friend, token)).alreadyMember, true);
  await command(third, 'accept-invite', { token }, 404);
  assert.equal(await group(third), undefined);
  assert.equal((await preview(third, activityToken)).activityId, aid);
  await command(third, 'accept-invite', { token: activityToken });
  const participants = (await request('rpc/moimin_workspace_feed', { p_group_id: gid, p_activity_id: aid }, third)).body.activities[0].participants;
  assert.equal(Object.keys(participants).length, 1);
  await command(owner, 'revoke-invite', { token: activityToken });
  await preview(third, activityToken, 404);

  const friendId = (await group(owner)).members.find(member => member.name==='friend').id;
  await command(owner, 'block', { userId: friendId });
  const fresh = randomBytes(32).toString('hex');
  await command(owner, 'create-invite', { token: fresh });
  await command(friend, 'accept-invite', { token: fresh }, 403);
  assert.equal(await group(friend), undefined);
  api.db.prepare("UPDATE group_invites SET expires=0 WHERE gid=? AND aid=''").run(gid);
  await preview(third, fresh, 404);
});

test('optional answers on a public approval request are visible only to the applicant and owner', async t => {
  const { request, session } = await fixture(t);
  const [owner, applicant, observer] = await Promise.all(['owner', 'applicant', 'observer'].map(session));
  const gid = 'answer-club';
  const questions = [{ id: 'interest', label: '함께할 활동을 알려주세요' }];
  const command = (cookie, action, data, status = 200) =>
    request('rpc/moimin_group_command', { p_group_id: gid, p_action: action, p_data: data }, cookie, status);
  const read = async cookie => (await request('rpc/moimin_group_feed', { p_group_id: gid }, cookie)).body[0];
  await command(owner, 'publish', {
    revision: 0, name: '주말 취미', kind: 'HOBBY', region: '서울', introduction: '주말에 모이는 모임입니다.',
    discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' },
    joinFields: { questions, welcome: '', availableTimes: [] }, publicActivities: [],
  });
  assert.deepEqual((await read(observer)).joinFields.questions, questions);
  const joinProfile = { nickname: '독서친구', introduction: '토요일에 주로 와요.', rulesAccepted: true, availableTimes: ['WEEKEND_DAY'],
    answers: [{ questionId: 'interest', answer: '동네 책방을 함께 찾아요.' }] };
  await command(applicant, 'join', { revision: 1, joinMode: 'APPROVAL', joinProfile: { ...joinProfile, rulesAccepted: false } }, 400);
  await command(applicant, 'join', { revision: 1, joinMode: 'APPROVAL', joinProfile });
  assert.deepEqual((await read(observer)).applications, []);
  const [mine] = (await read(applicant)).applications;
  const [received] = (await read(owner)).applications;
  assert.deepEqual(mine, received);
  assert.deepEqual(received.joinProfile.answers, [{ ...joinProfile.answers[0], question: questions[0].label }]);
  await command(owner, 'approve', { userId: received.userId });
  assert.equal((await read(owner)).applications[0].status, 'APPROVED');
  assert.equal((await read(owner)).applications[0].joinProfile.answers[0].answer, joinProfile.answers[0].answer);
});


test('shared polls and tasks follow their exact room, changes and member permissions', async t => {
  const { api, request, session, password } = await fixture(t);
  const owner = await session('tool-owner'), member = await session('tool-member'), visitor = await session('tool-visitor');
  const gid = 'workspace-tools-club', aid = 'workspace-tools-activity';
  const ownerId = api.db.prepare("SELECT id FROM users WHERE email='tool-owner@example.test'").get().id;
  const memberId = api.db.prepare("SELECT id FROM users WHERE email='tool-member@example.test'").get().id;
  const date = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const command = (cookie, action, data, status) => request('rpc/moimin_workspace_command',
    { p_group_id: gid, p_action: action, p_data: data }, cookie, status);
  const feed = async (cookie, groupId, activityId) => (await request('rpc/moimin_workspace_feed',
    { p_group_id: groupId, p_activity_id: activityId }, cookie)).body;
  await command(owner, 'publish', { name: '공유 도구 테스트 모임', kind:'HOBBY', region:'서울', introduction:'투표하고 준비할 일을 나눠요.',
    cover:'', revision:0, publicActivities:[], discovery:{ topics:['TRAVEL'],district:'',style:'DESTINATION',recruitment:'OPEN',
      welcome:'',joinGuide:'',joinMode:'DIRECT' } });
  await command(member, 'join', { revision:1, joinMode:'DIRECT', nickname:'동료' });
  await command(owner, 'create-appointment', { id:aid,title:'주말 약속',date:date(2),startTime:'11:00' });
  await command(member, 'rsvp', { activityId:aid,status:'JOINED' });

  const sharedTask = { id:randomUUID(),messageId:randomUUID(),activityId:aid,title:'카메라 챙기기',assigneeId:memberId,dueDate:date(1) };
  const controller = new AbortController();
  const origin = 'http://127.0.0.1:' + api.server.address().port;
  const stream = await fetch(origin + '/api/events?' + new URLSearchParams({actorId:memberId,groupId:gid,activityId:aid}),
    { headers:{ Cookie:member }, signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]) });
  assert.equal(stream.status,200);
  const reader = stream.body.getReader();
  try {
    await reader.read();
    await command(owner,'create-task',sharedTask);
    const event = new TextDecoder().decode((await reader.read()).value);
    assert.match(event, /"kind":"create-task"/);
    assert.match(event, /"activityId":"workspace-tools-activity"/);
  } finally { controller.abort(); }

  await command(owner,'create-task',sharedTask);
  await command(member,'create-task',{...sharedTask,id:randomUUID(),messageId:randomUUID(),assigneeId:ownerId},403);
  await command(visitor,'task-completion',{id:sharedTask.id,activityId:aid,completed:true},403);
  await command(member,'task-completion',{id:sharedTask.id,completed:true},404);
  await command(member,'task-completion',{id:sharedTask.id,activityId:aid,completed:true});
  await command(member,'task-completion',{id:sharedTask.id,activityId:aid,completed:true});
  assert.equal((await feed(owner,gid,aid)).tasks[0].completed,true);
  assert.equal((await feed(member)).tasks[0].id,sharedTask.id);
  assert.deepEqual((await feed(owner)).tasks ?? [],[]);
  assert.deepEqual((await feed(member,gid)).tasks ?? [],[]);

  const groupPoll = { id:randomUUID(),messageId:randomUUID(),input:{question:'모임에서 함께 정할 간식은?',options:[{label:'떡'},{label:'쿠키'}]} };
  await command(member,'create-poll',groupPoll);
  assert.equal((await feed(owner,gid)).polls[0].id,groupPoll.id);
  const nativeGroup = await request('rpc/moimin_group_feed',{ p_group_id:gid,p_room_tools:true },owner);
  assert.equal(nativeGroup.body[0].roomTools.polls[0].id,groupPoll.id);
  const publicGroup = await request('rpc/moimin_group_feed',{ p_group_id:gid,p_room_tools:true },visitor);
  assert.equal(publicGroup.body[0].roomTools,undefined);
  await command(owner,'close-poll',{id:groupPoll.id});
  const poll = {id:randomUUID(),messageId:randomUUID(),activityId:aid,input:{question:'언제 만날까요?',kind:'DATE',
    options:[{date:date(4),time:'14:30'},{date:date(5),time:'12:00'}],multiple:true,anonymous:true}};
  await command(owner,'create-poll',poll);
  await command(member,'edit-poll',{...poll,revision:1,input:{...poll.input,question:'제목 바꾸기'}},403);
  await command(owner,'edit-poll',{...poll,revision:1,input:{...poll.input,question:'여유로운 주말은 언제인가요?'}});
  const [first,second] = (await feed(member,gid,aid)).polls[0].options;
  await command(visitor,'vote-poll',{id:poll.id,activityId:aid,optionId:first.id,selected:true},403);
  await command(member,'vote-poll',{id:poll.id,activityId:aid,optionId:first.id,selected:true});
  await command(member,'vote-poll',{id:poll.id,activityId:aid,optionId:first.id,selected:true});
  await command(owner,'vote-poll',{id:poll.id,activityId:aid,optionId:first.id,selected:true});
  await command(owner,'vote-poll',{id:poll.id,activityId:aid,optionId:second.id,selected:true});
  const afterVotes = (await feed(owner,gid,aid)).polls[0];
  assert.equal(afterVotes.participantCount,2);
  assert.deepEqual(afterVotes.options.map(option=>option.voteCount),[2,1]);
  assert.deepEqual(afterVotes.options.map(option=>option.voterIds),[[ownerId],[ownerId]]);
  const memberView = (await feed(member,gid,aid)).polls[0];
  assert.deepEqual(memberView.options.map(option=>option.voterIds),[[memberId],[]]);
  assert.deepEqual((await feed(visitor,gid,aid)).polls ?? [],[]);
  assert.deepEqual((await feed(visitor,gid,aid)).tasks ?? [],[]);
  await command(member,'close-poll',{id:poll.id,activityId:aid},403);
  await command(owner,'close-poll',{id:poll.id,activityId:aid});
  await command(member,'vote-poll',{id:poll.id,activityId:aid,optionId:null},403);
  await command(owner,'confirm-poll',{id:poll.id,activityId:aid,optionId:first.id});
  const confirmed = await feed(owner,gid,aid);
  const review = { id:poll.id,activityId:aid,optionId:first.id,activityRevision:confirmed.activities[0].revision,pollRevision:confirmed.polls[0].revision,
    after:{date:first.date,endDate:'',startTime:first.time,meetingPoint:''} };
  await command(member,'apply-poll',review,403);
  await command(owner,'apply-poll',{...review,activityRevision:0},409);
  await command(owner,'apply-poll',review);
  const updated = await feed(member,gid,aid);
  assert.equal(updated.activities[0].date,first.date);
  assert.equal(updated.activities[0].startTime,first.time);
  assert.equal(updated.activities[0].participants[memberId],'JOINED');
  assert.deepEqual(updated.messages.map(message=>message.entity),[{type:'TASK',id:sharedTask.id},{type:'POLL',id:poll.id}]);
  await command(owner,'appointment-status',{activityId:aid,revision:updated.activities[0].revision,status:'CANCELLED'});
  await command(owner,'task-completion',{id:sharedTask.id,activityId:aid,completed:false},403);
  await command(owner,'create-poll',{...poll,id:randomUUID(),messageId:randomUUID()},403);
  assert.equal((await feed(member,gid,aid)).tasks[0].completed,true);
  await request('account/delete',{confirmed:true,password,expectedUserId:memberId},member);
  assert.equal((await feed(owner,gid)).polls,undefined);
  const retained = await feed(owner,gid,aid);
  assert.equal(retained.tasks[0].assigneeId,undefined);
  assert.deepEqual(retained.polls[0].options.map(option=>option.voteCount),[1,1]);
  assert.equal(api.db.prepare('SELECT original FROM workspace_tools WHERE id=?').get(sharedTask.id).original.includes(memberId),false);
});
