import test from 'node:test';
import assert from 'node:assert/strict';
import { createVenueKnowledge, normalizeVenueKnowledgeRequest } from '../server/local/venue-knowledge.mjs';
import { calculateBudgetEstimate } from '../src/settlementEstimate.ts';

const venue = (id, name, description, overrides = {}) => ({ id, name, description, kind: 'FOOD', area: '서울 강남구', address: '서울 강남구 역삼동',
  lat: 37.5, lng: 127.04, locationVerified: true, source: 'KAKAO', tags: [], image: '', ...overrides });
const pork = venue('pork', '역삼 삼겹살', '음식점 > 한식 > 육류,고기 > 삼겹살');
const beef = venue('beef', '강남 한우', '음식점 > 한식 > 육류,고기 > 소고기');
const fish = venue('fish', '역삼 횟집', '음식점 > 일식 > 횟집');
const cafe = venue('cafe', '역삼 카페', '음식점 > 카페 > 커피', { kind: 'CAFE' });
const museum = venue('museum', '역삼 미술관', '문화,예술 > 문화시설 > 미술관', { kind: 'LANDMARK' });
const museumCafe = venue('museumCafe', '미술관 카페', '음식점 > 카페 > 커피', { kind: 'CAFE' });
const far = venue('far', '부산 삼겹살', pork.description, { area: '부산 해운대구', address: '부산 해운대구 우동', lat: 35.16, lng: 129.16 });
const dated = '2026-12-19T10:00:00Z';
const review = (id, placeId, authorId, rating, more = {}) => ({ id, placeId, authorId, rating, createdAt: dated,
  updatedAt: dated, recommended: true, purposes: [], experienceTags: [], ...more });

function fixture({ group, personal, estimateBudget } = {}) {
  const scopes = [];
  const base = { places: [pork, beef, fish, cafe, museum, museumCafe, far], reviews: [], menus: [], postRatings: [] };
  const venueEvidence = { forRanking(uid, scope) {
    scopes.push({ uid, ...scope });
    if (scope.groupId && (uid !== 'owner' || scope.groupId !== 'mine' || scope.activityId && scope.activityId !== 'valid-event')) {
      throw Object.assign(new Error('not approved'), { status: 403 });
    }
    return { ...base, ...(scope.groupId ? group : personal) };
  } };
  return { ...createVenueKnowledge({ venueEvidence, estimateBudget, now: () => Date.parse('2026-12-20T00:00:00Z') }), scopes };
}
const ids = result => result.candidates.map(candidate => candidate.placeId);

test('Korean planning question keeps venue type, district, food, party and budget as real conditions', () => {
  const { recommend } = fixture();
  const criteria = normalizeVenueKnowledgeRequest({ question: '서울 강남구 8명 회식할 고깃집 1인당 4만 원' });
  assert.equal(criteria.region, '서울');
  assert.deepEqual(criteria.districtLabels, ['강남구']);
  assert.equal(criteria.people, 8);
  assert.equal(criteria.purpose, 'TEAM_DINNER');
  assert.equal(criteria.budgetPerPerson, 40000);
  assert.deepEqual(criteria.cuisines, ['MEAT']);
  const result = recommend('owner', { question: '서울 강남구 8명 회식할 고깃집 1인당 4만 원' });
  assert.deepEqual(new Set(ids(result)), new Set(['pork', 'beef']));
  assert.equal(result.candidates[0].rating.average, null);
  assert.equal(result.candidates[0].rating.count, 0);
  assert.equal(result.candidates[0].score, 50);
  assert.equal(result.candidates[0].coverage, 0);
  assert.match(result.candidates[0].budget.description, /분류별 예상/);
  assert.equal(result.candidates[0].budget.source, '계획 참고 단가');
  assert.ok(result.candidates[0].unknowns.includes('8명 예약·좌석 가능 여부'));
  assert.ok(result.candidates[0].unknowns.includes('이 장소의 1인 이용 금액'));
});

