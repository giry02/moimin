const candidateLimit = 32;
export const groupSearchResultLimit = 6;
const seoulDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const koreanWeekday = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'long' });

const cityAliases = new Map(Object.entries({
  서울특별시: '서울', 서울시: '서울', 부산광역시: '부산', 부산시: '부산', 대구광역시: '대구', 대구시: '대구',
  인천광역시: '인천', 인천시: '인천', 대전광역시: '대전', 대전시: '대전', 울산광역시: '울산', 울산시: '울산',
  세종특별자치시: '세종', 세종시: '세종', 경기도: '경기', 강원특별자치도: '강원', 강원도: '강원',
  충청북도: '충북', 충청남도: '충남', 경상북도: '경북', 경상남도: '경남', 전북특별자치도: '전북', 전라북도: '전북',
  전라남도: '전남', 제주특별자치도: '제주', 제주도: '제주', 광주광역시: '광주',
}));
const cityTokens = [...new Set([...cityAliases.keys(), ...cityAliases.values()].filter(token => token !== '광주'))]
  .sort((a, b) => b.length - a.length).join('|');
const cityBoundary = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${cityTokens})(?=$|[^\\p{L}\\p{N}]|에서|으로|근처|인근|만|의|이나|나|랑|하고|과|와)`, 'gu');
const negation = /^(?:은|는|을|를)?\s*(?:말고|빼고|아닌|아니고|제외)/u;
// Require visible topic evidence only for direct, unambiguous hobby requests.
const explicitInterests = [
  { query: '독서|북클럽|책\\s*(?:토론|읽는|읽기)?', evidence: /독서|북클럽|서점|(?:^|[^\p{L}\p{N}])책(?=$|[^\p{L}\p{N}]|을|이|과|들)/u },
  { query: '보드\\s*게임', evidence: /보드\s*게임/ },
  { query: '배드민턴', evidence: /배드민턴|셔틀콕/ },
  { query: '러닝|조깅|달리기', evidence: /러닝|조깅|달리기/ },
  { query: '테니스', evidence: /테니스/ },
  { query: '등산|산행|트레킹', evidence: /등산|산행|트레킹/ },
  { query: '캠핑|차박', evidence: /캠핑|차박/ },
  { query: '산책', evidence: /산책|걷기/ },
  { query: '카페|커피', evidence: /카페|커피|카공/ },
  { query: '맛집(?:\\s*탐방)?|미식', evidence: /맛집|미식|식사|음식|한식/ },
  { query: '사진(?:\\s*(?:촬영|찍는|찍기|찍을|보는))?|카메라', evidence: /사진|촬영|카메라|필름/ },
  { query: '도예', evidence: /도예/ },
  { query: '언어\\s*교환', evidence: /언어\s*교환|언어\s*교류/ },
];
const groupWords = '소모임|모임|동호회|동아리|클럽|정모|번개';
const interestWords = explicitInterests.map(({ query }) => query).join('|');
const alternatives = new RegExp(`(?:${interestWords})\\s*(?:(?:${groupWords})\\s*)?(?:또는|이나|혹은|나|/)\\s*(?:${interestWords})`, 'u');
const explicitInterestPatterns = explicitInterests.map(({ query, evidence }) => ({
  query: new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${query})\\s*(?:(?:을|를)?\\s*(?:하는|즐기는|같이하는)\\s*)?(?:(?:${groupWords})|$)`, 'u'), evidence,
}));
const topicLabels = Object.freeze({ FOOD: '맛집', CAFE: '카페', BOOK: '독서', TRAVEL: '여행', WALK: '산책', OUTDOOR: '아웃도어', CULTURE: '문화', FAMILY: '가족', PHOTO: '사진', SOCIAL: '친목', SPORTS: '운동', GAME: '게임', LANGUAGE: '언어', MUSIC: '음악', CRAFT: '공예', PETS: '반려동물' });
const asCity = value => cityAliases.get(value) ?? value;
const optionalText = (item, cleanText, limit) => item === undefined ? '' : cleanText(item, limit, false);
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

