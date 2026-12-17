import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaceDirectionsHandler, normalizeKakaoMapDirections } from '../../supabase/functions/moimin-place-directions/index.ts';
import { fetchKakaoDirections } from '../src/placeDirections.ts';

const endpoint = new URL('https://project.supabase.co/functions/v1/moimin-place-directions');
const pageOrigin = 'https://giry02.github.io';
const serverKey = 'mock-server-secret';
const origin = { lat: 35.1587, lng: 129.1604 };
const destination = { lat: 35.1607, lng: 129.172 };
const routeGeometry = [[129.1604, 35.1587], [129.166, 35.1594], [129.172, 35.1607]];
const totals = { totalDistance: 1386, totalTime: 1396 };

const walkPayload = { status: 'OK', route: { properties: totals, legs: [{ steps: [
  { properties: { distance: 600, time: 604, guidance: '해운대해변로를 따라 직진' }, path: { points: routeGeometry.slice(0, 2) } },
  { properties: { distance: 786, time: 792, guidance: '  ' }, path: { points: routeGeometry.slice(1) } },
  { properties: { distance: 0, time: 0, guidance: '도착' } },
  { properties: { distance: 'unverified', time: 0, guidance: '제공값 오류' } },
] }] } };

function transitStep(type, path) {
  return { properties: { type, guidance: type === 'WALKING' ? '정류장까지 도보' : '200번 버스 탑승',
    distance: 1386, time: 1396, ...(type !== 'WALKING' ? {
      stops: [{ name: '해운대역' }, { name: '해운대온천사거리' }], vehicles: [{ type: '일반', name: '200' }],
    } : {}) }, ...(path ? { path: { points: path } } : {}) };
}

function post(mode, options = {}) {
  return new Request(endpoint, { method: 'POST', body: JSON.stringify({ mode, origin, destination }), ...options,
    headers: { Origin: pageOrigin, 'Content-Type': 'application/json', ...options.headers } });
}

test('the existing browser client can consume the Edge walking response and only the Kakao server receives its REST key', async t => {
  const handle = createPlaceDirectionsHandler({ apiKey: serverKey, fetcher: async (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://dapi.kakao.com/v2/routing/walk');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      start_x: '129.1604', start_y: '35.1587', end_x: '129.172', end_y: '35.1607', input_coord: 'WGS84', output_coord: 'WGS84',
    });
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, `KakaoAK ${serverKey}`);
    assert.equal(init.redirect, 'error');
    return Response.json(walkPayload);
  } });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(new Headers(init.headers).get('Authorization'), null);
    const headers = new Headers(init.headers);
    headers.set('Origin', pageOrigin);
    const response = await handle(new Request(url, { ...init, headers }));
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), pageOrigin);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    return response;
  });
  assert.deepEqual(await fetchKakaoDirections(endpoint, 'walking', origin, destination, new AbortController().signal), {
    provider: 'kakao', distanceMeters: 1386, durationSeconds: 1396, geometry: routeGeometry, mode: 'walking',
    steps: [
      { mode: 'WALKING', guidance: '해운대해변로를 따라 직진', distanceMeters: 600, durationSeconds: 604, geometry: routeGeometry.slice(0, 2) },
      { mode: 'WALKING', guidance: '도보 이동', distanceMeters: 786, durationSeconds: 792, geometry: routeGeometry.slice(1) },
      { mode: 'WALKING', guidance: '도착', distanceMeters: 0, durationSeconds: 0, geometry: [] },
    ],
  });
});

test('actual transit keeps provider geometry, stations, line and transfer count, without treating a fare range as a charged fare', async () => {
  const handle = createPlaceDirectionsHandler({ apiKey: serverKey, fetcher: async (url) => {
    assert.equal(url.origin + url.pathname, 'https://dapi.kakao.com/v2/routing/publictraffic');
    return Response.json({ status: 'OK', routes: [
      { properties: totals, steps: [transitStep('WALKING', routeGeometry)] },
      { properties: { ...totals, transfers: 1, fare: { min: 1800, max: 2200 } },
        steps: [transitStep('WALKING'), transitStep('BUS', routeGeometry)] },
    ] });
  } });
  const response = await handle(post('transit'));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.mode, 'transit');
  assert.equal(result.transfers, 1);
  assert.equal(result.fareKrw, undefined);
  assert.deepEqual(result.fareRangeKrw, { min: 1800, max: 2200 });
  assert.deepEqual(result.geometry, routeGeometry);
  assert.deepEqual(result.steps[0].geometry, []);
  assert.deepEqual(result.steps[1], { mode: 'BUS', guidance: '200번 버스 탑승',
    distanceMeters: 1386, durationSeconds: 1396, vehicles: ['200'], from: '해운대역',
    to: '해운대온천사거리', geometry: routeGeometry });
  const fixedFare = normalizeKakaoMapDirections('transit', { status: 'OK', routes: [
    { properties: { ...totals, transfers: 0, fare: { value: 1550, min: 2200, max: 1800 } }, steps: [transitStep('BUS', routeGeometry)] },
  ] });
  assert.equal(fixedFare.fareKrw, 1550);
  assert.equal(fixedFare.fareRangeKrw, undefined);
  assert.equal(fixedFare.alternatives, undefined);
});