test('a financial budget never becomes an accidental 예산군 locality', () => {
  const busan = normalizeVenueKnowledgeRequest({ question: '부산 가족 4명 식사, 1인당 예산 3만원' });
  assert.equal(busan.region, '부산');
  assert.deepEqual(busan.districtLabels, []);
  assert.equal(busan.budgetPerPerson, 30000);
  const seoul = normalizeVenueKnowledgeRequest({ question: '서울 마포구 단체 8명 회식 예산 1인당 4만원' });
  assert.equal(seoul.region, '서울');
  assert.deepEqual(seoul.districtLabels, ['마포구']);
  assert.equal(seoul.budgetPerPerson, 40000);
  const noRegion = normalizeVenueKnowledgeRequest({ question: '가족 4명 식사, 1인당 예산 3만원' });
  assert.equal(noRegion.region, '');
  assert.deepEqual(noRegion.districtLabels, []);
  const { recommend } = fixture({ group: { groupRegion: '충남 천안시' } });
  const scoped = recommend('owner', { groupId: 'mine', question: '4명 회식 예산 1인당 3만원' });
  assert.equal(scoped.criteria.region, '충남');
  assert.deepEqual(scoped.criteria.districtLabels, ['천안시']);
  for (const question of ['예산군 카페', '충남 예산 카페']) {
    const locality = normalizeVenueKnowledgeRequest({ question });
    assert.equal(locality.region, '충남');
    assert.deepEqual(locality.districtLabels, ['예산군']);
  }
});

test('회식 is not fish, food alternatives are supported, and explicit exclusions remain effective', () => {
  const { recommend } = fixture();
  assert.deepEqual(normalizeVenueKnowledgeRequest({ question: '서울 회식' }).cuisines, []);
  assert.deepEqual(ids(recommend('owner', { question: '서울 고기 말고 회 추천' })), ['fish']);
  assert.deepEqual(new Set(ids(recommend('owner', { question: '서울 고기 또는 회 추천' }))), new Set(['pork', 'beef', 'fish']));
  assert.deepEqual(new Set(ids(recommend('owner', { question: '서울 고기냐 회냐' }))), new Set(['pork', 'beef', 'fish']));
  assert.deepEqual(ids(recommend('owner', { region: '서울', kind: 'CULTURE' })), ['museum']);
  assert.ok(!ids(recommend('owner', { question: '서울 카페 제외 장소' })).includes('museumCafe'));
  assert.equal(recommend('owner', { question: '부산 맛집', region: '서울' }).candidates.length, 0);
});

test('verified straight-line distance is a hard radius condition and unverified locations remain unknown', () => {
  const close = venue('close', '가까운 식당', '음식점'), other = venue('other', '조금 먼 식당', '음식점', { lng: 127.047 });
  const unknown = venue('unknown', '좌표 미확인', '음식점', { locationVerified: false });
  const { recommend } = fixture({ personal: { places: [other, unknown, far, close] } });
  const origin = { lat: close.lat, lng: close.lng };
  const result = recommend('owner', { origin, radiusMeters: 1000, kind: 'FOOD' });
  assert.deepEqual(ids(result), ['close', 'other']);
  assert.equal(result.candidates[0].distanceMeters, 0);
  assert.ok(result.candidates[1].distanceMeters > 500);
  assert.deepEqual(ids(recommend('owner', { origin, radiusMeters: 500, kind: 'FOOD' })), ['close']);
  assert.match(recommend('owner', { radiusMeters: 500 }).criteria.issues[0], /출발 위치/);
  assert.equal(recommend('owner', { origin }).candidates.find(item => item.placeId === 'unknown').distanceMeters, null);
});

