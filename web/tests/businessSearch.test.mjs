import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLocalApi } from '../server/local/server.mjs';
import { isInPlanningLocality, requestedPlanningLocality } from '../src/planningConditions.ts';

const origin = 'http://127.0.0.1:5217';
const key = 'test-provider-key';
const place = { id: '12345', place_name: '서면 카페', category_name: '음식점 > 카페', category_group_code: 'CE7',
  phone: '051-111-2222', road_address_name: '부산진구 중앙대로 100', address_name: '부산 부산진구 부전동 1',
  x: '129.06', y: '35.15', place_url: 'https://attacker.example.test/bad', distance: '220', rating: 5, photo: 'unverified.JPG' };
const result = (documents = [place], meta = { total_count: 53, pageable_count: 45, is_end: false }) => Response.json({ documents, meta });

async function fixture(t, { fetcher = async () => result(), apiKey = key, now = Date.now } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-business-'));
  const publicCatalogFile = join(directory, 'catalog.json');
  writeFileSync(publicCatalogFile, JSON.stringify({ places: [{ id: 'catalog-place', name: '도서관', area: '부산', address: '중앙로', kind: 'LANDMARK', image: 'media/catalog/places/library.jpg', description: '등록 장소 테스트', tags: ['독서'] }] }));
  const api = createLocalApi({ directory, origin, key: apiKey, fetcher, publicCatalogFile, now });
  await listenLoopback(api.server);
  t.after(async () => { await api.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + api.server.address().port;
  const call = (path, body, cookie, headers = {}) => fetch(base + '/api/' + path, { method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', ...(cookie && { Cookie: cookie }), ...headers } });
  async function account() {
    const email = randomUUID() + '@example.test', password = 'Business-test-' + randomUUID();
    const user = await api.auth.provision({ email, password, displayName: '검수' });
    const response = await call('account/email/sign-in', { email, password });
    assert.equal(response.status, 200);
    return { id: user.id, cookie: response.headers.get('set-cookie').split(';')[0], password };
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
  assert.match(body.results[0].selectionToken, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u);
  const { selectionToken, ...selected } = body.results[0];
  assert.deepEqual({ ...body, results: [selected] }, { source: 'KAKAO', results: [{ providerId: '12345', name: '서면 카페', category: '음식점 > 카페', categoryCode: 'CE7',
    address: '부산진구 중앙대로 100', area: '부산 부산진구 부전동', phone: '051-111-2222', lat: 35.15, lng: 129.06, url: 'https://place.map.kakao.com/12345', distanceMeters: 0 }],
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


test('verified Kakao selections are scoped to the account and can become a group appointment venue', async t => {
  let calls=0;
  const api=await fixture(t,{fetcher:async()=>{calls++;return result();}});
  const owner=await api.account(), member=await api.account(), outsider=await api.account();
  const command=async (user,groupId,action,data,status=200)=>{
    const response=await api.call('rpc/moimin_workspace_command',{p_group_id:groupId,p_action:action,p_data:data},user.cookie);
    assert.equal(response.status,status,await response.clone().text());
    return response.json();
  };
  const catalog=async user=>(await api.call('catalog/places',undefined,user?.cookie)).json();
  const club={revision:0,name:'검수 모임',kind:'HOBBY',region:'부산',introduction:'업체 검색 검수',cover:'',publicActivities:[],
    discovery:{topics:['SOCIAL'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'DIRECT'}};
  await command(owner,'business-club','publish',club);
  await command(member,'business-club','join',{revision:1,joinMode:'DIRECT',nickname:'모임원'});
  await command(outsider,'outsider-club','publish',club);
  const {results:[found]}=await (await api.call('business/search',{query:'서면 카페'},owner.cookie)).json();
  const {selectionToken}=found;
  assert.equal(api.db.prepare('SELECT count(*) n FROM registered_business_places').get().n,0);
  assert.equal((await api.call('business/register',{selectionToken})).status,401);
  assert.equal((await api.call('business/register',{selectionToken},member.cookie)).status,403);
  const change=selectionToken[0]==='A'?'B':'A';
  assert.equal((await api.call('business/register',{selectionToken:change+selectionToken.slice(1)},owner.cookie)).status,400);
  assert.equal((await api.call('business/register',{selectionToken,groupId:'outsider-club'},owner.cookie)).status,403);
  assert.equal(api.db.prepare('SELECT count(*) n FROM registered_business_places').get().n,0,'unauthorized group registration rolls back');
  const response=await api.call('business/register',{selectionToken},owner.cookie);
  assert.equal(response.status,200,await response.clone().text());
  const {place:saved}=await response.json();
  assert.equal(saved.id,'kakao-12345'); assert.equal(saved.kind,'CAFE'); assert.equal(saved.source,'KAKAO');
  assert.equal(saved.area,'부산 부산진구 부전동'); assert.equal(saved.lat,35.15); assert.equal(saved.lng,129.06);
  assert.equal(saved.image,''); assert.equal(saved.locationVerified,true); assert.equal(saved.url,'https://place.map.kakao.com/12345');
  assert.deepEqual(saved.tags,['음식점','카페','부산','부산진구','부전동']); assert.equal('rating' in saved,false);
  assert.deepEqual(await (await api.call('business/register',{selectionToken},owner.cookie)).json(),{place:saved});
  assert.equal(calls,1,'register does not call provider again');
  assert.equal(api.db.prepare('SELECT count(*) n FROM registered_business_users').get().n,1);
  assert.ok((await catalog(owner)).some(place=>place.id===saved.id));
  for(const actor of [member,outsider,undefined]) assert.ok(!(await catalog(actor)).some(place=>place.id===saved.id));
  const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const appointment={id:'business-appointment',title:'카페 약속',date:tomorrow,kind:'MEETUP',venuePlaceId:saved.id,meetingPoint:'임의 위치'};
  await command(outsider,'outsider-club','create-appointment',appointment,403);
  await command(owner,'business-club','create-appointment',appointment);
  const feed=await (await api.call('rpc/moimin_workspace_feed',{p_group_id:'business-club'},member.cookie)).json();
  const stored=feed.activities.find(item=>item.id===appointment.id);
  assert.equal(stored.venuePlaceId,saved.id); assert.equal(stored.lat,saved.lat); assert.equal(stored.lng,saved.lng);
  assert.equal(stored.meetingPoint,saved.name+' · '+saved.address);
  assert.ok((await catalog(member)).some(place=>place.id===saved.id),'fresh catalog is usable by the joined group and its AI search');
  assert.ok(!(await catalog(outsider)).some(place=>place.id===saved.id));
  await command(owner,'business-club','activity-place',{activityId:appointment.id,expectedRevision:stored.revision,type:'ADD_STOP',placeId:saved.id});
  const details=await (await api.call('rpc/moimin_workspace_feed',{p_group_id:'business-club',p_activity_id:appointment.id},member.cookie)).json();
  assert.equal(details.activities[0].journey.days[0].places[0].lat,saved.lat);
  await command(member,'business-club','leave',{});
  assert.ok(!(await catalog(member)).some(place=>place.id===saved.id));
  assert.equal(api.db.prepare('SELECT count(*) n FROM registered_business_groups').get().n,1);
  assert.equal((await api.call('account/delete',{confirmed:true,password:owner.password,expectedUserId:owner.id},owner.cookie)).status,200);
  assert.equal(api.db.prepare('SELECT count(*) n FROM registered_business_places').get().n,0);
  assert.deepEqual(api.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('a newer live selection updates a previously registered business and old selection tokens expire',async t=>{
  let time=Date.now(), row=place;
  const api=await fixture(t,{now:()=>time,fetcher:async()=>result([row])});
  const user=await api.account();
  const find=async()=> (await (await api.call('business/search',{query:'카페'},user.cookie)).json()).results[0].selectionToken;
  const save=token=>api.call('business/register',{selectionToken:token},user.cookie);
  const older=await find();
  assert.equal((await save(older)).status,200);
  time+=1000; row={...row,place_name:'새로운 업체 이름'};
  const newer=await find();
  assert.equal((await (await save(newer)).json()).place.name,'새로운 업체 이름');
  assert.equal((await (await save(older)).json()).place.name,'새로운 업체 이름');
  time+=31*60*1000;
  const expired=await save(newer);
  assert.equal(expired.status,409); assert.equal((await expired.json()).code,'BUSINESS_SELECTION_EXPIRED');
});


test('real Kakao legal dong survives registration and matches subsequent local AI place filtering precisely', async t => {
  const row={...place,id:'98765',place_name:'성수동 카페',address_name:'서울 성동구 성수동1가 123-45',road_address_name:'서울 성동구 왕십리로4길 28-2'};
  const api=await fixture(t,{fetcher:async()=>result([row])});
  const user=await api.account();
  const found=(await (await api.call('business/search',{query:'서울 성수동 카페'},user.cookie)).json()).results[0];
  const saved=(await (await api.call('business/register',{selectionToken:found.selectionToken},user.cookie)).json()).place;
  assert.equal(saved.address,row.road_address_name);
  assert.equal(saved.area,'서울 성동구 성수동1가');
  assert.ok(saved.tags.includes('성수동1가'));
  const catalog=await (await api.call('catalog/places',undefined,user.cookie)).json();
  const locality=requestedPlanningLocality('서울 성수동 카페','서울');
  assert.deepEqual(locality.labels,['성수동']);
  assert.ok(catalog.some(item=>item.id===saved.id && isInPlanningLocality(item,locality.labels)));
  const exact=requestedPlanningLocality('서울 성수동1가 카페','서울');
  assert.deepEqual(exact.labels,['성수동1가']);
  assert.ok(isInPlanningLocality(saved,exact.labels));
  assert.equal(isInPlanningLocality(saved,['성수동2가']),false);
  assert.equal(isInPlanningLocality(saved,['역삼동']),false);
});


test('category and distance filters corroborate Kakao coordinates and avoid unrelated provider results without breaking pagination', async t => {
  const wrongKind={...place,id:'22345',place_name:'다른 종류',category_name:'음식점 > 한식',category_group_code:'FD6'};
  const far={...place,id:'32345',place_name:'반경 밖 카페',y:'35.20',distance:'10'};
  const farther={...place,id:'42345',place_name:'가까운 카페',y:'35.151',distance:'1'};
  const nearest={...place,id:'52345',place_name:'가장 가까운 카페',y:'35.1502',distance:'99999'};
  const api=await fixture(t,{fetcher:async url=>Number(url.searchParams.get('page'))===2
    ? result([wrongKind,far], {total_count:53,pageable_count:45,is_end:false})
    : result([farther,wrongKind,far,nearest])});
  const user=await api.account();
  const query={query:'카페',category:'CE7',lat:35.15,lng:129.06,radius:1000,sort:'distance'};
  const response=await api.call('business/search',query,user.cookie);
  assert.equal(response.status,200,await response.clone().text());
  const body=await response.json();
  assert.deepEqual(body.results.map(item=>item.providerId),['52345','42345']);
  assert.deepEqual(body.results.map(item=>item.distanceMeters),[22,111]);
  assert.ok(body.results.every(item=>typeof item.selectionToken==='string'));
  assert.equal(body.hasMore,true); assert.equal(body.totalCount,53);
  const second=await api.call('business/search',{...query,page:2},user.cookie);
  assert.equal(second.status,200); assert.deepEqual(await second.json(),{source:'KAKAO',results:[],page:2,hasMore:true,totalCount:53});
  // Generic lookup without an explicit category must continue to return both real types.
  const unfiltered=await (await api.call('business/search',{query:'업체'},user.cookie)).json();
  assert.equal(unfiltered.results.length,4);
  assert.ok(unfiltered.results.some(item=>item.categoryCode==='FD6'));
  assert.ok(unfiltered.results.every(item=>item.distanceMeters===undefined));
});
