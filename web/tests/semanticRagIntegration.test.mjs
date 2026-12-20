import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { createSemanticKnowledge } from '../server/local/semantic-knowledge.mjs';
import { createVenueKnowledge } from '../server/local/venue-knowledge.mjs';

const origin = 'http://127.0.0.1:5217';
const groupId = 'semantic-local-private';
const group = { name: '의미 검색 검수', kind: 'HOBBY', region: '부산', introduction: '검수 자료', revision: 0,
  cover: '', publicActivities: [], discovery: { topics: ['CULTURE'], district: '', style: 'NEIGHBORHOOD',
    recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' } };
const question = '바닷가에서 사진 찍고 싶어요';
const related = '해안 풍경을 카메라로 담는 산책';
const unrelated = '독립 영화 보고 감상 나누기';
const semantic = createSemanticKnowledge();

test('real local API uses semantic paraphrases without reading a different room, pending member or deleted record', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-local-semantic-'));
  const publicCatalogFile = join(directory, 'catalog.json');
  writeFileSync(publicCatalogFile, JSON.stringify({ places: [{ id: 'library', name: '도서관', area: '부산', address: '부산', kind: 'LANDMARK', image: '', description: '공개 장소 설명', tags: ['독서'] }] }));
  const api = createLocalApi({ directory, origin, publicCatalogFile, ai: { modelUrl: '' }, semanticKnowledge: semantic });
  await listenLoopback(api.server);
  t.after(async () => { await api.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + api.server.address().port + '/api/';
  const password = 'SemanticLocal-' + randomUUID();
  async function post(path, body, user) {
    return fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers: {
      Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', ...(user && { Cookie: user.cookie }),
    } });
  }
  async function account(name) {
    const email = name + '@example.test';
    const result = await api.auth.provision({ email, password, displayName: name });
    const login = await post('account/email/sign-in', { email, password });
    assert.equal(login.status, 200);
    return { ...result, cookie: login.headers.get('set-cookie').split(';')[0] };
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
  function retrieve(user, activityId) {
    return post('room-knowledge', { groupId, activityId, question, mode: 'retrieve' }, user);
  }
  const owner = await account('owner'), member = await account('member'), outsider = await account('outsider');
  await command(owner, 'publish', group);
  await command(member, 'join', { revision: 1, joinMode: 'APPROVAL', nickname: '검수 회원' });
  assert.equal((await retrieve(member, 'current')).status, 403);
  await command(owner, 'approve', { userId: member.id });
  await command(owner, 'unpublish', { revision: 1 });
  await command(outsider, 'publish', group, 'semantic-outside');
  await command(owner, 'create-appointment', { id: 'current', title: '저녁 회의', kind: 'MEETUP' });
  await command(owner, 'create-appointment', { id: 'elsewhere', title: '다른 회의', kind: 'MEETUP' });
  const exact = await message(owner, related, 'current');
  const lexical = await message(owner, '바닷가에서 사진 찍고 싶어요', 'current');
  const noise = await message(owner, unrelated, 'current');
  const inGroup = await message(owner, related, '');
  const otherActivity = await message(owner, related, 'elsewhere');
  const otherGroup = await message(outsider, related, '', 'semantic-outside');
  const removed = await message(owner, related, 'current');
  await command(owner, 'delete-message', { id: removed, activityId: 'current' });
  const elapsed = await message(owner, related, 'current');
  api.db.prepare("UPDATE entries SET payload=json_set(payload,'$.createdAt',?) WHERE id=?").run(new Date(Date.now() - 31 * 86_400_000).toISOString(), elapsed);
  assert.equal((await retrieve(outsider, 'current')).status, 403);
  assert.equal((await retrieve(member, 'missing')).status, 403);
  const response = await retrieve(member, 'current');
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.equal(result.mode, 'retrieval');
  assert.equal(result.evidence[0].id, lexical, 'direct keyword evidence remains first');
  const semanticEvidence = result.evidence.find(item => item.id === exact);
  assert.ok(semanticEvidence);
  assert.equal(semanticEvidence.match, 'semantic');
  assert.equal(semanticEvidence.excerpt, related);
  assert.ok(result.evidence.every(item => ![noise, inGroup, otherActivity, otherGroup, removed, elapsed].includes(item.id)));
  assert.ok(result.evidence.every(item => item.groupId === groupId && item.activityId === 'current' && item.roomId === 'activity:current'));
  await command(owner, 'block', { userId: member.id });
  assert.equal((await retrieve(member, 'current')).status, 403, 'no reusable semantic result after membership is revoked');
});

test('venue vector similarity only breaks factual-score ties for authorized matching places', () => {
  const venue = (id, name, description, area = '부산 해운대구', kind = 'LANDMARK') => ({ id, name, description, kind, area,
    address: area, tags: [], image: '', source: 'CURATED' });
  const shore = venue('shore', '해안 산책로', related);
  const movie = venue('movie', '영화 모임 장소', unrelated);
  const otherRegion = venue('other-region', '해안 사진 명소', question, '서울 강남구');
  const otherKind = venue('other-kind', '바닷가 사진 카페', question, '부산 해운대구', 'CAFE');
  const scopes = [];
  const venueEvidence = { forRanking(uid, scope) {
    scopes.push({ uid, ...scope });
    if (uid !== 'approved' || scope.groupId !== 'my-group') throw Object.assign(new Error('Room forbidden'), { status: 403 });
    return { places: [movie, shore, otherRegion, otherKind], reviews: [], menus: [], postRatings: [] };
  } };
  const request = { groupId: 'my-group', question, region: '부산', kind: 'LANDMARK' };
  const result = createVenueKnowledge({ venueEvidence, semanticKnowledge: semantic }).recommend('approved', request);
  const candidates = result.candidates;
  assert.deepEqual(candidates.map(item => item.placeId), ['shore', 'movie']);
  assert.equal(candidates[0].score, candidates[1].score);
  assert.equal(candidates[0].coverage, candidates[1].coverage);
  assert.ok(candidates[0].semanticSimilarity > (candidates[1].semanticSimilarity ?? 0));
  assert.deepEqual(scopes[0], { uid: 'approved', groupId: 'my-group', activityId: undefined });
  const service = createVenueKnowledge({ venueEvidence, semanticKnowledge: semantic });
  assert.deepEqual(service.recommend('approved', { ...request, candidateIds: ['movie'] }).candidates.map(item => item.placeId), ['movie']);
  assert.throws(() => service.recommend('outsider', request), error => error.status === 403);
});