test('one transit request keeps the recommended route and up to four usable alternatives', async () => {
  const alternativeGeometry = [routeGeometry[0], [129.164, 35.1577], routeGeometry.at(-1)];
  const routeFor = (type, name, minutes, geometry) => {
    const step = transitStep(type, geometry);
    step.properties.vehicles = [{ name }];
    return { properties: { ...totals, totalTime: minutes * 60, transfers: 0 }, steps: [step] };
  };
  const routes = [
    routeFor('BUS', '추천', 16, routeGeometry),
    routeFor('BUS', '잘못된 좌표', 8, [[0, 0], [0, 1]]),
    routeFor('SUBWAY', '2호선', 14, alternativeGeometry),
    ...['87', '1003', '88', '101'].map(name => routeFor('BUS', name, 19, routeGeometry)),
  ];
  let calls = 0;
  const handle = createPlaceDirectionsHandler({ apiKey: serverKey, fetcher: async () => {
    calls++;
    return Response.json({ status: 'OK', routes });
  } });
  const response = await handle(post('transit'));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(calls, 1);
  assert.equal(result.durationSeconds, 16 * 60);
  assert.deepEqual(result.steps[0].vehicles, ['추천']);
  assert.deepEqual(result.alternatives.map(route => route.steps[0].vehicles[0]), ['2호선', '87', '1003', '88']);
  assert.equal(result.alternatives[0].durationSeconds, 14 * 60);
  assert.deepEqual(result.alternatives[0].geometry, alternativeGeometry);
  assert.deepEqual(result.alternatives[0].steps[0].geometry, alternativeGeometry);
});

test('returns 404 for documented no-route results and rejects malformed provider data', async () => {
  for (const [mode, payload, status] of [
    ['walking', { status: 'ROUTE_RESULT_NOT_FOUND' }, 404],
    ['transit', { status: 'NO_RESULTS' }, 404],
    ['transit', { status: 'OK', routes: [{ properties: totals, steps: [transitStep('WALKING', routeGeometry)] }] }, 404],
    ['transit', { status: 'OK', routes: [{ properties: totals, steps: [transitStep('BUS', [[0, 0], [0, 1]])] }] }, 502],
    ['walking', { status: 'OK', route: { properties: totals, legs: [{ steps: [{ path: { points: [[0, 0]] } }] }] } }, 502],
    ['walking', { status: 'UNKNOWN' }, 502],
  ]) {
    const handle = createPlaceDirectionsHandler({ apiKey: serverKey, fetcher: async () => Response.json(payload) });
    assert.equal((await handle(post(mode))).status, status);
  }
});

test('checks preflight, method, origin and trip inputs before invoking the provider', async () => {
  const handle = createPlaceDirectionsHandler({ apiKey: serverKey, fetcher: async () => assert.fail('Provider must not be called') });
  const preflight = await handle(post('transit', { method: 'OPTIONS', body: undefined,
    headers: { Origin: 'https://127.0.0.1:5216', 'Access-Control-Request-Method': 'POST' } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Content-Type, Authorization, apikey');
  assert.equal((await handle(post('walking', { headers: { Origin: 'https://elsewhere.example' } }))).status, 403);
  assert.equal((await handle(post('walking', { headers: { 'Content-Type': 'text/plain' } }))).status, 415);
  assert.equal((await handle(post('walking', { body: ' '.repeat(1500) }))).status, 413);
  assert.equal((await handle(post('driving'))).status, 400);
  assert.equal((await handle(post('walking', { body: JSON.stringify({ mode: 'walking', origin, destination: origin }) }))).status, 404);
  assert.equal((await handle(post('walking', { body: JSON.stringify({ mode: 'walking', origin, destination: { lat: 0, lng: 0 } }) }))).status, 400);
});

test('quota responses cool down one isolate and never retry or expose the upstream payload', async () => {
  for (const [status, code, retry] of [[429, -813, 120], [400, -10, 300]]) {
    let time = 0, calls = 0;
    const handle = createPlaceDirectionsHandler({ apiKey: serverKey, now: () => time,
      fetcher: async () => ++calls === 1
        ? Response.json({ code, msg: serverKey }, { status, headers: { 'Retry-After': '120' } })
        : Response.json(walkPayload) });
    const first = await handle(post('walking'));
    assert.equal(first.status, 429);
    assert.equal(first.headers.get('Retry-After'), String(retry));
    assert.deepEqual(await first.json(), { error: 'RATE_LIMITED' });
    assert.equal((await handle(post('transit'))).status, 429);
    assert.equal(calls, 1);
    time += retry * 1000;
    assert.equal((await handle(post('walking'))).status, 200);
    assert.equal(calls, 2);
  }
});
