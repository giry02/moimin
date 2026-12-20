import type { Place, PlaceKind } from './data';
import { interestPlaceRegion } from './interestCollectionStore.ts';
import { isInPlanningLocality } from './planningConditions.ts';

export interface PlaceSearchPosition { lat: number; lng: number; name: string }
export interface SpecificPlaceTerm { label: string; aliases: readonly string[]; kind?: PlaceKind; type: 'BRAND' | 'CUISINE' | 'NAME' }
export interface PlaceRecommendationConstraints {
  region: string;
  localityLabels: readonly string[];
  kinds: readonly PlaceKind[];
  terms: readonly SpecificPlaceTerm[];
  origin?: PlaceSearchPosition;
  radiusMeters?: number;
}

// These are search identity aliases, never evidence that a venue has a particular amenity.
const brands: readonly SpecificPlaceTerm[] = [
  { label:'이디야', aliases:['이디야커피','이디야','ediya coffee','ediya'], kind:'CAFE', type:'BRAND' },
  { label:'스타벅스', aliases:['스타벅스','starbucks coffee','starbucks'], kind:'CAFE', type:'BRAND' },
  { label:'메가커피', aliases:['메가mgc커피','메가커피','mega coffee'], kind:'CAFE', type:'BRAND' },
  { label:'컴포즈커피', aliases:['컴포즈커피','컴포즈','compose coffee'], kind:'CAFE', type:'BRAND' },
  { label:'투썸플레이스', aliases:['투썸플레이스','투썸','a twosome place'], kind:'CAFE', type:'BRAND' },
  { label:'빽다방', aliases:['빽다방','paik’s coffee','paiks coffee'], kind:'CAFE', type:'BRAND' },
  { label:'커피빈', aliases:['커피빈','the coffee bean','coffee bean'], kind:'CAFE', type:'BRAND' },
  { label:'블루보틀', aliases:['블루보틀','blue bottle'], kind:'CAFE', type:'BRAND' },
  { label:'할리스', aliases:['할리스커피','할리스','hollys'], kind:'CAFE', type:'BRAND' },
  { label:'폴바셋', aliases:['폴바셋','paul bassett'], kind:'CAFE', type:'BRAND' },
  { label:'탐앤탐스', aliases:['탐앤탐스','tom n toms'], kind:'CAFE', type:'BRAND' },
];
const cuisines: readonly SpecificPlaceTerm[] = [
  ['횟집',['횟집','생선회','회센터','회 전문','회'], 'FOOD'], ['삼겹살',['삼겹살','오겹살','돼지고기','돼지구이'],'FOOD'],
  ['고깃집',['고깃집','고기집','고기','육류','고기요리','구이'],'FOOD'], ['갈비',['갈비'],'FOOD'],
  ['국밥',['국밥','해장국'],'FOOD'], ['초밥',['초밥','스시','sushi'],'FOOD'], ['한정식',['한정식'],'FOOD'],
  ['돈까스',['돈까스','돈가스','돈카츠'],'FOOD'], ['치킨',['치킨','통닭'],'FOOD'], ['피자',['피자','pizza'],'FOOD'],
  ['파스타',['파스타','pasta'],'FOOD'], ['칼국수',['칼국수'],'FOOD'], ['냉면',['냉면'],'FOOD'], ['족발',['족발'],'FOOD'],
  ['곱창',['곱창','막창','대창'],'FOOD'], ['마라탕',['마라탕'],'FOOD'], ['중식',['중식','중국요리','중화요리'],'FOOD'],
  ['한식',['한식','한국요리'],'FOOD'], ['일식',['일식','일본요리'],'FOOD'], ['양식',['양식','서양음식'],'FOOD'],
  ['브런치',['브런치'],'FOOD'], ['베이커리',['베이커리','빵집','제과'],'CAFE'], ['디저트',['디저트'],'CAFE'],
].map(([label, aliases, kind]) => ({label,aliases,kind,type:'CUISINE'} as SpecificPlaceTerm));

