import type { Place, PlaceKind } from './data';
import { interestPlaceRegion } from './interestCollectionStore.ts';
import { isInPlanningLocality } from './planningConditions.ts';

export interface PlaceSearchPosition { lat: number; lng: number; name: string }
export interface SpecificPlaceTerm { label: string; aliases: readonly string[]; kind?: PlaceKind; type: 'BRAND' | 'CUISINE' | 'NAME' | 'STAY_TYPE' | 'CULTURE' }
export interface PlaceRecommendationConstraints {
  region: string;
  localityLabels: readonly string[];
  kinds: readonly PlaceKind[];
  terms: readonly SpecificPlaceTerm[];
  origin?: PlaceSearchPosition;
  radiusMeters?: number;
  cultureRequired?: boolean;
  cultureExcluded?: boolean;
  mealRequired?: boolean;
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
  ['분식',['분식'],'FOOD'], ['떡볶이',['떡볶이'],'FOOD'], ['김밥',['김밥'],'FOOD'], ['햄버거',['햄버거','버거','burger'],'FOOD'],
  ['스테이크',['스테이크','steak'],'FOOD'], ['샤브샤브',['샤브샤브','샤브'],'FOOD'],
].map(([label, aliases, kind]) => ({label,aliases,kind,type:'CUISINE'} as SpecificPlaceTerm));
const stayTypes: readonly SpecificPlaceTerm[] = [
  {label:'호텔',aliases:['호텔','hotel'],kind:'STAY',type:'STAY_TYPE'},
  {label:'펜션',aliases:['펜션','팬션','pension'],kind:'STAY',type:'STAY_TYPE'},
  {label:'리조트',aliases:['리조트','resort'],kind:'STAY',type:'STAY_TYPE'},
  {label:'모텔',aliases:['모텔','motel'],kind:'STAY',type:'STAY_TYPE'},
  {label:'게스트하우스',aliases:['게스트하우스','게스트 하우스','guesthouse','guest house'],kind:'STAY',type:'STAY_TYPE'},
  {label:'호스텔',aliases:['호스텔','hostel'],kind:'STAY',type:'STAY_TYPE'},
  {label:'민박',aliases:['민박','홈스테이'],kind:'STAY',type:'STAY_TYPE'},
];
/** Kakao CT1 is saved using the existing LEISURE kind. Older registered museums may be LANDMARK. */
const cultureTypes: readonly SpecificPlaceTerm[] = [
  {label:'박물관',aliases:['박물관','museum'],kind:'LEISURE',type:'CULTURE'},
  {label:'미술관',aliases:['미술관','갤러리','art gallery','art museum'],kind:'LEISURE',type:'CULTURE'},
  {label:'전시관',aliases:['전시관','전시장','전시회','전시','전시시설','exhibition'],kind:'LEISURE',type:'CULTURE'},
  {label:'영화관',aliases:['영화관','영화','cinema'],kind:'LEISURE',type:'CULTURE'},
  {label:'공연장',aliases:['공연장','공연','연극극장','연극','콘서트홀','콘서트'],kind:'LEISURE',type:'CULTURE'},
  {label:'극장',aliases:['극장','영화관','연극극장'],kind:'LEISURE',type:'CULTURE'},
  {label:'도서관',aliases:['도서관','library'],kind:'LEISURE',type:'CULTURE'},
  {label:'문화센터',aliases:['문화센터','문화회관','문화원','아트센터'],kind:'LEISURE',type:'CULTURE'},
];
export const cultureSearchWords = '문화\\s*시설|문화\\s*공간|문화\\s*예술|문화\\s*생활|문화센터|문화회관|문화원|아트센터|박물관|미술관|갤러리|전시관|전시장|전시회|전시|영화관|영화|공연장|공연|연극극장|극장|연극|콘서트홀|콘서트|도서관|museum|art gallery|art museum|exhibition|cinema|library';
type TypedPlaceEvidence = Pick<Place,'name'|'description'|'hook'|'tags'|'source'>;
function hasStructuredCategory(place:TypedPlaceEvidence):boolean { return place.source==='KAKAO'||place.description?.includes('>'); }
function categoryParts(place:TypedPlaceEvidence):string[] { return normalizeText(place.description).split('>').map(part=>part.trim()).filter(Boolean); }
function categorySubtype(place:TypedPlaceEvidence,type:'STAY_TYPE'|'CULTURE'):string {
  const parts=categoryParts(place);
  const root=parts.findIndex(part=>type==='STAY_TYPE'?/^숙박(?:시설)?$/u.test(part):/^문화\s*시설$/u.test(part));
  if (root>=0) return parts[root+1]??'';
  // Provider paths without the usual hierarchy may report only the primary type. Do not read a brand leaf as a subtype.
  return parts.find(part=>type==='STAY_TYPE'?/^(?:일반|관광|특급|비즈니스)?호텔$|^(?:여관,)?모텔$|^여관$|^펜션$|^리조트$|^게스트하우스$|^호스텔$|^민박$|^hotel$|^motel$/iu.test(part):/^(?:박물관|미술관|갤러리|전시관|전시장|영화관|연극극장|공연장|도서관|문화센터|문화회관|아트센터|공연,행사)$/u.test(part))||'';
}
const cultureFacility=/문화시설|문화공간|문화센터|문화회관|문화원|아트센터|박물관|미술관|갤러리|전시관|전시장|영화관|영화의전당|공연장|극장|콘서트홀|도서관|museum|art gallery|exhibition hall|cinema|library/iu;
const cultureAdjacency=/(?:박물관|미술관|갤러리|전시관|전시장|영화관|공연장|극장|도서관|문화센터|문화회관|아트센터)\s*(?:앞|옆|인근|근처|주차장|공원|카페|식당)/u;
export function isCulturePlace(place:TypedPlaceEvidence):boolean {
  if(hasStructuredCategory(place)) return categoryParts(place).some(part=>/^문화(?:,예술|시설|공간)$/u.test(part))||Boolean(categorySubtype(place,'CULTURE'));
  const evidence=[place.name,...(place.tags??[])];
  return !cultureAdjacency.test(place.name)&&evidence.some(field=>cultureFacility.test(field)&&!cultureAdjacency.test(field));
}
export function isSnackPlace(place:TypedPlaceEvidence):boolean {
  const nonMeal=/간식|베이커리|제과|제빵|빵집|도넛|아이스크림|디저트|커피전문점|카페|떡,한과|케이크/u;
  if(hasStructuredCategory(place)) return nonMeal.test(place.description);
  return [place.name,...(place.tags??[])].some(field=>nonMeal.test(field)||/파리바게뜨|파리크라상|뚜레쥬르|던킨|배스킨라빈스|베스킨라빈스|타르트팜/u.test(field));
}
export function appliesSpecificTerm(term:SpecificPlaceTerm,kind:PlaceKind):boolean {
  return !term.kind || term.kind===kind || (term.type==='CULTURE'&&kind==='LANDMARK');
}

