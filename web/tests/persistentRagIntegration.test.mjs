import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { createSemanticKnowledge } from '../server/local/semantic-knowledge.mjs';
import { venueReviewDocument, venueMenuDocument } from '../server/local/venue-knowledge.mjs';

const origin = 'http://127.0.0.1:5217';
const groupId = 'persistent-rag-a', otherGroupId = 'persistent-rag-b';
const group = { name: '벡터 검색 검수', kind: 'HOBBY', region: '부산', introduction: '검수 자료', revision: 0,
  cover: '', publicActivities: [], discovery: { topics: ['CULTURE'], district: '', style: 'NEIGHBORHOOD',
    recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' } };
const question = '바닷가에서 사진 찍고 싶어요';
const related = '해안 풍경을 카메라로 담는 산책';
const unrelated = '독립 영화 보고 감상 나누기';
const reviewNote = '검색 색인에 포함하지 않을 테스트 메모';

test('persisted vectors follow live API permissions, source changes, and restart across room and venue recommendations', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-persistent-rag-'));
  const publicCatalogFile = join(directory, 'catalog.json');
  writeFileSync(publicCatalogFile, JSON.stringify({ places: [
    { id: 'restaurant', name: '부산 단체 식당', area: '부산 해운대구', address: '부산 해운대구', kind: 'FOOD',
      image: '', description: '해운대 모임 음식점', tags: ['한식'] },
  ] }));
  let api;
  const start = async () => {
    api = createLocalApi({ directory, origin, publicCatalogFile, ai: { modelUrl: '' }, semanticKnowledge: createSemanticKnowledge() });
    await listenLoopback(api.server);
  };
  const stop = async () => {
    if (api) await api.close();
    api = undefined;
  };
  t.after(async () => {
    await stop();
    if (resolve(directory).startsWith(resolve(tmpdir()) + sep + 'moimin-persistent-rag-')) rmSync(directory, { recursive: true, force: true });
  });
  await start();
  const password = 'PersistentLocal-' + randomUUID();
  async function post(path, body, user) {
    return fetch('http://127.0.0.1:' + api.server.address().port + '/api/' + path, {
      method: 'POST', body: JSON.stringify(body), headers: { Origin: origin, 'Content-Type': 'application/json',
        'X-Requested-With': 'Spotlog', ...(user && { Cookie: user.cookie }) },
    });
  }
  async function login(user) {
    const login = await post('account/email/sign-in', { email: user.email, password });
    assert.equal(login.status, 200);
    user.cookie = login.headers.get('set-cookie').split(';')[0];
  }
  async function account(name) {
    const email = name + '@example.test';
    const user = { ...(await api.auth.provision({ email, password, displayName: name })), email };
    await login(user);
    return user;
  }
  async function command(user, action, data, gid = groupId) {
    const response = await post('rpc/moimin_group_command', { p_group_id: gid, p_action: action, p_data: data }, user);
    assert.equal(response.status, 200, await response.clone().text());
  }
  async function message(user, body, activityId, gid = groupId) {
    const id = randomUUID();
    await command(user, 'send', { id, body, ...(activityId && { activityId }) }, gid);
    return id;
  }
  function retrieve(user, activityId = 'current') {
    return post('room-knowledge', { groupId, activityId, question, mode: 'retrieve' }, user);
  }
  async function readRoom(user) {
    const response = await retrieve(user);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  async function venue(user, gid = groupId) {
    const response = await post('rag/places/recommend', { groupId: gid, region: '부산', kind: 'FOOD',
      question: '회식 음식점 추천', candidateIds: ['restaurant'] }, user);
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json();
    assert.equal(result.candidates.length, 1);
    return result.candidates[0];
  }
  const vector = (kind, id, gid = groupId, aid = 'current') => api.db.prepare(
    'SELECT content_hash,vector_hash,indexed_at FROM rag_vector_documents WHERE kind=? AND source_id=? AND group_id=? AND activity_id=?',
  ).get(kind, id, gid, aid);
  const owner = await account('owner'), member = await account('member'), outsider = await account('outsider');
  await command(owner, 'publish', group);
  await command(member, 'join', { revision: 1, joinMode: 'APPROVAL', nickname: '검수 회원' });
  assert.equal((await retrieve(member)).status, 403);
  await command(owner, 'approve', { userId: member.id });
  await command(owner, 'unpublish', { revision: 1 });
  await command(outsider, 'publish', group, otherGroupId);
  await command(owner, 'create-appointment', { id: 'current', title: '저녁 회의', kind: 'MEETUP' });
  await command(owner, 'create-appointment', { id: 'elsewhere', title: '다른 회의', kind: 'MEETUP' });
  const exact = await message(owner, related, 'current');
  const lexical = await message(owner, question, 'current');
  const otherActivity = await message(owner, related, 'elsewhere');
  const otherGroup = await message(outsider, related, '', otherGroupId);
  assert.ok(vector('message', exact), 'new message is indexed after its write');
  assert.ok(vector('message', otherActivity, groupId, 'elsewhere'));
  assert.ok(vector('message', otherGroup, otherGroupId, ''));
  assert.ok(vector('appointment', 'current'), 'new appointment is indexed after its write');
  const first = await readRoom(member);
  assert.equal(first.evidence[0].id, lexical);
  assert.equal(first.evidence.find(item => item.id === exact)?.match, 'semantic');
  assert.ok(first.evidence.every(item => ![otherActivity, otherGroup].includes(item.id) && item.activityId === 'current'));
  assert.equal((await retrieve(outsider)).status, 403);

  const scope = { groupId, activityId: 'current', placeId: 'restaurant' };
  const feedback = { rating: 5, recommended: true, note: reviewNote, purposes: ['TEAM_DINNER'], experienceTags: ['QUIET'] };
  async function assessment(input) {
    const response = await post('rag/assessment', { ...input, scope }, owner);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const review = (await assessment({ action: 'SAVE_FEEDBACK', input: feedback })).ownReview;
  const menu = (await assessment({ action: 'SAVE_MENU', input: { name: '삼겹살', priceText: '1인당 35,000원',
    note: reviewNote, checkedOn: new Date().toISOString().slice(0, 10) } })).menus[0];
  assert.ok(vector('venue-review', review.id));
  assert.ok(vector('venue-menu', menu.id));
  assert.doesNotMatch(venueReviewDocument(review).text, new RegExp(reviewNote));
  assert.doesNotMatch(venueMenuDocument(menu).text, new RegExp(reviewNote));
  const candidate = await venue(member);
  assert.equal(candidate.rating.count, 1);
  assert.equal(candidate.menuPrice.amount, 35000);
  assert.ok(candidate.semanticSimilarity > 0);
  assert.ok(vector('place', 'restaurant', '', ''), 'place catalogue has a reusable vector');
  const outsiderVenue = await venue(outsider, otherGroupId);
  assert.equal(outsiderVenue.rating.count, 0);
  assert.equal(outsiderVenue.menuPrice, null);
  assert.doesNotMatch(JSON.stringify(outsiderVenue.evidence), /삼겹살|35,000원|테스트 메모/u);
  const beforeRestart = {
    message: vector('message', exact), place: vector('place', 'restaurant', '', ''),
    review: vector('venue-review', review.id), menu: vector('venue-menu', menu.id),
  };
  await stop();
  await start();
  await login(owner);
  await login(member);
  const baseline = api.vectorIndex.stats();
  const restored = await readRoom(member);
  const restoredVenue = await venue(member);
  assert.deepEqual(restored.evidence, first.evidence);
  assert.deepEqual(restoredVenue, candidate);
  const warm = api.vectorIndex.stats();
  assert.equal(warm.embedded, baseline.embedded, 'warm requests never re-embed a persisted document');
  assert.ok(warm.reused > baseline.reused);
  assert.deepEqual({
    message: vector('message', exact), place: vector('place', 'restaurant', '', ''),
    review: vector('venue-review', review.id), menu: vector('venue-menu', menu.id),
  }, beforeRestart);

  // An externally edited source and ordinary UI withdrawal both invalidate
  // persisted derived data; a stale vector cannot become retrieval evidence.
  api.db.prepare("UPDATE entries SET payload=json_set(payload,'$.body',?) WHERE id=?").run(unrelated, exact);
  const updated = await readRoom(member);
  assert.ok(updated.evidence.every(item => item.id !== exact));
  assert.notEqual(vector('message', exact).content_hash, beforeRestart.message.content_hash);
  await command(owner, 'delete-message', { id: exact, activityId: 'current' });
  assert.equal(vector('message', exact), undefined);
  assert.ok((await readRoom(member)).evidence.every(item => item.id !== exact));
  const edited = (await assessment({ action: 'SAVE_FEEDBACK', input: {
    ...feedback, expectedRevision: review.revision, purposes: ['FAMILY'], experienceTags: ['PARKING'],
  } })).ownReview;
  assert.notEqual(vector('venue-review', review.id).content_hash, beforeRestart.review.content_hash);
  await assessment({ action: 'WITHDRAW_FEEDBACK', expectedRevision: edited.revision });
  await assessment({ action: 'WITHDRAW_MENU', menuId: menu.id, expectedRevision: menu.revision });
  assert.equal(vector('venue-review', review.id), undefined);
  assert.equal(vector('venue-menu', menu.id), undefined);
  assert.equal((await venue(member)).rating.count, 0);
  await command(owner, 'block', { userId: member.id });
  assert.equal((await retrieve(member)).status, 403);
  assert.equal((await post('rag/places/recommend', { groupId, question: '회식 음식점 추천' }, member)).status, 403);
});
