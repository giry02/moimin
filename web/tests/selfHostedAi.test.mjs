import { listenLoopback } from './helpers/listen-loopback.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalApi } from '../server/local/server.mjs';

const samplePlace = {
  id: 'public-place', name: '부산 도서관', area: '부산', address: '부산 중앙로', kind: 'LANDMARK',
  image: 'media/catalog/places/library.jpg', description: '공개 장소 설명', tags: ['독서'],
};
const browserOrigin = 'http://127.0.0.1:5217';
const runtimeUrl = 'https://model.example.test/v1/chat/completions';
const groupId = 'review-room';
const password = 'LocalBackend-' + randomUUID();
const placeSearch = { schemaVersion: 1, requestId: 'places', feature: 'PLACE_SEARCH',
  prompt: '부산에서 책 읽을 장소', region: '부산', eligiblePlaceIds: ['public-place'] };

async function fixture(t, ai) {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-ai-'));
  const publicCatalogFile = join(directory, 'seed.json');
  writeFileSync(publicCatalogFile, JSON.stringify({
    places: [samplePlace, { ...samplePlace, id: 'private', personal: true }],
    groups: [{ name: 'Do not seed this group' }], members: [{ email: 'not-imported@example.test' }],
  }));
  const api = createLocalApi({ directory, origin: browserOrigin, publicCatalogFile, ai });
  await listenLoopback(api.server);
  t.after(async () => { await api.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + api.server.address().port;
  function call(path, data, cookie, headers = {}) {
    return fetch(base + '/api/' + path, {
      method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined,
      headers: { Origin: browserOrigin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog',
        ...(cookie ? { Cookie: cookie } : {}), ...headers },
    });
  }
  async function account(name) {
    const email = name + '@example.test';
    const user = await api.auth.provision({ email, displayName: name, password });
    const login = await call('account/email/sign-in', { email, password });
    assert.equal(login.status, 200);
    return { ...user, cookie: login.headers.get('set-cookie').split(';')[0] };
  }
  async function command(user, action, data) {
    const result = await call('rpc/moimin_group_command', { p_group_id: groupId, p_action: action, p_data: data }, user.cookie);
    assert.equal(result.status, 200, await result.text());
  }
  return { ...api, call, account, command };
}

test('clean deployment loads only public places and reports unavailable AI without contacting a provider', async t => {
  const { db, call, account } = await fixture(t, { modelUrl: '' });
  const placeResponse = await call('catalog/places');
  const [place] = await placeResponse.json();
  assert.equal(place.image, '/media/catalog/places/library.jpg');
  assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM clubs').get().count, 0);
  assert.equal(JSON.parse(db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get().payload).length, 1);
  const user = await account('new-owner');
  const result = await call('planning-ai', placeSearch, user.cookie);
  assert.equal(result.status, 503);
  assert.equal((await result.json()).code, 'AI_NOT_CONFIGURED');
});

test('model generation is account gated and chat text and membership are verified against persistent records', async t => {
  const calls = [];
  const gateway = await fixture(t, {
    modelUrl: runtimeUrl, enableChat: true, fetchImpl: async (url, init) => {
      assert.equal(url, runtimeUrl);
      const request = JSON.parse(init.body);
      const text = JSON.parse(request.messages[1].content);
      calls.push(text);
      const output = request.response_format.json_schema.name === 'chat_summary'
        ? { title: '모임 준비', sections: [{ kind: 'TIME_PLACE', items: [{ text: '서면역에서 만나요.', refs: [1], speaker: '', volunteered: false }] }] }
        : { refs: [1] };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
    },
  });
  const { call, account, command } = gateway;
  const owner = await account('owner'), outsider = await account('outsider');
  assert.equal((await call('planning-ai', placeSearch)).status, 401);
  assert.equal((await call('planning-ai', placeSearch, owner.cookie, { Origin: 'https://other.example.test' })).status, 403);
  const generated = await call('planning-ai', placeSearch, owner.cookie);
  assert.equal(generated.status, 200);
  assert.deepEqual((await generated.json()).result.placeIds, ['public-place']);
  await command(owner, 'publish', { revision: 0, name: '책 읽는 모임', kind: 'HOBBY', region: '부산', introduction: '책을 읽어요',
    publicActivities: [], cover: '', discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN',
      welcome: '', joinGuide: '', joinMode: 'APPROVAL' } });
  const modelSearch = { schemaVersion: 1, requestId: 'public-groups', feature: 'GROUP_SEARCH', prompt: '부산에서 책 모임',
    candidates: [{ id: groupId, name: '클라이언트의 임시 이름', region: '제주', topics: ['BOOK'] }] };
  const ranked = await call('planning-ai', modelSearch, owner.cookie);
  assert.equal(ranked.status, 200, await ranked.clone().text());
  assert.equal(calls[1].groups[0].name, '책 읽는 모임');
  assert.doesNotMatch(JSON.stringify(calls[1]), /임시 이름/);
  const id = randomUUID();
  await command(owner, 'send', { id, body: '서면역에서 만나요.' });
  const [group] = await (await call('rpc/moimin_group_feed', { p_group_id: groupId }, owner.cookie)).json();
  const { authorId, body, createdAt, roomId } = group.messages[0];
  const draft = { schemaVersion: 1, requestId: 'summarize', feature: 'CHAT_SUMMARY',
    scope: { userId: owner.id, groupId, roomId },
    payload: { purpose: 'KEY_POINTS', filters: { scope: 'latest' }, cutoff: new Date().toISOString(), sources: [{ id, authorId, body, createdAt, roomId }] } };
  const unauthorized = { ...draft, scope: { ...draft.scope, userId: outsider.id } };
  assert.equal((await call('chat-ai', unauthorized, outsider.cookie)).status, 403);
  const forgedText = structuredClone(draft);
  forgedText.payload.sources[0].body = '등록하지 않은 문장';
  assert.equal((await call('chat-ai', forgedText, owner.cookie)).status, 409);
  assert.equal(calls.length, 2);
  const summary = await call('chat-ai', draft, owner.cookie);
  assert.equal(summary.status, 200, await summary.clone().text());
  const result = await summary.json();
  assert.equal(result.output.sections[0].items[0].sourceIds[0], id);
  assert.equal(calls[2].sources[0].body, body);
  assert.doesNotMatch(JSON.stringify(calls[2]), new RegExp(owner.id));
});
