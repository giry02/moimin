import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchKakaoDayRoute, fetchRoadRoute, kakaoDayRouteEndpoint, makeEstimatedRoute,
  validateKakaoDayRoute, validateServiceRoute } from '../src/routeData.ts';

const places = [
  { id: 'beach', visitId: 'visit-a', name: '해운대해수욕장', lat: 35.159, lng: 129.161 },
  { id: 'restaurant', visitId: 'visit-b', name: '해운대암소갈비집', lat: 35.163, lng: 129.166 },
  { id: 'hotel', visitId: 'visit-c', name: '시그니엘 부산', lat: 35.161, lng: 129.170, move: '도보' },
];
const coordinates = [[129.161, 35.159], [129.163, 35.161], [129.166, 35.163], [129.170, 35.161]];
const response = {
  provider: 'KAKAO', coordinates, distanceKm: 1.7,
  legs: [{ fromId: 'visit-a', toId: 'visit-b', distanceKm: .8, minutes: 3 },
    { fromId: 'visit-b', toId: 'visit-c', distanceKm: .9, minutes: 5 }],
};

test('Kakao DAY routes retain service geometry, stop order, time, and driving provenance', () => {
  const route = validateKakaoDayRoute(response, places);
  assert.equal(route.provider, 'KAKAO');
  assert.equal(route.source, 'ROAD');
  assert.deepEqual(route.coordinates, coordinates);
  assert.equal(route.distanceKm, 1.7);
  assert.equal(route.minutes, 8);
  assert.deepEqual(route.legs.map(leg => [leg.from, leg.to, leg.mode]),
    [[places[0], places[1], 'DRIVE'], [places[1], places[2], 'WALK']]);
  assert.equal(makeEstimatedRoute(places).provider, undefined);
});

test('unverified providers, reordered stops, and invalid Kakao geometry or leg metrics are rejected', () => {
  const invalid = [
    { ...response, provider: 'OSRM' },
    { ...response, legs: [...response.legs].reverse() },
    { ...response, legs: response.legs.slice(1) },
    { ...response, coordinates: [[0, 0], coordinates[1]] },
    { ...response, coordinates: [coordinates[0], [129, Infinity]] },
    { ...response, distanceKm: 0 },
    { ...response, legs: [{ ...response.legs[0], minutes: -2 }, response.legs[1]] },
  ];
  for (const value of invalid) assert.throws(() => validateKakaoDayRoute(value, places), /invalid-kakao-route/);
});

test('DAY endpoint accepts HTTPS and loopback development paths and rejects redirects or credentials in the URL', () => {
  assert.equal(kakaoDayRouteEndpoint('/api/day-route', 'http://127.0.0.1:5216')?.href,
    'http://127.0.0.1:5216/api/day-route');
  assert.equal(kakaoDayRouteEndpoint('https://maps.example.test/api/day-route', 'https://app.example.test')?.origin,
    'https://maps.example.test');
  for (const invalid of ['/api/../unrelated', '//maps.example.test/api/day-route', 'https://guest@maps.example.test/api/day-route',
    'https://maps.example.test/api/day-route?key=test', 'https://maps.example.test/api/day-route#fragment',
    'http://maps.example.test/api/day-route']) {
    assert.equal(kakaoDayRouteEndpoint(invalid, 'https://app.example.test'), null);
  }
});

test('DAY requests send coordinates and identifiers only, support repeated legacy visits, and expose upstream errors', async context => {
  const visits = [places[0], places[0], places[2]].map(({ visitId, ...place }) => place);
  const endpoint = new URL('https://maps.example.test/api/day-route');
  const signal = new AbortController().signal;
  const fetch = context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, endpoint);
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, signal);
    assert.deepEqual(JSON.parse(options.body), { stops: visits.map(({ lat, lng }, i) => ({ id: `stop-${i + 1}`, lat, lng })) });
    return Response.json({ ...response, distanceKm: .9, legs: [{ fromId: 'stop-1', toId: 'stop-2', distanceKm: 0, minutes: 0 },
      { fromId: 'stop-2', toId: 'stop-3', distanceKm: .9, minutes: 4.25 }] });
  });
  const route = await fetchKakaoDayRoute(endpoint, visits, signal);
  assert.equal(route.legs.length, 2);
  assert.equal(route.minutes, 5);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(fetchKakaoDayRoute(endpoint, visits, signal), { status: 503 });
  await assert.rejects(fetchKakaoDayRoute(null, visits, signal), /unconfigured/);
  await assert.rejects(fetchKakaoDayRoute(endpoint, Array(33).fill(visits[0]), signal), /invalid-kakao-stops/);
  assert.equal(fetch.mock.callCount(), 2);
});

test('legacy Naver and direct OSRM results retain their own provenance', async context => {
  const legacy = validateServiceRoute({ mode: 'DRIVE', provider: 'NAVER', visitIds: places.map(place => place.visitId),
    coordinates, legs: [{ distanceMeters: 800, durationSeconds: 180 }, { distanceMeters: 900, durationSeconds: 300 }] }, places);
  assert.equal(legacy.provider, 'NAVER');
  context.mock.method(globalThis, 'fetch', async () => Response.json({ code: 'Ok', routes: [{ geometry: { coordinates },
    legs: [{ distance: 800, duration: 180 }, { distance: 900, duration: 300 }] }] }));
  assert.equal((await fetchRoadRoute(places, new AbortController().signal)).provider, 'OSRM');
});
