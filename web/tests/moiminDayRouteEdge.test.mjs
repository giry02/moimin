import test from 'node:test';
import assert from 'node:assert/strict';
import { createDayRouteHandler } from '../../supabase/functions/moimin-day-route/index.ts';

const origin = 'https://giry02.github.io';
const localOrigin = 'https://127.0.0.1:5216';
const secret = 'server-only-kakao-test-key';
const start = { id: 'visit:busan-start', lat: 35.15, lng: 129.13 };
const via = { id: 'visit-gwangan', lat: 35.16, lng: 129.15 };
const destination = { id: 'visit_haeundae', lat: 35.17, lng: 129.17 };
const stops = [start, via, destination];

function request(route, options = {}) {
  return new Request('https://project.supabase.co/functions/v1/moimin-day-route', {
    method: 'POST', body: JSON.stringify({ stops: route }), ...options,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...options.headers },
  });
}

function providerRoute(route) {
  return { routes: [{ result_code: 0, sections: route.slice(1).map((stop, i) => ({
    distance: 1200 + i, duration: 109 + i,
    roads: [{ vertexes: [route[i].lng, route[i].lat, stop.lng, stop.lat] }],
  })) }] };
}

test('ordinary guest DAY route uses a single ordered Kakao GET with road points and ID-bound legs', async () => {
  let calls = 0;
  const handle = createDayRouteHandler({ apiKey: secret, fetcher: async (url, init) => {
    calls++;
    assert.equal(url.origin + url.pathname, 'https://apis-navi.kakaomobility.com/v1/directions');
    assert.equal(url.searchParams.get('origin'), '129.13,35.15');
    assert.equal(url.searchParams.get('waypoints'), '129.15,35.16');
    assert.equal(url.searchParams.get('destination'), '129.17,35.17');
    assert.equal(url.searchParams.get('summary'), 'false');
    assert.ok(!url.href.includes('visit') && !url.href.includes(secret));
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.get('Authorization'), `KakaoAK ${secret}`);
    return Response.json(providerRoute(stops));
  } });
  const response = await handle(request([start, { ...start, id: 'same-building-stop' }, via, destination]));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), {
    provider: 'KAKAO', coordinates: [[129.13, 35.15], [129.15, 35.16], [129.17, 35.17]], distanceKm: 2.401,
    legs: [
      { fromId: start.id, toId: 'same-building-stop', distanceKm: 0, minutes: 0 },
      { fromId: 'same-building-stop', toId: via.id, distanceKm: 1.2, minutes: 109 / 60 },
      { fromId: via.id, toId: destination.id, distanceKm: 1.201, minutes: 110 / 60 },
    ],
  });
  assert.equal(calls, 1);
});

test('more than five intermediate stops use one ordered multi-waypoint request, up through the documented 30-stop limit', async () => {
  for (const stopCount of [8, 32]) {
    const route = Array.from({ length: stopCount }, (_, i) => ({ id: `stop-${i}`, lat: 35.15 + i * 0.002, lng: 129.13 + i * 0.001 }));
    let calls = 0;
    const handle = createDayRouteHandler({ apiKey: secret, fetcher: async (url, init) => {
      calls++;
      assert.equal(url.href, 'https://apis-navi.kakaomobility.com/v1/waypoints/directions');
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.get('Content-Type'), 'application/json');
      const body = JSON.parse(init.body);
      const xy = stop => ({ x: stop.lng, y: stop.lat });
      assert.deepEqual([body.origin, ...body.waypoints, body.destination], route.map(xy));
      assert.equal(body.alternatives, false);
      assert.equal(body.summary, false);
      return Response.json(providerRoute(route));
    } });
    const response = await handle(request(route));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.legs.map(leg => [leg.fromId, leg.toId]), route.slice(1).map((stop, index) => [route[index].id, stop.id]));
    assert.equal(calls, 1);
  }
});

