import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLocalApi } from '../server/local/server.mjs';

const origin = 'http://127.0.0.1:5217';
const key = 'test-provider-key';
const place = { id: '12345', place_name: '서면 카페', category_name: '음식점 > 카페', category_group_code: 'CE7',
  phone: '051-111-2222', road_address_name: '부산진구 중앙대로 100', address_name: '부산 부산진구 부전동 1',
  x: '129.06', y: '35.15', place_url: 'https://attacker.example.test/bad', distance: '220', rating: 5, photo: 'unverified.JPG' };
const result = (documents = [place], meta = { total_count: 53, pageable_count: 45, is_end: false }) => Response.json({ documents, meta });

async function fixture(t, { fetcher = async () => result(), apiKey = key } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-business-'));
  const publicCatalogFile = join(directory, 'catalog.json');
  writeFileSync(publicCatalogFile, JSON.stringify({ places: [{ id: 'catalog-place', name: '도서관', area: '부산', address: '중앙로', kind: 'LANDMARK', image: 'media/catalog/places/library.jpg', description: '등록 장소 테스트', tags: ['독서'] }] }));
  const api = createLocalApi({ directory, origin, key: apiKey, fetcher, publicCatalogFile });
  await new Promise(resolve => api.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await api.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + api.server.address().port;
  const call = (path, body, cookie, headers = {}) => fetch(base + '/api/' + path, { method: 'POST', body: JSON.stringify(body),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', ...(cookie && { Cookie: cookie }), ...headers } });
  async function account() {
    const email = randomUUID() + '@example.test', password = 'Business-test-' + randomUUID();
    const user = await api.auth.provision({ email, password, displayName: '검수' });
    const response = await call('account/email/sign-in', { email, password });
    assert.equal(response.status, 200);
    return { id: user.id, cookie: response.headers.get('set-cookie').split(';')[0] };
  }
  return { ...api, call, account };
}

test('Kakao keyword search authenticates, forwards bounded filters and returns only normalized real fields', async t => {
  const calls = [];
  const api = await fixture(t, { fetcher: async (url, init) => { calls.push({ url, init }); return result([place, place]); } });
  const user = await api.account();
  const input = { query: ' 서면 카페 ', category: 'CE7', page: 2, lat: 35.15, lng: 129.06, radius: 3000, sort: 'distance' };
  const response = await api.call('business/search', input, user.cookie);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(body, { source: 'KAKAO', results: [{ providerId: '12345', name: '서면 카페', category: '음식점 > 카페', categoryCode: 'CE7',
    address: '부산진구 중앙대로 100', phone: '051-111-2222', lat: 35.15, lng: 129.06, url: 'https://place.map.kakao.com/12345', distanceMeters: 220 }],
    page: 2, hasMore: true, totalCount: 53 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin, 'https://dapi.kakao.com');
  assert.equal(calls[0].url.pathname, '/v2/local/search/keyword.json');
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { query: '서면 카페', page: '2', size: '15', sort: 'distance', category_group_code: 'CE7', x: '129.06', y: '35.15', radius: '3000' });
  assert.equal(calls[0].init.headers.Authorization, 'KakaoAK ' + key);
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(api.db.prepare('SELECT requests FROM business_search_daily WHERE uid=?').get(user.id).requests, 1);
  assert.notEqual(body.results[0].url, place.place_url);
  const next = await api.call('business/search', { query: '카페', page: 3 }, user.cookie);
  const latest = await next.json();
  assert.equal(latest.hasMore, false); assert.ok(!('distanceMeters' in latest.results[0]));
});

test('Kakao search denies guests, forged actors, invalid inputs and both durable daily budgets without spending provider calls', async t => {
  let calls = 0;
  const api = await fixture(t, { fetcher: async () => { calls++; return result(); } });
  const user = await api.account();
  assert.equal((await api.call('business/search', { query: '카페' })).status, 401);
  assert.equal((await api.call('business/search', { query: '카페' }, user.cookie, { 'X-Moimin-Actor': 'other' })).status, 401);
  assert.equal((await api.call('business/search', { query: '카페' }, user.cookie, { Origin: 'https://attacker.test' })).status, 403);
  for (const body of [{ query: '' }, { query: 'x'.repeat(121) }, { query: '카페', page: 46 }, { query: '카페', category: 'bogus' },
    { query: '카페', lat: 35 }, { query: '카페', lat: 95, lng: 129 }, { query: '카페', radius: 100 }, { query: '카페', lat: 35, lng: 129, radius: 20001 },
    { query: '카페', sort: 'distance' }, { query: '카페', url: 'https://attacker.test' }]) {
    assert.equal((await api.call('business/search', body, user.cookie)).status, 400, JSON.stringify(body));
  }
  assert.equal(calls, 0);
  const day = Math.floor((Date.now() + 9 * 3600000) / 86400000);
  api.db.prepare('INSERT INTO business_search_daily VALUES(?,?,100)').run(user.id, day);
  const exhausted = await api.call('business/search', { query: '카페' }, user.cookie);
  assert.equal(exhausted.status, 429); assert.equal((await exhausted.json()).code, 'DAILY_BUSINESS_LIMIT');
  api.db.prepare('DELETE FROM business_search_daily').run();
  api.db.prepare('INSERT INTO business_search_global_daily VALUES(1,?,5000)').run(day);
  const global = await api.call('business/search', { query: '카페' }, user.cookie);
  assert.equal(global.status, 429); assert.equal((await global.json()).code, 'DAILY_BUSINESS_LIMIT');
  assert.equal(api.db.prepare('SELECT count(*) AS count FROM business_search_daily').get().count, 0);
  assert.equal(calls, 0);
});

test('unconfigured and failing Kakao provider returns safe explicit errors without invented results', async t => {
  const absent = await fixture(t, { apiKey: '', fetcher: async () => assert.fail('no provider call expected') });
  const user = await absent.account();
  const off = await absent.call('business/search', { query: '카페' }, user.cookie);
  assert.equal(off.status, 503); assert.equal((await off.json()).code, 'BUSINESS_SEARCH_NOT_CONFIGURED');
  const failures = [new Error('private provider credentials'), new Response('secret body', { status: 429 }),
    result([{ ...place, id: 'bad/path' }]), result([place], { total_count: 55, pageable_count: 999, is_end: false })];
  const api = await fixture(t, { fetcher: async () => { const next = failures.shift(); if (next instanceof Error) throw next; return next; } });
  const actor = await api.account();
  for (const [status, code] of [[502, 'BUSINESS_PROVIDER_UNAVAILABLE'], [429, 'BUSINESS_PROVIDER_RATE_LIMIT'], [502, 'INVALID_BUSINESS_RESPONSE'], [502, 'INVALID_BUSINESS_RESPONSE']]) {
    const response = await api.call('business/search', { query: '카페' }, actor.cookie);
    assert.equal(response.status, status); assert.deepEqual(await response.json(), { code });
  }
});