test('group ranking validates exact membership and activity, uses feedback once per author and never uses private affinity', () => {
  const { recommend, scopes } = fixture({ group: {
    places: [pork, beef], groupRegion: '서울 강남구',
    reviews: [review('rich-1', 'pork', 'a', 4, { purposes: ['TEAM_DINNER'], experienceTags: ['GROUP_FRIENDLY'] }),
      review('rich-2', 'pork', 'b', 5, { purposes: ['TEAM_DINNER'], experienceTags: ['GROUP_FRIENDLY'] }),
      review('withdrawn', 'pork', 'c', 1, { withdrawnAt: dated })],
    postRatings: [review('older', 'pork', 'a', 1, { updatedAt: '2026-12-01T00:00:00Z' })],
    completedAppointments: [{ id: 'valid-event', placeIds: ['pork', 'pork'], participantCount: 2, completedAt: '2026-12-19' }],
    preferences: { enabled: true, savedPlaceIds: ['beef'], visits: [{ placeId: 'beef', day: dated, source: 'ARRIVAL' }] },
    publicRatings: [{ placeId: 'pork', average: 2, count: 3 }, { placeId: 'beef', average: 5, count: 2 }],
    menus: [{ placeId: 'pork', name: '삼겹살 180g', priceText: '18,000원', checkedOn: '2026-12-17' }],
  } });
  const result = recommend('owner', { groupId: 'mine', activityId: 'valid-event', question: '8명 회식할 고깃집', requiredTags: ['GROUP_FRIENDLY'] });
  assert.deepEqual(scopes[0], { uid: 'owner', groupId: 'mine', activityId: 'valid-event' });
  assert.equal(result.criteria.regionSource, 'GROUP_REGION');
  assert.equal(result.candidates[0].placeId, 'pork');
  assert.deepEqual(result.candidates[0].rating, { average: 4.5, count: 2 });
  assert.deepEqual(result.candidates[0].publicRating, { average: 2, count: 3 });
  assert.equal(result.candidates[0].ratingScope, 'GROUP');
  assert.equal(result.candidates[1].publicRating.count, 0);
  assert.ok(result.candidates[0].evidence.some(item => item.type === 'appointment' && item.count === 1));
  assert.ok(result.candidates[0].evidence.some(item => item.type === 'experience' && item.count === 2));
  assert.ok(result.candidates[0].evidence.some(item => item.type === 'menu' && item.checkedOn === '2026-12-17'));
  assert.ok(result.candidates.every(item => item.evidence.every(fact => !['visit', 'saved', 'search'].includes(fact.type))));
  assert.throws(() => recommend('stranger', { groupId: 'mine' }), { status: 403 });
  assert.throws(() => recommend('owner', { groupId: 'other' }), { status: 403 });
  assert.throws(() => recommend('owner', { groupId: 'mine', activityId: 'other-event' }), { status: 403 });
  assert.throws(() => recommend('', {}), { status: 401 });
});

test('personal ranking uses explicit saves and confirmed visits only when enabled, never ranks inaccessible injected IDs', () => {
  const preferences = { enabled: true, savedPlaceIds: ['beef', 'foreign-private'], searches: [{ day: '2026-12-19', region: '서울 강남구', category: 'ALL', cuisine: 'BEEF', count: 4 }],
    visits: [{ placeId: 'beef', day: '2026-12-17', source: 'SELF_CONFIRMED' }, { placeId: 'beef', day: '2026-12-17', source: 'ARRIVAL' },
      { placeId: 'pork', day: '2026-12-18', source: 'RECOMMENDATION' }] };
  const { recommend } = fixture({ personal: { places: [pork, beef], preferences } });
  const result = recommend('owner', { region: '서울', candidateIds: ['pork', 'beef', 'foreign-private'] });
  assert.deepEqual(ids(result), ['beef', 'pork']);
  assert.deepEqual(ids(recommend('owner', { candidateIds: [] })), []);
  assert.equal(result.candidates[0].evidence.find(item => item.type === 'visit').count, 1);
  assert.ok(result.candidates[0].evidence.some(item => item.type === 'search'));
  assert.ok(!result.candidates[1].evidence.some(item => item.type === 'visit'));
  const disabled = fixture({ personal: { places: [pork, beef], preferences: { ...preferences, enabled: false } } }).recommend('owner', {});
  assert.ok(disabled.candidates.every(item => item.score === 50));
});

test('fresh explicit per-person menu evidence adjusts budget fit without treating a serving or stale amount as a quote', () => {
  const venues = [pork, { ...pork, id: 'high' }, { ...pork, id: 'stale' }, { ...pork, id: 'serving' }];
  const menus = [
    { placeId: 'pork', name: '1인 코스', priceText: '1인당 35,000원', checkedOn: '2026-12-19' },
    { placeId: 'high', name: '1인 코스', priceText: '1인 55,000원', checkedOn: '2026-12-18' },
    { placeId: 'stale', name: '1인 코스', priceText: '1인당 25,000원', checkedOn: '2026-02-01' },
    { placeId: 'serving', name: '삼겹살', priceText: '1인분 15,000원', checkedOn: '2026-12-19' },
  ];
  const { recommend } = fixture({ group: { places: venues, menus } });
  const result = recommend('owner', { groupId: 'mine', people: 8, budgetPerPerson: 40000, cuisine: 'PORK' });
  assert.equal(result.candidates[0].placeId, 'pork');
  assert.deepEqual(result.candidates[0].menuPrice, { amount: 35000, name: '1인 코스', checkedOn: '2026-12-19' });
  assert.ok(result.candidates[0].unknowns.includes('현재 가격·음료·추가 비용'));
  const high = result.candidates.find(item => item.placeId === 'high');
  assert.ok(high.score < 50);
  assert.ok(high.unknowns.some(value => /예산을 넘어요/u.test(value)));
  for (const id of ['serving', 'stale']) {
    const unknown = result.candidates.find(item => item.placeId === id);
    assert.equal(unknown.menuPrice, null);
    assert.equal(unknown.scoreComponents.budget.known, false);
    assert.ok(unknown.unknowns.includes('이 장소의 1인 이용 금액'));
  }
});

