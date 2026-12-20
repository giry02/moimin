import { check } from './groups.mjs';
import { interestPlaceRegion } from '../../src/interestCollectionStore.ts';
import { isInPlanningLocality, requestedPlanningLocality } from '../../src/planningConditions.ts';
import { placeDisplayKind } from '../../src/placeDisplayKind.ts';
import { cultureSearchWords, requestedPlaceDistance, searchDistanceMeters, specificPlaceMatches, specificPlaceTerms, validSearchPosition } from '../../src/placeRecommendationCriteria.ts';
import { groupRegionOptions, parseGroupLocality } from '../../src/together/groupRegions.ts';
import { BUDGET_CATEGORIES, automaticBudgetQuantity, calculateBudgetEstimate, classifyBudgetPrompt } from '../../src/settlementEstimate.ts';
import { assessmentVectorStamp, placeVectorStamp } from './persistent-semantic-index.mjs';

const kinds = ['FOOD', 'CAFE', 'STAY', 'CULTURE', 'LANDMARK', 'SHOP', 'LEISURE'];
const cuisinePatterns = { KOREAN: /한식|한국요리/u, CHINESE: /중식|중국요리|중화요리/u, JAPANESE: /일식|일본요리/u,
  WESTERN: /양식|서양음식/u, CHICKEN: /치킨|통닭|닭고기/u, VEGETARIAN: /채식|비건|vegan|vegetarian/iu };
const cuisines = ['PORK', 'BEEF', 'MEAT', 'FISH', 'MEAL', 'CAFE', ...Object.keys(cuisinePatterns)];
const purposes = ['TEAM_DINNER', 'CLIENT_MEETING', 'FAMILY', 'FRIENDS', 'DATE', 'SOLO', 'GROUP_TRIP'];
const tags = ['QUIET', 'PARKING', 'CHILD_FRIENDLY', 'LOW_WALK', 'RETURN_VISIT', 'GROUP_FRIENDLY'];
const kindAliases = { 음식점: 'FOOD', 식당: 'FOOD', 맛집: 'FOOD', 카페: 'CAFE', 숙소: 'STAY', 문화시설: 'CULTURE', 랜드마크: 'LANDMARK', 쇼핑: 'SHOP', 레저: 'LEISURE' };
const tagLabels = { QUIET: '조용한 분위기', PARKING: '주차', CHILD_FRIENDLY: '아이 동반', LOW_WALK: '이동 부담 적음', RETURN_VISIT: '재방문 의향', GROUP_FRIENDLY: '단체 이용' };
const purposeLabels = { TEAM_DINNER: '회식', CLIENT_MEETING: '손님 접대', FAMILY: '가족', FRIENDS: '친구', DATE: '데이트', SOLO: '혼자', GROUP_TRIP: '단체 여행' };
const weights = { rating: 25, situation: 25, distance: 20, budget: 15, preference: 15 };
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/u.test(value);
const clean = value => typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/gu, ' ').trim() : '';
const validText = (value, limit) => value === undefined || typeof value === 'string' && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const integer = (n, max) => Number.isSafeInteger(n) && n >= 1 && n <= max;
const unique = values => [...new Set(values)];
const round = value => Math.round(value * 10) / 10;
const category = id => BUDGET_CATEGORIES.find(value => value.id === id);
const cuisinePattern = id => category(id)?.keywords || cuisinePatterns[id];
const time = record => Date.parse(record.updatedAt || record.createdAt || '');
const negativeSuffix = /^(?:은|는|이|가|을|를|도|만)?\s*(?:말고|빼고|제외|아닌|없이)/u;

