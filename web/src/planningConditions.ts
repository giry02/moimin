import { groupDistrictOptions } from './together/groupRegions.ts';

const escapeRegExp = (value: string) => value.replace(/[$.*+?^{}()|[\]\\]/gu, '\\$&');
const normalize = (value: string) => value.normalize('NFKC').trim();
const localityStem = (value: string) => value.length >= 3 ? value.replace(/[시군구읍면동]$/u, '') : value;
const wordStart = '(?:^|[^가-힣a-zA-Z0-9])';
const wordEnd = '(?=(?:에서부터|에서|으로|까지|주변|근처|쪽|에|로|의|은|는|과|와|랑|를|을|만|도|이|가)?(?:$|[^가-힣a-zA-Z0-9]))';
const ordinaryWords = new Set(['친구', '식구', '누구', '기구', '가구', '출구', '도구', '농구', '배구', '탁구', '축구', '야구', '당구', '낚시', '택시', '전시', '도시', '잠시', '몇시', '당시', '동시', '운동', '이동', '활동', '공동', '진동', '감동', '라면']);

function localityPattern(label: string, region: string) {
  const stem = localityStem(label);
  return [label, ...(stem !== region && stem !== label ? [stem] : [])].map(escapeRegExp).join('|');
}

/** Use locality selection presets even if the catalog has no place in that locality. */
export function requestedPlanningLocality(prompt: string, region: string) {
  const text = normalize(prompt);
  const districts = groupDistrictOptions(region).filter(label => new RegExp(wordStart + '(?:' + localityPattern(label, region) + ')' + wordEnd, 'u').test(text));
  if (districts.length > 1) return { labels: [], issue: '시·군·구가 여러 곳이에요. 찾을 지역을 한 곳으로 정해 주세요.' };
  const labels = [...districts];
  const prefix = districts[0]
    ? '(?:' + localityPattern(districts[0], region) + ')'
    : escapeRegExp(region) + '(?:특별자치시|특별자치도|광역시|특별시|도)?';
  if (region) {
    const location = text.match(new RegExp(wordStart + prefix + '\\s+([가-힣0-9·.]{1,15}(?:동\\d+가|\\d+가|[시군구읍면동리]))' + wordEnd, 'u'))?.[1];
    if (location && !ordinaryWords.has(location) && !labels.includes(location)) labels.push(location);
  }
  return { labels, issue: '' };
}

export function isInPlanningLocality(place: { area: string; address: string }, labels: readonly string[]) {
  const words = new Set(normalize(place.area + ' ' + place.address).split(/[^가-힣0-9·.]+/u).flatMap(word => {
    // Legal dong subdivisions such as 성수동1가 retain their exact label, and also match 성수동.
    const parentDong = word.match(/^([가-힣]+동)\d+가$/u)?.[1];
    return [localityStem(word), ...(parentDong ? [localityStem(parentDong)] : [])];
  }));
  return labels.every(label => words.has(localityStem(label)));
}

const unverifiedGroups: ReadonlyArray<[RegExp, string, readonly string[]]> = [
  [/채식|비건|vegan|vegetarian|할랄|halal/iu, '식단·메뉴', []],
  [/반려|애견|반려견|강아지|고양이|펫\s*동반|pet[\s-]*friendly/iu, '반려동물 동반', ['반려동물']],
  [/휠체어|장애인|유모차|배리어\s*프리|무장애|접근성|wheelchair|계단\s*없|엘리베이터/iu, '휠체어 등 접근성', ['접근성', '이동·접근 편의']],
  [/주차|parking/iu, '주차', []],
  [/영업|운영\s*시간|휴무|24\s*시|새벽|지금[\s\S]{0,10}(?:열|문\s*연)|opening\s*hours/iu, '영업일·운영 시간', ['영업 시간', '영업시간']],
  [/조용|한적|붐비|혼잡|분위기|인기|평점|후기|맛있|가성비|뷰\s*(?:좋|맛집)|경치\s*좋/iu, '후기·분위기·혼잡도', ['후기·분위기', '혼잡도']],
];

export function unverifiedPlanningConditions(prompt: string, existing: readonly string[] = [], preserveExistingLabels = false) {
  const labels = new Set(existing);
  for (const [pattern, label, aliases] of unverifiedGroups) {
    if (!pattern.test(prompt)) continue;
    if (preserveExistingLabels && aliases.some(alias => labels.has(alias))) continue;
    for (const alias of aliases) labels.delete(alias);
    labels.add(label);
  }
  return [...labels];
}

export function requestedPlanningPlaceCount(prompt: string, max = 60) {
  const text = normalize(prompt);
  const matches = [...text.matchAll(/(?:^|[^0-9])(\d+)\s*(?:곳|군데|개)(?=$|[\s.,!?]|[을를은는와과만]|정도|추천|골라|찾아)/gu)];
  const counts = matches.filter(match => !/^(?:은|는|를|을)?\s*(?:제외|빼고|말고)/u.test(text.slice(match.index + match[0].length)))
    .map(match => Number(match[1]));
  const count = counts.length === 1 ? counts[0] : undefined;
  return { count, issue: count !== undefined && (count < 1 || count > max)
    ? `한 번에 1~${max}곳을 찾을 수 있어요. 장소 수를 다시 입력해 주세요.` : '' };
}

export function contradictoryNightCount(prompt: string) {
  const nights = normalize(prompt).match(/(\d+)\s*박\s*(\d+)\s*일/u);
  return nights && Number(nights[1]) + 1 !== Number(nights[2])
    ? '숙박일과 여행 일수가 맞지 않아요. 예를 들어 2박이면 3일로 입력해 주세요.'
    : '';
}