test('origin, preflight, JSON size, stop count, duplicate IDs and unsupported coordinates are handled before any provider request', async () => {
  const handle = createDayRouteHandler({ apiKey: secret, fetcher: async () => assert.fail('Provider must not be called') });
  assert.equal((await handle(request(stops, { headers: { Origin: 'https://other.example' } }))).status, 403);
  const preflight = await handle(request(stops, {
    method: 'OPTIONS', body: undefined, headers: { Origin: localOrigin, 'Access-Control-Request-Method': 'POST' },
  }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), localOrigin);
  assert.equal((await handle(request(stops, { method: 'GET', body: undefined }))).status, 405);
  assert.equal((await handle(request(stops, { headers: { 'Content-Type': 'text/plain' } }))).status, 415);
  assert.equal((await handle(request(stops, { body: ' '.repeat(8193) }))).status, 413);
  for (const invalid of [
    [start], Array.from({ length: 33 }, (_, i) => ({ ...start, id: `location-${i}` })),
    [start, { ...via, id: start.id }], [start, { ...destination, lng: 22 }],
    [start, { ...via, lat: '35.15' }], [start, { ...via, address: 'private address' }],
  ]) assert.equal((await handle(request(invalid))).status, 400);
  assert.equal((await handle(request([start, { ...start, id: 'other' }]))).status, 404);
});

test('route validation refuses partial and malformed provider geometry without exposing details', async () => {
  for (const payload of [
    { routes: [] }, providerRoute([start, via]), { routes: [{ result_code: 0, sections: [
      { distance: 1, duration: 2, roads: [{ vertexes: [129.13, 35.15, 129.15] }] },
      { distance: 2, duration: 3, roads: [{ vertexes: [129.15, 35.16, 129.17, 35.17] }] },
    ] }] },
  ]) {
    const handle = createDayRouteHandler({ apiKey: secret, fetcher: async () => Response.json({ ...payload, private: secret }) });
    const response = await handle(request(stops));
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'ROUTING_UNAVAILABLE' });
  }
  const handle = createDayRouteHandler({ apiKey: secret, fetcher: async () => Response.json({ routes: [{ result_code: 104 }] }) });
  const noRoute = await handle(request(stops));
  assert.equal(noRoute.status, 404);
  assert.deepEqual(await noRoute.json(), { error: 'NO_ROAD_ROUTE' });
});

test('both provider quota errors cool down without another request or switching APIs', async () => {
  for (const [status, seconds, error] of [[429, 120, -813], [400, 300, -10]]) {
    let time = 0, calls = 0;
    const handle = createDayRouteHandler({ apiKey: secret, now: () => time, fetcher: async () => {
      calls++;
      return calls === 1
        ? Response.json({ code: error, msg: secret }, { status, headers: { 'Retry-After': '120' } })
        : Response.json(providerRoute(stops));
    } });
    const first = await handle(request(stops));
    assert.equal(first.status, 429);
    assert.equal(first.headers.get('Retry-After'), String(seconds));
    assert.deepEqual(await first.json(), { error: 'ROUTE_RATE_LIMITED' });
    assert.equal((await handle(request(stops))).status, 429);
    assert.equal(calls, 1);
    time = seconds * 1000;
    assert.equal((await handle(request(stops))).status, 200);
    assert.equal(calls, 2);
  }
});

test('aggregate rate limits reject alternate spoofed client headers without spending provider quota', async () => {
  let time = 0, calls = 0;
  const handle = createDayRouteHandler({
    apiKey: secret, now: () => time, minuteLimit: 1, dailyLimit: 2,
    fetcher: async () => { calls++; return Response.json(providerRoute(stops)); },
  });
  assert.equal((await handle(request(stops))).status, 200);
  assert.equal((await handle(request(stops, { headers: { 'X-Forwarded-For': '203.0.113.2' } }))).status, 429);
  time = 60_000;
  assert.equal((await handle(request(stops))).status, 200);
  time = 120_000;
  assert.equal((await handle(request(stops))).status, 429);
  assert.equal(calls, 2);
});