function negativeMatches(question, pattern) {
  return Array.from(question.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`)))
    .some(match => negativeSuffix.test(question.slice(match.index + match[0].length)));
}

function perPersonBudget(question) {
  const matches = Array.from(question.matchAll(/(?:1\s*인(?:당)?|한\s*명당|인당|사람당|1\s*명당)\s*(?:예산|비용|금액|기준)?\s*([\d,]+(?:\.\d+)?)\s*(만\s*원|천\s*원|원)/gu));
  const values = unique(matches.map(match => Number(match[1].replaceAll(',', '')) * ({ 만원: 10000, 천원: 1000, 원: 1 })[match[2].replace(/\s+/gu, '')]));
  return values.length === 1 && integer(values[0], 10_000_000) ? values[0] : undefined;
}

function inferKind(question) {
  const matches = [];
  if (/맛집|음식점|식당|식사|밥집|회식|고깃집|삼겹살|횟집|국밥|저녁|점심/u.test(question)) matches.push('FOOD');
  if (/카페|커피|디저트/u.test(question)) matches.push('CAFE');
  if (/숙소|호텔|숙박|펜션|리조트/u.test(question)) matches.push('STAY');
  if (new RegExp(cultureSearchWords, 'iu').test(question)) matches.push('CULTURE');
  if (/랜드마크|명소|관광지/u.test(question)) matches.push('LANDMARK');
  if (/쇼핑|마트/u.test(question)) matches.push('SHOP');
  if (/레저|체험|스포츠/u.test(question)) matches.push('LEISURE');
  return matches;
}

/** 예산군 has an ambiguous short name. A budget expression should never turn a
 * recommendation into a postcode filter. The full district and clear geographical
 * mentions remain searchable. This only affects locality extraction. */
function localityQuestion(question) {
  return question.replace(/(?<![가-힣a-z0-9])예산(?=$|[^가-힣a-z0-9]|(?:은|는|을|를|의|도|에서|으로|까지|쪽|만)(?=$|[^가-힣a-z0-9]))/gu, (word, index) => {
    const before = question.slice(0, index).trimEnd(), after = question.slice(index + word.length).trimStart();
    const moneyBefore = /(?:1\s*인(?:당)?|인당|총|전체|회식|모임|식사|비용|여행|가족|카페|각자|이번|가용|이|그)$/u.test(before);
    const moneyAfter = /^(?:은|는|을|를|의|도)?\s*(?:\d|얼마|계산|산출|추천|알려|정리|확인|한도|금액|초과|이내|이하)/u.test(after);
    if (moneyBefore || moneyAfter) return '비용';
    const provinceBefore = /(?:충남|충청남도)$/u.test(before);
    const locationAfter = /^(?:에서|으로|까지|근처|주변|쪽|읍|시내|카페|맛집|식당|명소|랜드마크|시장|숙소|호텔)/u.test(after);
    return provinceBefore || locationAfter ? word : '비용';
  });
}

function mentionedRegions(question) {
  const aliases = { 충북: '충청북도?', 충남: '충청남도?', 전북: '전라북도?|전북특별자치도', 전남: '전라남도?', 경북: '경상북도?', 경남: '경상남도?' };
  return groupRegionOptions().filter(region => new RegExp(`(?:^|[^가-힣])(?:${region}(?:특별자치시|특별자치도|광역시|특별시|도)?${aliases[region] ? '|' + aliases[region] : ''})(?=(?:에서|으로|근처|주변|에|의)?(?:$|[^가-힣]))`, 'u').test(question));
}

function inferPurpose(question) {
  if (/손님\s*접대|고객\s*(?:미팅|접대)|거래처/u.test(question)) return 'CLIENT_MEETING';
  if (/회식|직장\s*동료|팀\s*(?:식사|저녁)/u.test(question)) return 'TEAM_DINNER';
  if (/가족|부모님|아이\s*동반/u.test(question)) return 'FAMILY';
  if (/친구/u.test(question)) return 'FRIENDS';
  if (/데이트/u.test(question)) return 'DATE';
  if (/단체\s*여행/u.test(question)) return 'GROUP_TRIP';
  if (/혼자|혼밥/u.test(question)) return 'SOLO';
  return '';
}

export function normalizeVenueKnowledgeRequest(body) {
  check(body && typeof body === 'object' && !Array.isArray(body), 400, 'INVALID_VENUE_KNOWLEDGE_REQUEST');
  const { groupId = '', activityId = '', origin } = body;
  const rawQuestion = body.question ?? body.query ?? '';
  const rawRegion = body.region ?? '', rawDistrict = body.district ?? '';
  const rawKind = body.kind ?? body.category ?? '';
  const people = body.people ?? body.participants;
  const rawRadius = body.radiusMeters ?? (typeof body.radiusKm === 'number' ? body.radiusKm * 1000 : body.radiusKm);
  check((!groupId || identifier(groupId)) && (!activityId || groupId && identifier(activityId))
    && typeof groupId === 'string' && typeof activityId === 'string' && validText(rawQuestion, 500)
    && validText(rawRegion, 100) && validText(rawDistrict, 100) && validText(rawKind, 30)
    && (origin === undefined || validSearchPosition(origin)), 400, 'INVALID_VENUE_KNOWLEDGE_REQUEST');
  const question = clean(rawQuestion);
  const locationText = localityQuestion(question);
  const budgetPrompt = classifyBudgetPrompt(question);
  const normalizedKind = kindAliases[rawKind] || rawKind;
  const kind = ['', 'ALL', '전체'].includes(normalizedKind) ? '' : normalizedKind;
  const cuisine = body.cuisine || '';
  const purpose = body.purpose || inferPurpose(question);
  const requestedPeople = people ?? budgetPrompt.people;
  const budgetPerPerson = body.budgetPerPerson ?? perPersonBudget(question);
  const requiredTags = body.requiredTags ?? [];
  const candidateIds = body.candidateIds ?? [];
  const limit = body.limit ?? 10;
  check((!kind || kinds.includes(kind)) && (!cuisine || cuisines.includes(cuisine)) && (!purpose || purposes.includes(purpose))
    && (requestedPeople === undefined || integer(requestedPeople, 500)) && (budgetPerPerson === undefined || integer(budgetPerPerson, 10_000_000))
    && Array.isArray(requiredTags) && requiredTags.length <= tags.length && requiredTags.every(tag => tags.includes(tag))
    && Array.isArray(candidateIds) && candidateIds.length <= 500 && candidateIds.every(identifier)
    && integer(limit, 30), 400, 'INVALID_VENUE_KNOWLEDGE_REQUEST');
  const explicitLocation = ['', '전체', 'ALL'].includes(rawRegion) ? { region: '', district: '' } : parseGroupLocality(clean(rawRegion));
  const mentioned = mentionedRegions(locationText);
  const districtRegions = !explicitLocation.region && !mentioned.length ? groupRegionOptions().filter(value => requestedPlanningLocality(locationText, value).labels.length > 0) : [];
  const region = explicitLocation.region || (mentioned.length === 1 ? mentioned[0] : districtRegions.length === 1 ? districtRegions[0] : '');
  const locality = region ? requestedPlanningLocality(locationText, region) : { labels: [], issue: '' };
  const districtLabels = unique([...(clean(rawDistrict) || explicitLocation.district || '').split(/\s+/u).filter(Boolean),
    ...(explicitLocation.neighborhood ? [explicitLocation.neighborhood] : []), ...locality.labels]);
  const termMatches = specificPlaceTerms(question, [region, ...districtLabels], false);
  const excludedKinds = [
    ['FOOD', /음식점|식당|맛집/u], ['CAFE', /카페|커피/u], ['STAY', /숙소/u],
    ['CULTURE', /문화시설/u], ['LANDMARK', /랜드마크|명소/u], ['SHOP', /쇼핑/u], ['LEISURE', /레저/u],
  ].filter(([, pattern]) => negativeMatches(question, pattern)).map(([id]) => id);
  const inferredKinds = unique([...inferKind(question), ...termMatches.map(term => term.type === 'CULTURE' ? 'CULTURE' : term.kind).filter(Boolean)]).filter(id => !excludedKinds.includes(id));
  const distance = requestedPlaceDistance(question);
  const radiusMeters = rawRadius ?? distance.radiusMeters ?? (distance.nearby && origin ? 5000 : undefined);
  check(radiusMeters === undefined || integer(radiusMeters, 20000), 400, 'INVALID_VENUE_KNOWLEDGE_REQUEST');
  const issues = [];
  if (mentioned.length > 1 || mentioned.length === 1 && region && !mentioned.includes(region)) issues.push('추천할 지역을 한 곳으로 정해 주세요.');
  if (districtRegions.length > 1 && !region) issues.push('시·군·구 이름이 여러 시·도에 있어요. 추천할 시·도를 골라 주세요.');
  if (locality.issue) issues.push(locality.issue);
  if (distance.issue) issues.push(distance.issue);
  if (radiusMeters !== undefined && !origin || distance.nearby && !origin) issues.push('거리 조건에 사용할 출발 위치를 선택해 주세요.');
  if (districtLabels.length && !region) issues.push('시·도를 먼저 선택해 주세요.');
  if (kind && inferredKinds.length && !inferredKinds.includes(kind)) issues.push('장소 종류와 검색 문장에 적힌 조건을 확인해 주세요.');
  const fishAlternative = /(?:^|[^가-힣])회(?:냐|나|이냐|랑|와|과|를|로|는|먹|\s|$)/u.test(question);
  const inferredCuisine = unique([...budgetPrompt.categories.filter(id => ['PORK', 'BEEF', 'MEAT', 'FISH'].includes(id)), ...(fishAlternative && !negativeMatches(question, /(?:^|[^가-힣])회/u) ? ['FISH'] : [])]);
  const selectedCuisines = cuisine ? [cuisine] : inferredCuisine;
  const excludedCuisines = unique([...cuisines.filter(id => negativeMatches(question, cuisinePattern(id))), ...(negativeMatches(question, /(?:^|[^가-힣])회/u) ? ['FISH'] : [])]);
  const excludedTerms = [...question.matchAll(/([가-힣a-zA-Z0-9]+?)\s*(?:말고|빼고|제외|아닌|없이)/gu)]
    .flatMap(match => specificPlaceTerms(match[1], [], false));
  if (kind && excludedKinds.includes(kind) || cuisine && excludedCuisines.includes(cuisine)) issues.push('제외한 장소 종류와 선택한 조건이 충돌해요.');
  if (cuisine && inferredCuisine.length && !inferredCuisine.includes(cuisine) && cuisine !== 'MEAT') issues.push('음식 종류와 검색 문장의 조건을 확인해 주세요.');
  const inferredTags = [];
  if (/조용|한적/u.test(question)) inferredTags.push('QUIET');
  if (/주차/u.test(question) && !/주차\s*(?:상관없|필요\s*없|없이|제외)/u.test(question)) inferredTags.push('PARKING');
  if (/아이\s*동반|어린이\s*동반/u.test(question)) inferredTags.push('CHILD_FRIENDLY');
  if (/걷기\s*부담|적게\s*걷/u.test(question)) inferredTags.push('LOW_WALK');
  if (/단체\s*(?:이용|석|예약)|대가족/u.test(question)) inferredTags.push('GROUP_FRIENDLY');
  return { groupId, activityId, question, region, districtLabels, kinds: kind ? [kind] : inferredKinds, excludedKinds,
    cuisines: selectedCuisines, excludedCuisines, purpose, people: requestedPeople ?? null, peopleSource: requestedPeople === undefined ? null : 'REQUEST', budgetPerPerson: budgetPerPerson ?? null,
    budgetCategories: unique([...budgetPrompt.categories, ...selectedCuisines.filter(id => category(id))]), nights: budgetPrompt.nights ?? 1,
    origin: origin ? { lat: origin.lat, lng: origin.lng } : null, radiusMeters: radiusMeters ?? null,
    requiredTags: unique([...requiredTags, ...inferredTags]), candidateIds: unique(candidateIds), candidateIdsSpecified: body.candidateIds !== undefined, terms: termMatches, excludedTerms,
    alternatives: /또는|혹은|이나\s|거나\s|냐\s|둘\s*중|(?:고기|회|삼겹살|갈비|한우)나\s/u.test(question), limit, issues };
}

function cuisineMatches(place, requested) {
  if (!requested.length) return true;
  const kind = placeDisplayKind(place);
  if (kind !== 'FOOD' && kind !== 'CAFE') return false;
  const description = [place.name, place.description, ...(place.tags || [])].filter(Boolean).join(' ');
  return requested.some(id => {
    if (id === 'CAFE') return kind === 'CAFE';
    if (id === 'MEAL') return kind === 'FOOD';
    if (kind !== 'FOOD') return false;
    return (id === 'MEAT' ? ['PORK', 'BEEF', 'MEAT'] : [id]).some(key => cuisinePattern(key)?.test(description));
  });
}

function matches(place, criteria, selected) {
  if (criteria.candidateIdsSpecified && !selected.has(place.id)) return false;
  const kind = placeDisplayKind(place);
  if (criteria.region && interestPlaceRegion(place) !== criteria.region) return false;
  if (!isInPlanningLocality({ area: place.area || '', address: place.address || '' }, criteria.districtLabels)) return false;
  if (criteria.kinds.length && !criteria.kinds.includes(kind)) return false;
  if (criteria.excludedKinds.includes(kind)) return false;
  const hasCuisineRequirement = criteria.cuisines.length > 0 && (!criteria.kinds.length || criteria.kinds.length === 1 || kind === 'FOOD');
  if (hasCuisineRequirement && !cuisineMatches(place, criteria.cuisines)) return false;
  if (criteria.excludedCuisines.length && cuisineMatches(place, criteria.excludedCuisines)) return false;
  if (criteria.excludedTerms.some(term => (!term.kind || term.kind === place.kind || term.type === 'CULTURE' && kind === 'CULTURE') && specificPlaceMatches(place, [term]))) return false;
  const terms = criteria.terms.filter(term => !term.kind || term.kind === place.kind || (term.type === 'CULTURE' && kind === 'CULTURE'));
  if (criteria.alternatives) {
    const cuisineTerms = terms.filter(term => term.type === 'CUISINE');
    if (cuisineTerms.length && !cuisineTerms.some(term => specificPlaceMatches(place, [term]))) return false;
    if (!specificPlaceMatches(place, terms.filter(term => term.type !== 'CUISINE'))) return false;
  } else if (terms.length && !specificPlaceMatches(place, terms)) return false;
  if (criteria.radiusMeters !== null && (!place.locationVerified || !validSearchPosition(place))) return false;
  return true;
}

function indexByPlace(records) {
  const indexed = new Map();
  for (const record of records || []) {
    if (!indexed.has(record.placeId)) indexed.set(record.placeId, []);
    indexed.get(record.placeId).push(record);
  }
  return indexed;
}

function uniqueAuthorRatings(structured, posts) {
  const authors = new Map();
  for (const entry of [...posts, ...structured]) {
    if (!entry.authorId || entry.withdrawnAt || !Number.isFinite(entry.rating) || entry.rating < 1 || entry.rating > 5) continue;
    const previous = authors.get(entry.authorId);
    if (!previous || (time(entry) || 0) >= (time(previous) || 0)) authors.set(entry.authorId, entry);
  }
  return [...authors.values()];
}

function budgetCategory(place, criteria) {
  const kind = placeDisplayKind(place);
  if (kind === 'CAFE') return 'CAFE';
  if (kind === 'STAY') return 'STAY';
  if (kind === 'CULTURE' || kind === 'LEISURE') return 'ACTIVITY';
  if (kind !== 'FOOD') return '';
  const observed = classifyBudgetPrompt([place.name, place.description, ...(place.tags || [])].filter(Boolean).join(' ')).categories;
  return ['PORK', 'BEEF', 'FISH', 'MEAT'].find(id => observed.includes(id)) || criteria.cuisines.find(id => id !== 'CAFE' && category(id)) || 'MEAL';
}

function searchPreferenceIndex(preferences) {
  const records = new Map();
  if (!preferences?.enabled) return records;
  for (const row of preferences.searches || []) {
    const locality = parseGroupLocality(row.region || '');
    if (!locality.region || (!kinds.includes(row.category) && row.category !== 'ALL') || !Number.isInteger(row.count) || row.count <= 0) continue;
    const key = `${locality.region}:${row.category}`;
    if (!records.has(key)) records.set(key, new Map());
    const values = records.get(key);
    const terms = locality.district ? locality.district.split(/\s+/u) : [];
    const entryKey = `${terms.join(' ')}:${row.cuisine || 'ALL'}`;
    const entry = values.get(entryKey) || { terms, cuisine: row.cuisine || 'ALL', count: 0 };
    entry.count = Math.min(10, entry.count + row.count);
    values.set(entryKey, entry);
  }
  return records;
}

function relevantSearchCount(place, index) {
  const province = interestPlaceRegion(place);
  const values = [...(index.get(`${province}:${placeDisplayKind(place)}`)?.values() || []), ...(index.get(`${province}:ALL`)?.values() || [])];
  return Math.min(10, values.filter(record => isInPlanningLocality({ area: place.area || '', address: place.address || '' }, record.terms)
    && (record.cuisine === 'ALL' || cuisineMatches(place, [record.cuisine]))).reduce((sum, record) => sum + record.count, 0));
}

/** A member's dated per-person menu entry is separate from a settlement-based
 * category forecast. Do not convert amounts per dish, serving, bottle or gram. */
function recordedMenuPrice(records, now) {
  const latestAllowed = new Date(now).toISOString().slice(0, 10);
  const oldestAllowed = new Date(now - 90 * 86_400_000).toISOString().slice(0, 10);
  const items = [];
  for (const record of records) {
    const text = clean(record.priceText);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(record.checkedOn || '') || !Number.isFinite(Date.parse(record.checkedOn)) || new Date(record.checkedOn).toISOString().slice(0, 10) !== record.checkedOn
      || record.checkedOn < oldestAllowed || record.checkedOn > latestAllowed) continue;
    if (!/^(?:1\s*인(?:당)?|인당|1\s*명당)\s*[\d,]+(?:\.\d+)?\s*(?:만\s*원|천\s*원|원)$/u.test(text)) continue;
    const amount = perPersonBudget(text);
    if (amount) items.push({ amount, name: record.name, checkedOn: record.checkedOn });
  }
  items.sort((a, b) => a.amount - b.amount || b.checkedOn.localeCompare(a.checkedOn) || a.name.localeCompare(b.name, 'ko'));
  return items[0] || null;
}

const budgetFit = (limit, estimated) => limit >= estimated ? 0.9 : 0.5 * limit / estimated;

const semanticDocumentLimit = 512;

/** The catalogue text is independent of a user's private venue history.
 * Authorization still comes from venueEvidence.forRanking. */
export function venuePlaceDocument(place) {
  if (!identifier(place?.id)) return null;
  const text = [place.name, place.hook, place.description, ...(Array.isArray(place.tags) ? place.tags : [])]
    .filter(value => typeof value === 'string' && value.trim()).join(' ');
  const sourceStamp = placeVectorStamp(place);
  return text ? { kind: 'place', id: place.id, groupId: '', activityId: '', text, sourceStamp } : null;
}

function venueMetadataDocument(kind, row, text) {
  if (!identifier(row?.id) || !identifier(row.groupId) || row.activityId && !identifier(row.activityId) || row.withdrawnAt || !text) return null;
  const sourceStamp = assessmentVectorStamp(row);
  return { kind, id: row.id, groupId: row.groupId, activityId: row.activityId || '', text, sourceStamp };
}

/** Member identity, free-text review notes and photos never enter these venue vectors. The
 * recommendation can compare the already authorized structured context. */
export function venueReviewDocument(review) {
  const labels = [
    ...(Array.isArray(review?.purposes) ? review.purposes.map(value => purposeLabels[value]) : []),
    ...(Array.isArray(review?.experienceTags) ? review.experienceTags.map(value => tagLabels[value]) : []),
  ].filter(value => typeof value === 'string');
  return venueMetadataDocument('venue-review', review, [...new Set(labels)].join(' '));
}

export function venueMenuDocument(menu) {
  const text = [menu?.name, menu?.priceText].filter(value => typeof value === 'string' && value.trim()).join(' ');
  return venueMetadataDocument('venue-menu', menu, text);
}

/** The evidence service is the sole source of authorized records. It validates the
 * account and requested group/activity before exposing the canonical catalogue. */
export function createVenueKnowledge({ venueEvidence, estimateBudget, now = Date.now, semanticKnowledge }) {
  function recommend(uid, body) {
    check(identifier(uid), 401, 'UNAUTHENTICATED');
    let criteria = normalizeVenueKnowledgeRequest(body);
    const source = venueEvidence.forRanking(uid, { groupId: criteria.groupId || undefined, activityId: criteria.activityId || undefined });
    if (!criteria.region && !criteria.origin && criteria.groupId && criteria.question && !criteria.candidateIdsSpecified && clean(source.groupRegion) && validText(source.groupRegion, 100)) {
      const province = parseGroupLocality(source.groupRegion).region;
      const region = requestedPlanningLocality(localityQuestion(criteria.question), province).labels.length ? province : source.groupRegion;
      criteria = { ...normalizeVenueKnowledgeRequest({ ...body, region }), regionSource: 'GROUP_REGION' };
    }
    if (criteria.people === null && criteria.groupId && criteria.activityId && integer(source.activityPeople, 500)) {
      criteria = { ...criteria, people: source.activityPeople, peopleSource: 'APPOINTMENT_JOINED' };
    }
    const reviews = indexByPlace(source.reviews), postRatings = indexByPlace(source.postRatings), menus = indexByPlace(source.menus);
    const publicRatings = new Map((source.publicRatings || []).filter(record => integer(record.count, 1_000_000) && record.count >= 3 && Number.isFinite(record.average) && record.average >= 1 && record.average <= 5).map(record => [record.placeId, record]));
    const preferences = criteria.groupId ? null : source.preferences;
    const saved = new Set(preferences?.enabled ? preferences.savedPlaceIds : []);
    const visits = indexByPlace(preferences?.enabled ? preferences.visits : []);
    const searches = searchPreferenceIndex(preferences);
    const selected = new Set(criteria.candidateIds);
    const completed = new Map();
    if (criteria.groupId) for (const activity of source.completedAppointments || []) {
      for (const id of new Set(activity.placeIds || [])) completed.set(id, (completed.get(id) || 0) + 1);
    }
    const estimates = new Map();
    const note = '추천 점수는 조건과 확인 가능한 기록에 따른 상대적 점수예요. 별점과 다르며 미확인 정보는 직접 확인이 필요해요.';
    if (criteria.issues.length) return { criteria, candidates: [], budget: [], note };

    function estimate(id) {
      if (!id || !criteria.people) return null;
      if (!estimates.has(id)) {
        const request = { people: criteria.people, lines: [{ id, ...(id === 'STAY' && criteria.nights > 1 && { quantity: automaticBudgetQuantity(id, criteria.people, criteria.nights) }) }], reservePercent: 0 };
        // Group-wide category estimates use the same scoped settlement calculation as
        // the existing budget tool. They never claim the candidate venue's actual price.
        let result;
        if (criteria.groupId && estimateBudget) {
          try { result = estimateBudget(criteria.groupId, criteria.activityId, uid, request); }
          catch (error) {
            // Activity-only spaces may require choosing a particular appointment first.
            if (criteria.activityId || error.code !== 'P0002') throw error;
          }
        }
        result ??= calculateBudgetEstimate(request);
        const line = result.lines[0];
        const history = line.source === 'history' && line.sample?.count > 0 && !line.sample.examples;
        const sourceLabel = history ? '모임 정산 기록' : line.sample?.examples ? '모임 예시 정산' : '계획 참고 단가';
        estimates.set(id, { category: id, label: line.label, source: sourceLabel, scope: 'CATEGORY', people: result.people, peopleSource: criteria.peopleSource, unit: line.unit, quantity: line.quantity, unitPrice: line.unitPrice,
          perPerson: result.perPerson, total: result.total, ...(history && { sample: line.sample }),
          description: `${criteria.peopleSource === 'APPOINTMENT_JOINED' ? `현재 약속에서 참석으로 표시한 ${criteria.people}명 기준이에요. ` : ''}분류별 예상 금액이며 이 장소의 확정 메뉴·가격은 별도로 확인해야 해요.` });
      }
      return estimates.get(id);
    }

    const candidates = [], matchedPlaces = [];
    for (const place of source.places || []) {
      if (!matches(place, criteria, selected)) continue;
      const rawDistance = criteria.origin && place.locationVerified && validSearchPosition(place)
        ? searchDistanceMeters(criteria.origin, place) : null;
      if (criteria.radiusMeters !== null && (rawDistance === null || rawDistance > criteria.radiusMeters)) continue;
      const distanceMeters = rawDistance === null ? null : Math.round(rawDistance);
      matchedPlaces.push({ place, distanceMeters });
    }
    // Hard filters and the live account/group/appointment access check above
    // constrain the batch. Catalogue vectors remain separate from scoped
    // review and menu vectors. Only currently authorized metadata is compared.
    const semanticDocuments = [], documentsByPlace = new Map();
    function collectSemantic(placeId, document) {
      if (!document || semanticDocuments.length >= semanticDocumentLimit) return;
      semanticDocuments.push(document);
      if (!documentsByPlace.has(placeId)) documentsByPlace.set(placeId, []);
      documentsByPlace.get(placeId).push(document);
    }
    if (criteria.question && semanticKnowledge) {
      for (const { place } of matchedPlaces) {
        collectSemantic(place.id, venuePlaceDocument(place));
        if (semanticDocuments.length >= semanticDocumentLimit) break;
      }
      for (const { place } of matchedPlaces) {
        for (const review of reviews.get(place.id) || []) collectSemantic(place.id, venueReviewDocument(review));
        for (const menu of menus.get(place.id) || []) collectSemantic(place.id, venueMenuDocument(menu));
        if (semanticDocuments.length >= semanticDocumentLimit) break;
      }
    }
    const semantic = criteria.question && semanticKnowledge?.forQuery(criteria.question, { documents: semanticDocuments });
    for (const { place, distanceMeters } of matchedPlaces) {
      const structured = (reviews.get(place.id) || []).filter(review => !review.withdrawnAt);
      const ratings = uniqueAuthorRatings(structured, postRatings.get(place.id) || []);
      const experience = uniqueAuthorRatings(structured, []);
      const evidence = [], unknowns = [];
      const components = {};
      const component = (name, value, known) => { components[name] = { value: round(value * 100), known, weight: weights[name] }; };
      const average = ratings.length ? round(ratings.reduce((sum, record) => sum + record.rating, 0) / ratings.length) : null;
      const publicRating = publicRatings.get(place.id) || { average: null, count: 0 };
      const smoothRating = (mean, count) => (count * mean / 5 + 3 * 0.5) / (count + 3);
      const scopedScore = average === null ? null : smoothRating(average, ratings.length);
      const publicScore = publicRating.average === null ? null : smoothRating(publicRating.average, publicRating.count);
      // Public aggregate contributors may overlap with the scoped reviewers. Use the
      // scoped aggregate when available and display the public aggregate separately.
      const ratingScore = scopedScore ?? publicScore ?? 0.5;
      component('rating', ratingScore, scopedScore !== null || publicScore !== null);
      const ratingScope = criteria.groupId ? 'GROUP' : 'PERSONAL';
      if (average !== null) evidence.push({ type: 'rating', scope: ratingScope, label: `${criteria.groupId ? '모임' : '내'} 후기 별점 평균 ${average} (${ratings.length}명)`, count: ratings.length, average });
      else unknowns.push(criteria.groupId ? '모임 후기 별점' : '내 후기 별점');
      if (publicRating.count) evidence.push({ type: 'rating', scope: 'PUBLIC', label: `공개에 동의한 후기 별점 평균 ${round(publicRating.average)} (${publicRating.count}명)`, count: publicRating.count, average: round(publicRating.average) });

      const situationScores = [];
      if (criteria.purpose) {
        const related = experience.filter(record => record.purposes?.includes(criteria.purpose));
        if (related.length) {
          const recommended = related.filter(record => record.recommended).length;
          situationScores.push((recommended + 1) / (related.length + 2));
          evidence.push({ type: 'purpose', label: `${purposeLabels[criteria.purpose]} 후기 ${related.length}명 · 추천 ${recommended}명`, count: related.length });
        } else unknowns.push(`${purposeLabels[criteria.purpose]} 목적 후기`);
      }
      for (const tag of criteria.requiredTags) {
        const count = experience.filter(record => record.experienceTags?.includes(tag)).length;
        if (count) {
          situationScores.push((count + 1) / (count + 2));
          evidence.push({ type: 'experience', label: `${tagLabels[tag]} 경험 표시 ${count}명`, count });
        } else unknowns.push(tagLabels[tag]);
      }
      const requestedSituation = Number(Boolean(criteria.purpose)) + criteria.requiredTags.length;
      component('situation', requestedSituation ? (situationScores.reduce((sum, value) => sum + value, 0) + 0.5 * (requestedSituation - situationScores.length)) / requestedSituation : 0.5, situationScores.length > 0);
      if (criteria.people && criteria.people > 1) unknowns.push(`${criteria.people}명 예약·좌석 가능 여부`);

      component('distance', distanceMeters === null ? 0.5 : 1 / (1 + distanceMeters / (criteria.radiusMeters || 5000)), distanceMeters !== null);
      if (distanceMeters !== null) evidence.push({ type: 'distance', label: `출발지에서 직선 거리 약 ${distanceMeters.toLocaleString('ko-KR')}m`, meters: distanceMeters });
      else if (criteria.origin) unknowns.push('확인된 장소 좌표');

      const budget = estimate(budgetCategory(place, criteria));
      const menu = (menus.get(place.id) || []).filter(item => item.priceText && !item.withdrawnAt).sort((a, b) => (time(b) || 0) - (time(a) || 0));
      const menuPrice = recordedMenuPrice(menu, now());
      // Use a fresh explicitly per-person menu entry first. Otherwise category spending
      // can inform the estimate, while ordinary reference prices remain neutral.
      const categoryBudgetKnown = budget?.sample?.count >= 2;
      const budgetBasis = menuPrice ? menuPrice.amount : categoryBudgetKnown ? budget.perPerson.mid : null;
      const budgetKnown = budgetBasis !== null && criteria.budgetPerPerson !== null;
      component('budget', budgetKnown ? budgetFit(criteria.budgetPerPerson, budgetBasis) : 0.5, budgetKnown);
      if (budget && criteria.budgetPerPerson && budget.perPerson.low > criteria.budgetPerPerson) unknowns.push('분류별 예상 금액이 입력 예산을 넘어요. 실제 가격 확인이 필요해요.');
      if (menuPrice) {
        evidence.push({ type: 'menuPrice', label: `${menuPrice.name} 1인 ${menuPrice.amount.toLocaleString('ko-KR')}원 (회원 확인 기록)`, amount: menuPrice.amount, checkedOn: menuPrice.checkedOn });
        if (criteria.budgetPerPerson && menuPrice.amount > criteria.budgetPerPerson) unknowns.push('회원이 확인한 1인 메뉴가 입력 예산을 넘어요.');
        unknowns.push('현재 가격·음료·추가 비용');
      } else if (criteria.budgetPerPerson) unknowns.push('이 장소의 1인 이용 금액');
      for (const item of menu.slice(0, 3)) evidence.push({ type: 'menu', label: `${item.name}: ${item.priceText} (회원 제공)`, ...(item.checkedOn && { checkedOn: item.checkedOn }) });

      const visitCount = unique((visits.get(place.id) || []).filter(visit => ['SELF_CONFIRMED', 'ARRIVAL'].includes(visit.source)).map(visit => visit.day)).length;
      const completedCount = completed.get(place.id) || 0;
      const searchCount = relevantSearchCount(place, searches);
      const affinity = Number(saved.has(place.id)) * 0.2 + Math.min(5, visitCount) * 0.04
        + Math.min(5, completedCount) * 0.05 + Math.min(10, searchCount) * 0.005;
      component('preference', Math.min(1, 0.5 + affinity), affinity > 0);
      if (saved.has(place.id)) evidence.push({ type: 'saved', label: '내가 저장한 장소' });
      if (visitCount) evidence.push({ type: 'visit', label: `직접 확인한 방문·도착 기록 ${visitCount}일`, count: visitCount });
      if (completedCount) evidence.push({ type: 'appointment', label: `모임에서 완료한 약속 일정에 포함 ${completedCount}회`, count: completedCount });
      if (searchCount) evidence.push({ type: 'search', label: '내가 검색한 지역·장소 유형과 일치' });

      const score = round(Object.values(components).reduce((sum, entry) => sum + entry.value * entry.weight / 100, 0));
      const coverage = Object.values(components).reduce((sum, entry) => sum + (entry.known ? entry.weight : 0), 0);
      // Semantic context only resolves ties between factual scores. It cannot
      // establish a reservation, a price, or permit an unauthorized candidate.
      const semanticSimilarity = semantic ? Math.max(0, ...(documentsByPlace.get(place.id) || []).map(({ text, sourceStamp, ...identity }) => semantic.similarity(text, identity))) : 0;
      candidates.push({ place, placeId: place.id, score, coverage, ratingScope, ...(semanticSimilarity > 0 && { semanticSimilarity: round(semanticSimilarity * 100) }), rating: { average, count: ratings.length },
        publicRating: { average: publicRating.average === null ? null : round(publicRating.average), count: publicRating.count }, distanceMeters,
        evidence, reasons: evidence.map(item => item.label), unknowns: unique(unknowns), scoreComponents: components, budget, menuPrice });
    }
    candidates.sort((a, b) => b.score - a.score || b.coverage - a.coverage || (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity)
      || (b.semanticSimilarity ?? 0) - (a.semanticSimilarity ?? 0) || a.place.name.localeCompare(b.place.name, 'ko') || a.placeId.localeCompare(b.placeId));
    const ranked = candidates.slice(0, criteria.limit);
    // A valid category estimate can still be made when no matching restaurant is registered.
    const budget = unique([...ranked.map(item => item.budget), ...criteria.budgetCategories.map(estimate)].filter(Boolean));
    return { criteria, candidates: ranked, budget, note };
  }
  return { recommend };
}