const normalizeText = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('ko-KR').replace(/\s+/gu,' ');
const compact = (value: string) => normalizeText(value).replace(/[^가-힣a-z0-9]/gu,'');
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
const wordMention = (text: string, label: string) => new RegExp(`(?:^|[^가-힣a-z0-9])${escapeRegex(normalizeText(label))}(?=$|[^가-힣a-z0-9]|(?:에서|으로|근처|주변|이나|은|는|과|와|랑|이|가|를|을|만|도)(?=$|[^가-힣a-z0-9]))`,'u').test(text);
const excludedMention = (text: string, label: string) => new RegExp(`${escapeRegex(normalizeText(label))}(?:은|는|를|을|도|만)?\\s*(?:말고|빼고|제외|아닌|없이)`,'u').test(text);

/** Names and known food categories remain hard constraints wherever the Kakao or registered list is ranked. */
export function specificPlaceTerms(prompt: string, locationWords: readonly string[] = [], inferName = true): SpecificPlaceTerm[] {
  const text = normalizeText(prompt);
  const known = [...brands, ...cuisines, ...stayTypes, ...cultureTypes].filter(term => term.aliases.some(alias => {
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
  const removable = [...locationWords, '카페','커피','맛집','음식점','식당','식사','밥집','밥','점심','저녁','레스토랑','회식','가정식','숙소','호텔','명소','랜드마크','레저','쇼핑','관광지','문화','문화 시설','문화 공간','문화 예술','문화 생활','문화시설','문화공간','문화예술','문화생활','장소','업체','근처','주변','추천해줘','추천해 주세요','추천해줘요','추천','찾아줘','찾아 주세요','검색해줘','검색','어디','에서','으로'];
  for (const word of removable.filter(Boolean).sort((a,b)=>b.length-a.length)) remainder = remainder.replace(new RegExp(`(^|[^가-힣a-z0-9])${escapeRegex(normalizeText(word))}(?:에서|으로|에|의|은|는)?(?=$|[^가-힣a-z0-9])`,'gu'),'$1 ');
  const words = remainder.match(/[가-힣a-z][가-힣a-z0-9]+/gu) ?? [];
  if (words.length !== 1 || /(?:좋은|가능|있는|없는|보이는|가까운|넓은|편한|할만한|맛있는|괜찮은|가볼|먹을|먹기|즐길|유명한|찾기|주세요|찾아|추천|주세요)$/u.test(words[0])) return [];
  return [{label:words[0],aliases:[words[0]],type:'NAME'}];
}

export function specificPlaceMatches(place: TypedPlaceEvidence & Pick<Place,'kind'>, terms: readonly SpecificPlaceTerm[]): boolean {
  const name = normalizeText(place.name), metadata = [place.description, place.hook, ...(place.tags ?? [])].filter((part):part is string => Boolean(part)).map(normalizeText);
  const categories = metadata.flatMap(part=>part.split('>').map(normalizeText));
  return terms.filter(term=>appliesSpecificTerm(term,place.kind)).every(term => {
    if (term.type === 'BRAND') return term.aliases.some(alias => {
      const normalized = normalizeText(alias);
      return categories.includes(normalized) || new RegExp(`^${escapeRegex(normalized)}(?:$|[\\s(])`,'u').test(name);
    });
    if (term.type === 'NAME') return term.aliases.some(alias=>compact(name).includes(compact(alias)));
    if ((term.type==='STAY_TYPE'||term.type==='CULTURE') && hasStructuredCategory(place)) {
      const subtype=categorySubtype(place,term.type);
      return term.aliases.some(alias=>compact(subtype).includes(compact(alias)));
    }
    if(term.type==='CULTURE'&&cultureAdjacency.test(place.name)) return false;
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
  if (criteria.cultureRequired && (kind==='LEISURE'||kind==='LANDMARK') && business.categoryCode!=='CT1') return false;
  if (criteria.mealRequired && kind==='FOOD' && isSnackPlace({name:business.name,description:business.category,source:'KAKAO'})) return false;
  if (criteria.cultureExcluded && (business.categoryCode==='CT1' || (kind==='LEISURE'||kind==='LANDMARK') && isCulturePlace({name:business.name,description:business.category,source:'KAKAO'}))) return false;
  const terms = !criteria.cultureRequired && kind==='LANDMARK' && business.categoryCode!=='CT1' && !isCulturePlace({name:business.name,description:business.category,source:'KAKAO'})
    ? criteria.terms.filter(term=>term.type!=='CULTURE') : criteria.terms;
  if (terms.length&&(!kind||!specificPlaceMatches({name:business.name,kind,description:business.category,source:'KAKAO'},terms))) return false;
  if (criteria.origin) {
    const distance=searchDistanceMeters(criteria.origin,business);
    if (distance===null||criteria.radiusMeters!==undefined&&distance>criteria.radiusMeters) return false;
  }
  return true;
}