const normalizeText = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('ko-KR').replace(/\s+/gu,' ');
const compact = (value: string) => normalizeText(value).replace(/[^가-힣a-z0-9]/gu,'');
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
const wordMention = (text: string, label: string) => new RegExp(`(?:^|[^가-힣a-z0-9])${escapeRegex(normalizeText(label))}(?=$|[^가-힣a-z0-9]|(?:에서|으로|근처|주변|이나|은|는|과|와|랑|이|가|를|을|만|도)(?=$|[^가-힣a-z0-9]))`,'u').test(text);
const excludedMention = (text: string, label: string) => new RegExp(`${escapeRegex(normalizeText(label))}(?:은|는|를|을|도|만)?\\s*(?:말고|빼고|제외|아닌|없이)`,'u').test(text);

/** Names and known food categories remain hard constraints wherever the Kakao or registered list is ranked. */
export function specificPlaceTerms(prompt: string, locationWords: readonly string[] = [], inferName = true): SpecificPlaceTerm[] {
  const text = normalizeText(prompt);
  const known = [...brands, ...cuisines].filter(term => term.aliases.some(alias => {
    if (alias === '회' && /회의|회식/u.test(text)) return false;
    return wordMention(text,alias) && !excludedMention(text,alias);
  }));
  // A specific cuisine also contains a generic one (삼겹살 and 고기); a broader alias adds no information.
  const result = known.filter(term => term.label !== '고깃집' || !known.some(item => ['삼겹살','갈비'].includes(item.label)));
  const quoted = [...text.matchAll(/["“‘']([^"”’']{2,70})["”’']/gu)].map(match => match[1].trim()).filter(Boolean);
  if (quoted.length) return [...result, ...quoted.filter(label => !result.some(term => term.aliases.some(alias => compact(alias) === compact(label)))).map(label => ({ label,aliases:[label],type:'NAME' as const }))];
  if (result.length || !inferName) return result;

  // A concise region + venue-name query must not become an unrestricted category search.
  // Time, atmosphere and other preferences are never guessed as the name of an establishment.
  if (/\d|주차|조용|가격|예산|예약|근사|분위기|예쁘|사진|바다|오션뷰|한적|뷰|풍경|인기|평점|후기|단체|아이|반려|거리|도보|시간|가성비|저렴|한\s*잔|가고|하고 싶|모임|약속|회식|여행|가족|친구|함께|산책|단풍|벚꽃|크리스마스|밤|오픈|영업|근황/u.test(text)) return [];
  let remainder = text;
  const removable = [...locationWords, '카페','커피','맛집','음식점','식당','숙소','호텔','명소','랜드마크','레저','쇼핑','관광지','장소','업체','근처','주변','추천해줘','추천해 주세요','추천해줘요','추천','찾아줘','찾아 주세요','검색해줘','검색','어디','에서','으로'];
  for (const word of removable.filter(Boolean).sort((a,b)=>b.length-a.length)) remainder = remainder.replace(new RegExp(`(^|[^가-힣a-z0-9])${escapeRegex(normalizeText(word))}(?:에서|으로|에|의|은|는)?(?=$|[^가-힣a-z0-9])`,'gu'),'$1 ');
  const words = remainder.match(/[가-힣a-z][가-힣a-z0-9]+/gu) ?? [];
  if (words.length !== 1 || /(?:좋은|가능|있는|없는|보이는|가까운|넓은|편한|할만한|맛있는|괜찮은|가볼|먹을|먹기|즐길|유명한|찾기|주세요|찾아|추천|주세요)$/u.test(words[0])) return [];
  return [{label:words[0],aliases:[words[0]],type:'NAME'}];
}

export function specificPlaceMatches(place: Pick<Place,'name'|'kind'|'description'|'hook'|'tags'>, terms: readonly SpecificPlaceTerm[]): boolean {
  const name = normalizeText(place.name), metadata = [place.description, place.hook, ...(place.tags ?? [])].filter((part):part is string => Boolean(part)).map(normalizeText);
  const categories = metadata.flatMap(part=>part.split('>').map(normalizeText));
  return terms.filter(term=>!term.kind || term.kind===place.kind).every(term => {
    if (term.type === 'BRAND') return term.aliases.some(alias => {
      const normalized = normalizeText(alias);
      return categories.includes(normalized) || new RegExp(`^${escapeRegex(normalized)}(?:$|[\\s(])`,'u').test(name);
    });
    if (term.type === 'NAME') return term.aliases.some(alias=>compact(name).includes(compact(alias)));
    return term.aliases.some(alias => alias === '회'
      ? [name,...metadata].some(field=>wordMention(field,alias) && !/회의|회식/u.test(field))
      : [name,...metadata].some(field=>compact(field).includes(compact(alias))));
  });
}