function publicActivity(value, cleanText) {
  if (value === undefined) return {};
  if (!isObject(value)) return null;
  const title = cleanText(value.title, 95);
  if (!title || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
  const date = new Date(`${value.date}T12:00:00+09:00`);
  if (!Number.isFinite(date.getTime()) || seoulDay.format(date) !== value.date) return null;
  const startTime = value.startTime;
  if (startTime !== undefined && (typeof startTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime))) return null;
  return { nextActivity: { title, date: value.date, weekday: koreanWeekday.format(date), ...(startTime && { startTime }) } };
}

/** Accept only the bounded public card fields used to rank discoverable groups. */
export function normalizeGroupSearchCandidates(rows, cleanText) {
  if (!Array.isArray(rows) || !rows.length || rows.length > candidateLimit) return null;
  const candidates = [];
  const seen = new Set();
  for (const row of rows) {
    if (!isObject(row)) return null;
    const { id, topics = [], subtopics = [] } = row;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(id) || seen.has(id)) return null;
    const name = cleanText(row.name, 100), region = optionalText(row.region, cleanText, 64);
    const district = optionalText(row.district, cleanText, 55), neighborhood = optionalText(row.neighborhood, cleanText, 55);
    const introduction = optionalText(row.introduction, cleanText, 110);
    if (!name || [region, district, neighborhood, introduction].includes(null)) return null;
    if (!Array.isArray(topics) || topics.length > 8 || !topics.every(topic => typeof topic === 'string' && Object.hasOwn(topicLabels, topic))) return null;
    if (!Array.isArray(subtopics) || subtopics.length > 5) return null;
    const cleanSubtopics = subtopics.map(topic => cleanText(topic, 30));
    if (cleanSubtopics.includes(null)) return null;
    const activity = publicActivity(row.nextActivity, cleanText);
    if (!activity) return null;
    seen.add(id);
    candidates.push({ id, name, region, district, neighborhood, introduction, topics: [...new Set(topics)].map(topic => topicLabels[topic]), subtopics: [...new Set(cleanSubtopics)], ...activity });
  }
  return candidates;
}

export function requestedGroupCities(prompt) {
  const normalized = prompt.normalize('NFKC');
  const cities = new Set();
  for (const match of normalized.matchAll(cityBoundary)) {
    const after = normalized.slice(match.index + match[0].length);
    const city = asCity(match[1]);
    if (!negation.test(after)) cities.add(city);
  }
  return cities;
}

export function requestedGroupInterest(prompt) {
  const normalized = prompt.normalize('NFKC');
  if (alternatives.test(normalized)) return undefined;
  const matching = explicitInterestPatterns.filter(({ query }) => {
    const match = query.exec(normalized);
    return match && !negation.test(normalized.slice(match.index + match[0].length));
  });
  return matching.length === 1 ? matching[0].evidence : undefined;
}

export function matchesGroupSearchConditions(candidate, { cities, interest }) {
  if (cities.size && !cities.has(asCity(candidate.region))) return false;
  if (!interest) return true;
  const evidence = [candidate.name, ...candidate.topics, ...candidate.subtopics, candidate.nextActivity?.title].join(' ');
  return interest.test(evidence);
}

export function groupSearchModelInput(prompt, candidates) {
  const todayKst = seoulDay.format(new Date());
  const instruction = '공개 모임 목록에서 사용자 희망에 맞는 모임의 ref 정수만 적합한 순으로 최대 6개 고르세요. 지역·구·동과 명시된 취미가 맞아야 해요. 지역이나 주제가 다른 모임으로 대신 채우지 마세요. 구체적인 날짜·요일·시간의 참석 요청은 공개된 다음 일정의 날짜·요일·시간이 맞을 때만 추천하세요. 반복 활동은 공개 소개에 적힌 정보만 사용하세요. 정원, 참가 자격, 일정, 접근성, 가격을 추측하지 마세요. 조건에 맞는 근거가 없으면 refs는 빈 배열입니다.';
  const groups = candidates.map(({ id, nextActivity, ...group }, index) => ({
    ...group, ref: index + 1, ...(nextActivity?.date >= todayKst ? { nextActivity } : {}),
  }));
  const schema = { type: 'object', additionalProperties: false, required: ['refs'], properties: {
    refs: { type: 'array', items: { type: 'integer', minimum: 1, maximum: groups.length }, maxItems: groupSearchResultLimit },
  } };
  return { instruction, schema, data: { prompt, todayKst, groups }, outputTokens: 112 };
}
