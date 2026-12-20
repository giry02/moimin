import { placeDisplayKind, placeDisplayLabel } from './placeDisplayKind.ts';
import { loadBrowserSemanticModel } from './browserSemanticModel.ts';
import type { Place } from './data';
import { publicPlaceRegion } from './homeDiscovery.ts';
import type { GroupSearchAiCandidate } from './planningAiService';
import { isInPlanningLocality, requestedPlanningLocality, requestedPlanningPlaceCount } from './planningConditions.ts';
import { koreaDay, shiftDay, topicOptions } from './together/discovery.ts';
import { groupRegionOptions, parseGroupLocality } from './together/groupRegions.ts';
import { selectPlanningPlaceCatalogue } from './together/planningPlaces.ts';

export type LocalGroupSearchCandidate = GroupSearchAiCandidate;

type SemanticCandidate = { id: string; name: string; summary: string; description: string; topicBoost?: number };
type Encode = (text: string) => Float32Array;

const cityAliases = new Map(Object.entries({
  서울특별시: '서울', 서울시: '서울', 부산광역시: '부산', 부산시: '부산', 대구광역시: '대구', 대구시: '대구',
  인천광역시: '인천', 인천시: '인천', 대전광역시: '대전', 대전시: '대전', 울산광역시: '울산', 울산시: '울산',
  광주광역시: '광주', 광주시: '광주', 세종특별자치시: '세종', 세종시: '세종', 경기도: '경기', 강원특별자치도: '강원', 강원도: '강원',
  충청북도: '충북', 충청남도: '충남', 경상북도: '경북', 경상남도: '경남', 전북특별자치도: '전북', 전라북도: '전북',
  전라남도: '전남', 제주특별자치도: '제주', 제주도: '제주',
}));
const districtAliases = new Map(Object.entries({ 서면: '부산진구', 광안리: '수영구', 남포: '중구', 사직: '동래구', 연산: '연제구' }));
const categoryLabels = new Map<string, string>(topicOptions.map(item => [item.id, item.label]));
const placeKindLabels = { LANDMARK: '명소 전망대 공원', FOOD: '음식점 식당 식사', CAFE: '카페 커피 디저트', STAY: '숙소 호텔 숙박', SHOP: '쇼핑 시장', LEISURE: '레저 체험 액티비티', CULTURE: '문화시설 문화예술' };
const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase('ko-KR').trim();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const start = '(?:^|[^\\p{L}\\p{N}])';
const end = '(?=(?:에서부터|에서만|에서|으로|근처|인근|주변|까지|하고|이나|은|는|과|와|랑|나|의|로|에|가|이|를|을|만|도)?(?:$|[^\\p{L}\\p{N}]))';
const exclusion = /^\s*(?:은|는|을|를)?\s*(?:말고|빼고|제외|아닌|없이)/u;
const mentions = (prompt: string, words: string) => [...prompt.matchAll(new RegExp(`${start}(?:${words})${end}`, 'gu'))]
  .some(match => !exclusion.test(prompt.slice(match.index + match[0].length)));
const cityName = (value: string) => cityAliases.get(value) || parseGroupLocality(value).region;

const interests = [
  ['독서|북클럽|책\\s*(?:읽기|읽는|토론)?', /독서|북클럽|(?:^|[^\p{L}\p{N}])책(?=$|[^\p{L}\p{N}]|을|이|과|들)/u],
  ['보드\\s*게임', /보드\s*게임/u],
  ['배드민턴', /배드민턴|셔틀콕/u],
  ['러닝|조깅|달리기', /러닝|조깅|달리기/u],
  ['테니스', /테니스/u],
  ['등산|산행|트레킹', /등산|산행|트레킹/u],
  ['캠핑|차박', /캠핑|차박/u],
  ['산책', /산책|걷기/u],
  ['카페|커피', /카페|커피/u],
  ['맛집|미식', /맛집|미식|식사|음식|한식/u],
  ['사진|카메라|사진기|렌즈', /사진|촬영|카메라/u],
  ['뜨개질|뜨개|바느질|손뜨개|수예', /뜨개|수예|공예|손작업/u],
  ['도예', /도예/u],
  ['언어\\s*교환', /언어\s*(?:교환|교류)/u],
] as const;

async function loadEncoder(signal?: AbortSignal): Promise<Encode> {
  try {
    const { encode } = await loadBrowserSemanticModel();
    signal?.throwIfAborted();
    return encode;
  } catch {
    signal?.throwIfAborted();
    throw new Error('AI 검색을 준비하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  }
}

function dot(left: Float32Array, right: Float32Array) {
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += left[index] * right[index];
  return sum;
}

function rank(encode: Encode, prompt: string, candidates: readonly SemanticCandidate[], limit: number, minimum: number, range = 2) {
  // The model returns unit embeddings so their dot product is the cosine similarity.
  const query = encode(prompt);
  const results = candidates.map(candidate => {
    const summary = dot(query, encode(candidate.summary));
    const description = dot(query, encode(candidate.description));
    const exactName = candidate.name.length > 2 && mentions(prompt, escape(normalize(candidate.name)));
    return { id: candidate.id, score: summary * .58 + description * .42 + (candidate.topicBoost ?? 0), exactName };
  }).sort((a, b) => Number(b.exactName) - Number(a.exactName) || b.score - a.score);
  const floor = Math.max(minimum, (results[0]?.score ?? 0) - range);
  return results.filter(row => row.exactName || row.score >= floor).slice(0, limit).map(row => row.id);
}

function groupMatchesDate(prompt: string, activity: LocalGroupSearchCandidate['nextActivity']) {
  const relative = mentions(prompt, '오늘') ? 0 : mentions(prompt, '내일') ? 1 : mentions(prompt, '모레') ? 2 : undefined;
  const weekday = prompt.match(/(?:월|화|수|목|금|토|일)요일/u)?.[0];
  const time = prompt.match(/(?:오전|오후)\s*(\d{1,2})\s*시/u);
  if (relative === undefined && !weekday && !time) return true;
  if (!activity || !/^\d{4}-\d{2}-\d{2}$/u.test(activity.date) || activity.date < koreaDay()) return false;
  if (relative !== undefined && activity.date !== shiftDay(koreaDay(), relative)) return false;
  const at = new Date(`${activity.date}T12:00:00+09:00`);
  if (!Number.isFinite(at.getTime()) || (weekday && new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'long' }).format(at) !== weekday)) return false;
  if (time) {
    if (!activity.startTime || Number(time[1]) < 1 || Number(time[1]) > 12) return false;
    if (Number(activity.startTime.slice(0, 2)) !== Number(time[1]) % 12 + (time[0].startsWith('오후') ? 12 : 0)) return false;
  }
  return true;
}