export function validSearchPosition(value: {lat:number;lng:number} | undefined): value is {lat:number;lng:number} {
  return !!value && Number.isFinite(value.lat) && Number.isFinite(value.lng) && Math.abs(value.lat)<=90 && Math.abs(value.lng)<=180 && !(value.lat===0&&value.lng===0);
}
export function searchDistanceMeters(from: {lat:number;lng:number}, to: {lat:number;lng:number}): number | null {
  if (!validSearchPosition(from)||!validSearchPosition(to)) return null;
  const r=(value:number)=>value*Math.PI/180, lat=r(to.lat-from.lat), lng=r(to.lng-from.lng);
  const a=Math.sin(lat/2)**2+Math.cos(r(from.lat))*Math.cos(r(to.lat))*Math.sin(lng/2)**2;
  return 6371000*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,a))));
}

export function requestedPlaceDistance(prompt: string): { nearby: boolean; radiusMeters?: number; issue?: string } {
  const text = normalizeText(prompt);
  const limits=[...text.matchAll(/(반경\s*)?(\d+(?:\.\d+)?)\s*(킬로미터|킬로|km|미터|m)(?:\s*(이내|以内|안|거리|반경|정도|내))?(?=$|[^가-힣a-z0-9])/giu)].filter(match=>match[1]||match[4]);
  const radii=[...new Set(limits.map(match=>Math.round(Number(match[2])*(/km|킬로/iu.test(match[3])?1000:1))))];
  const nearby=/근처|가까운|가까이|주변|반경|내\s*위치|현재\s*위치|제일\s*가까/u.test(text)||limits.length>0;
  if (radii.length>1) return {nearby,issue:'검색 반경은 한 가지로 정해 주세요.'};
  if (radii.length && (!Number.isFinite(radii[0])||radii[0]<1||radii[0]>20000)) return {nearby,issue:'검색 반경은 1m~20km로 입력해 주세요.'};
  return {nearby,...(radii.length?{radiusMeters:radii[0]}:{})};
}

const businessKinds: Record<string,PlaceKind>={FD6:'FOOD',CE7:'CAFE',AD5:'STAY',AT4:'LANDMARK',CT1:'LEISURE',MT1:'SHOP',CS2:'SHOP',PK6:'SHOP'};
export interface RecommendationBusiness { name:string; area?:string; address:string; category:string; categoryCode:string; lat:number; lng:number }
export function recommendationBusinessKind(business:RecommendationBusiness): PlaceKind | undefined {
  return businessKinds[business.categoryCode] || (/카페|커피/u.test(business.category)?'CAFE':/음식점|식당/u.test(business.category)?'FOOD':/숙박|호텔/u.test(business.category)?'STAY':/문화|레저|스포츠/u.test(business.category)?'LEISURE':/쇼핑|편의점|마트/u.test(business.category)?'SHOP':/명소|관광/u.test(business.category)?'LANDMARK':undefined);
}
export function matchesRecommendationBusiness(business: RecommendationBusiness, criteria: PlaceRecommendationConstraints): boolean {
  const area=business.area||business.address, kind=recommendationBusinessKind(business);
  if ((criteria.region&&interestPlaceRegion({area,address:business.address})!==criteria.region)
    || !isInPlanningLocality({area,address:business.address},criteria.localityLabels)
    || (criteria.kinds.length&&(!kind||!criteria.kinds.includes(kind)))) return false;
  if (criteria.terms.length&&(!kind||!specificPlaceMatches({name:business.name,kind,description:business.category},criteria.terms))) return false;
  if (criteria.origin) {
    const distance=searchDistanceMeters(criteria.origin,business);
    if (distance===null||criteria.radiusMeters!==undefined&&distance>criteria.radiusMeters) return false;
  }
  return true;
}
