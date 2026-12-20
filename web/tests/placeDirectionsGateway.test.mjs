import { listenLoopback } from './helpers/listen-loopback.mjs';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import test from 'node:test';
import { createPlaceDirectionsHandler } from '../server/placeDirectionsGateway.mjs';

const appOrigin = 'https://giry02.github.io';
const baseInput = {
  mode: 'driving',
  origin: { lat: 37.5629, lng: 126.9930 },
  destination: { lat: 37.5444, lng: 127.0374 },
};

async function startGateway(t, options = {}) {
  const handle = createPlaceDirectionsHandler({ apiKey: 'server-test-key', allowedOrigins: [appOrigin], ...options });
  const server = createServer(async (request, response) => {
    if (await handle(request, response)) return;
    response.writeHead(404).end();
  });
  await listenLoopback(server);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/place-directions`;
  return {
    endpoint,
    post: (input = baseInput, origin = appOrigin) => fetch(endpoint, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    }),
  };
}

test('driving uses actual coordinates from each request and returns Kakao Mobility road geometry', async t => {
  const calls = [];
  const { post } = await startGateway(t, { fetchProvider: (url, init) => {
    calls.push(url);
    assert.equal(url.origin + url.pathname, 'https://apis-navi.kakaomobility.com/v1/directions');
    assert.equal(init.headers.Authorization, 'KakaoAK server-test-key');
    assert.equal(init.redirect, 'error');
    assert.equal(url.searchParams.get('summary'), 'false');
    const start = url.searchParams.get('origin').split(',').map(Number);
    const end = url.searchParams.get('destination').split(',').map(Number);
    return Response.json({ routes: [{ result_code: 0, summary: { distance: 5810, duration: 1420 },
      sections: [{ roads: [{ vertexes: [...start, 127.01, 37.55] }, { vertexes: [127.01, 37.55, ...end] }] }],
    }] });
  } });

  for (const destination of [baseInput.destination, { lat: 37.5512, lng: 126.9882 }]) {
    const response = await post({ ...baseInput, destination });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), appOrigin);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), {
      provider: 'kakao', distanceMeters: 5810, durationSeconds: 1420,
      geometry: [[126.993, 37.5629], [127.01, 37.55], [destination.lng, destination.lat]],
    });
  }
  assert.equal(calls.length, 2);
});

test('walking uses Kakao Map route sections and retains pedestrian geometry', async t => {
  const { post } = await startGateway(t, { fetchProvider: (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://dapi.kakao.com/v2/routing/walk');
    assert.equal(init.headers.Authorization, 'KakaoAK server-test-key');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      start_x: '126.993', start_y: '37.5629', end_x: '127.0374', end_y: '37.5444',
      input_coord: 'WGS84', output_coord: 'WGS84',
    });
    return Response.json({ status: 'OK', route: {
      properties: { totalDistance: 5119, totalTime: 4590 },
      legs: [{ steps: [
        { path: { points: [[126.993, 37.5629], [126.995, 37.56]] } },
        { path: { points: [[126.995, 37.56], [127.0374, 37.5444]] } },
      ] }],
    } });
  } });
  const response = await post({ ...baseInput, mode: 'walking' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    provider: 'kakao', distanceMeters: 5119, durationSeconds: 4590,
    geometry: [[126.993, 37.5629], [126.995, 37.56], [127.0374, 37.5444]],
  });
});

test('only accepts allowed website origins, the configured path and JSON requests under the size cap', async t => {
  const { post, endpoint } = await startGateway(t, { fetchProvider: () => assert.fail('unexpected Kakao request') });
  assert.equal((await post(baseInput, 'https://example.org')).status, 403);
  assert.equal((await post(baseInput, 'https://giry02.github.io.example.org')).status, 403);
  assert.equal((await fetch(endpoint, { headers: { Origin: appOrigin } })).status, 405);
  assert.equal((await fetch(`${endpoint}?origin=127.1,37.5`, { headers: { Origin: appOrigin } })).status, 404);
  assert.equal((await post({ ...baseInput, origin: { lat: 95, lng: 124 } })).status, 400);
  assert.equal((await post({ ...baseInput, note: 'x'.repeat(1500) })).status, 413);
  const preflight = await fetch(endpoint, { method: 'OPTIONS', headers: {
    Origin: appOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), appOrigin);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /content-type/i);
});

test('validates input before applying the provider request limit and retains actionable no-route errors', async t => {
  let calls = 0;
  const { post } = await startGateway(t, { totalPerDay: 1, fetchProvider: () => {
    calls++;
    return Response.json({ status: 'ROUTE_RESULT_NOT_FOUND' });
  } });
  assert.equal((await post({ ...baseInput, mode: 'bicycle' })).status, 400);
  const response = await post({ ...baseInput, mode: 'walking' });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'NO_ROUTE' });
  const limited = await post({ ...baseInput, mode: 'walking' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal(calls, 1);
});

test('transit uses the official Kakao Map endpoint and keeps instructions, fare and separate transfer geometry', async t => {
  const { post } = await startGateway(t, { fetchProvider: (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://dapi.kakao.com/v2/routing/publictraffic');
    assert.equal(init.headers.Authorization, 'KakaoAK server-test-key');
    assert.deepEqual(Object.fromEntries(url.searchParams), { start_x:'126.993',start_y:'37.5629',end_x:'127.0374',end_y:'37.5444',input_coord:'WGS84',output_coord:'WGS84' });
    return Response.json({ status:'OK',routes:[{properties:{totalDistance:5000,totalTime:2100,transfers:1,fare:{value:1550}},steps:[
      {properties:{type:'WALKING',guidance:'정류장으로 이동',distance:200,time:180},path:{points:[[126.993,37.5629],[127,37.56]]}},
      {properties:{type:'BUS',guidance:'76번 버스 탑승',distance:4700,time:1800,vehicles:[{name:'76',type:'마을'}],stops:[{name:'출발 정류장'},{name:'도착 정류장'}]},path:{points:[[127,37.56],[127.03,37.55]]}},
      {properties:{type:'WALKING',guidance:'목적지 입구로 이동',distance:100,time:120}},
    ]}] });
  } });
  const response=await post({...baseInput,mode:'transit'});assert.equal(response.status,200);
  const route=await response.json();assert.equal(route.mode,'transit');assert.equal(route.transfers,1);assert.equal(route.fareKrw,1550);
  assert.deepEqual(route.geometry,[[126.993,37.5629],[127,37.56],[127.03,37.55]]);
  assert.equal(route.steps[1].from,'출발 정류장');assert.equal(route.steps[1].to,'도착 정류장');assert.deepEqual(route.steps[1].vehicles,['76']);
  assert.deepEqual(route.steps[2].geometry,[],'Missing transfer geometry is not replaced by an invented straight line');
  assert.equal(JSON.stringify(route).includes('server-test-key'),false);
});

test('transit distinguishes no results from malformed upstream geometry and data', async t => {
  const replies=[{status:'NO_RESULTS'},{status:'OK',routes:[]},{status:'OK',routes:[{properties:{totalDistance:1000,totalTime:300},steps:[
    {properties:{type:'BUS',guidance:'버스',distance:1000,time:300},path:{points:[[127,95],[127.1,37]]}},
  ]}]}];
  const {post}=await startGateway(t,{fetchProvider:()=>Response.json(replies.shift())});
  const empty=await post({...baseInput,mode:'transit'});assert.equal(empty.status,404);assert.deepEqual(await empty.json(),{error:'NO_ROUTE'});
  for(let index=0;index<2;index++){const malformed=await post({...baseInput,mode:'transit'});assert.equal(malformed.status,502);assert.deepEqual(await malformed.json(),{error:'PROVIDER_UNAVAILABLE'});}
});

test('all directions modes are unavailable without server credentials and do not call the provider', async t => {
  const {post}=await startGateway(t,{apiKey:'',fetchProvider:()=>assert.fail('no provider request without server key')});
  for(const mode of ['transit','driving','walking']){const response=await post({...baseInput,mode});assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:'DIRECTIONS_NOT_CONFIGURED'});}
});

test('upstream errors cannot expose coordinates or credentials and timeout has a distinct error', async t => {
  const { post } = await startGateway(t, { timeoutMs: 20, fetchProvider: (url, init) => {
    if (url.host === 'dapi.kakao.com') return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
    throw new Error(`failed ${url.href} ${init.headers.Authorization}`);
  } });
  const failed = await post();
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: 'PROVIDER_UNAVAILABLE' });
  const timeout = await post({ ...baseInput, mode: 'walking' });
  assert.equal(timeout.status, 504);
  assert.deepEqual(await timeout.json(), { error: 'PROVIDER_TIMEOUT' });
});