/** The feed provides the current recruiting cards. No model output can add a different group or venue. */
export async function searchLocalGroups(prompt: string, candidates: readonly LocalGroupSearchCandidate[], signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const sentence = normalize(prompt).slice(0, 600);
  if (!sentence || !candidates.length) return [];
  const cityWords = [...new Set([...groupRegionOptions(), ...cityAliases.keys(), ...candidates.map(row => cityName(row.region))])].filter(Boolean);
  const wantedCities = new Set(cityWords.filter(city => mentions(sentence, escape(city))).map(cityName));
  const wantedTopics = interests.filter(([query]) => mentions(sentence, query)).map(([, evidence]) => evidence);
  const allowEitherTopic = /또는|혹은|\s이나\s/u.test(sentence);
  const namedDistrict = (!wantedCities.size || wantedCities.has('부산')) ? [...districtAliases].find(([label]) => mentions(sentence, label)) : undefined;
  const seen = new Set<string>();
  const eligible = candidates.flatMap(row => {
    if (!row.id || !row.name || seen.has(row.id)) return [];
    seen.add(row.id);
    const region = cityName(row.region);
    if (wantedCities.size && !wantedCities.has(region)) return [];
    const { labels, issue } = requestedPlanningLocality(sentence, region);
    const locality = { area: [row.district, row.neighborhood].filter(Boolean).join(' '), address: '' };
    if (issue || !isInPlanningLocality(locality, labels)) return [];
    if (namedDistrict) {
      const [namedPlace, district] = namedDistrict;
      if (region !== '부산' || !isInPlanningLocality(locality, [district])) return [];
      if (![row.name, row.neighborhood, row.nextActivity?.title].some(field => field?.includes(namedPlace))) return [];
    }
    if (!groupMatchesDate(sentence, row.nextActivity)) return [];
    const topics = [...(row.topics ?? []).map(topic => categoryLabels.get(topic) || topic), ...(row.subtopics ?? [])];
    const summary = [row.name, ...topics, row.nextActivity?.title].filter(Boolean).join(' ');
    if (wantedTopics.length && !(allowEitherTopic ? wantedTopics.some(topic => topic.test(summary)) : wantedTopics.every(topic => topic.test(summary)))) return [];
    const topicBoost = wantedTopics.some(topic => topic.test(topics[0] || '')) ? .06 : 0;
    return [{ id: row.id, name: row.name, summary, description: [summary, row.introduction].filter(Boolean).join(' '), topicBoost }];
  });
  if (!eligible.length) return [];
  const encode = await loadEncoder(signal);
  return wantedTopics.length ? rank(encode, sentence, eligible, 6, -1) : rank(encode, sentence, eligible, 6, .24, .12);
}

const seaViewRequest = /오션뷰|바다(?:가|를)?\s*(?:보이|보며|보는|바라보|전망|뷰)|바닷가\s*전망/u;
const seaViewEvidence = /오션뷰|바다\s*전망|바다\s*뷰|바다\s*풍경|바다를\s*바라보|해안(?:을\s*바라보|\s*전망)|해변\s*전망/u;

function placeCandidate(place: Place): SemanticCandidate {
  const summary = [place.name, placeKindLabels[placeDisplayKind(place)], placeDisplayLabel(place), ...(place.tags ?? []), place.hook].filter(Boolean).join(' ');
  return { id: place.id, name: place.name, summary, description: [summary, place.description].filter(Boolean).join(' ') };
}

/** Rank only the caller's currently eligible catalogue IDs using factual public descriptions. */
export async function searchLocalPlaces(prompt: string, region: string, candidateIds: readonly string[], signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const sentence = normalize(prompt).slice(0, 600);
  const city = cityName(region.trim());
  const { labels, issue } = requestedPlanningLocality(sentence, city);
  const { count, issue: countIssue } = requestedPlanningPlaceCount(sentence);
  if (!sentence || !candidateIds.length || issue || countIssue) return [];
  const { placeCatalog } = await import('./data.ts');
  signal?.throwIfAborted();
  const ids = new Set(candidateIds);
  const wantsSeaView = seaViewRequest.test(sentence) && !/오션뷰\s*(?:말고|제외)|바다\s*(?:전망|뷰)\s*(?:말고|제외)/u.test(sentence);
  const localPlaces = placeCatalog.filter(place => ids.has(place.id)
    && (!city || cityName(publicPlaceRegion(place, [])) === city) && isInPlanningLocality(place, labels)
    && (!wantsSeaView || seaViewEvidence.test(placeCandidate(place).description)));
  const eligible = selectPlanningPlaceCatalogue(localPlaces).map(placeCandidate);
  if (!eligible.length) return [];
  const encode = await loadEncoder(signal);
  return rank(encode, sentence, eligible, Math.min(count ?? 12, 12), -1);
}