test('category-only costs are available even when a search finds no venue, with explicit unit and quantity', () => {
  const { recommend } = fixture({ personal: { places: [] } });
  const result = recommend('owner', { question: '서울 8명 삼겹살 회식 얼마 정도?' });
  assert.equal(result.candidates.length, 0);
  assert.equal(result.budget[0].total.mid, 200000);
  assert.equal(result.budget[0].source, '계획 참고 단가');
  assert.equal(result.budget[0].quantity, 8);
  const stay = recommend('owner', { question: '부산 8명 2박 숙박 비용' });
  assert.equal(stay.budget.find(item => item.category === 'STAY').quantity, 8);
});

test('a scoped appointment can supply its joined count but an explicit requested headcount takes precedence', () => {
  const { recommend } = fixture({ group: { places: [pork], activityPeople: 4 } });
  const inferred = recommend('owner', { groupId: 'mine', activityId: 'valid-event', question: '고기 회식 예상 비용' });
  assert.equal(inferred.criteria.people, 4);
  assert.equal(inferred.criteria.peopleSource, 'APPOINTMENT_JOINED');
  assert.match(inferred.budget[0].description, /참석으로 표시한 4명 기준/);
  assert.equal(inferred.budget[0].people, 4);
  const explicit = recommend('owner', { groupId: 'mine', activityId: 'valid-event', question: '8명 고기 회식 예상 비용' });
  assert.equal(explicit.criteria.people, 8);
  assert.equal(explicit.criteria.peopleSource, 'REQUEST');
  assert.equal(explicit.budget[0].people, 8);
  assert.equal(recommend('owner', { groupId: 'mine', question: '고기 회식 예상 비용' }).criteria.people, null);
});

test('budget estimate reuses the exact scoped settlement category and never presents it as a venue quote', () => {
  const calls = [];
  const observed = { PORK: { low: 20000, mid: 25000, high: 35000, count: 6, people: 35, receipts: 3, examples: 0 } };
  const { recommend } = fixture({ group: { places: [pork, { ...pork, id: 'second-pork' }] }, estimateBudget(gid, aid, uid, request) {
    calls.push({ gid, aid, uid, request });
    return calculateBudgetEstimate(request, observed);
  } });
  const input = { groupId: 'mine', activityId: 'valid-event', region: '서울', cuisine: 'PORK', people: 8, budgetPerPerson: 30000 };
  const result = recommend('owner', input);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { gid: 'mine', aid: 'valid-event', uid: 'owner', request: { people: 8, lines: [{ id: 'PORK' }], reservePercent: 0 } });
  assert.equal(result.budget.length, 1);
  assert.equal(result.budget[0].source, '모임 정산 기록');
  assert.equal(result.budget[0].scope, 'CATEGORY');
  assert.deepEqual(result.budget[0].total, { low: 160000, mid: 200000, high: 280000 });
  assert.equal(result.budget[0].sample.receipts, 3);
  assert.ok(result.candidates[0].unknowns.includes('이 장소의 1인 이용 금액'));
  const sampleOnly = fixture({ group: { places: [pork] }, estimateBudget: (_gid, _aid, _uid, request) => calculateBudgetEstimate(request, { PORK: { ...observed.PORK, examples: 6 } }) }).recommend('owner', input);
  assert.equal(sampleOnly.budget[0].source, '모임 예시 정산');
  assert.equal(sampleOnly.candidates[0].scoreComponents.budget.known, false);
  const personal = recommend('owner', { cuisine: 'PORK', people: 8 });
  assert.equal(calls.length, 1);
  assert.equal(personal.budget[0].source, '계획 참고 단가');
});
