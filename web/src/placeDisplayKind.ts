import type { Place, PlaceKind } from './data';

export type TypedPlaceEvidence = Pick<Place,'name'|'description'|'hook'|'tags'|'source'>;
export function hasStructuredCategory(place:TypedPlaceEvidence):boolean { return place.source==='KAKAO'||place.description?.includes('>'); }
const cultureRoot=/^문화(?:,예술|시설|공간)$/u;
const typedCultureCategory=/^(?:박물관|미술관|갤러리|전시관|전시장|영화관|연극극장|공연장(?:,연극극장)?|기념관|도서관|문화센터|문화회관|문화원|아트센터|공연,행사)$/u;
function categoryParts(place:TypedPlaceEvidence):string[] { return (place.description||'').normalize('NFKC').trim().toLocaleLowerCase('ko-KR').replace(/\s+/gu,' ').split('>').map(part=>part.trim()).filter(Boolean); }
export function categorySubtype(place:TypedPlaceEvidence,type:'STAY_TYPE'|'CULTURE'):string {
  const parts=categoryParts(place);
  if(type==='CULTURE') {
    if(typedCultureCategory.test(parts[0]||'')) return parts[0];
    if(!cultureRoot.test(parts[0]||'')) return '';
    const root=parts.findIndex(part=>/^문화\s*시설$/u.test(part));
    return root>=0?parts[root+1]??'':typedCultureCategory.test(parts[1]||'')?parts[1]:'';
  }
  const root=parts.findIndex(part=>/^숙박(?:시설)?$/u.test(part));
  if(root>=0) return parts[root+1]??'';
  // Provider paths without the usual hierarchy may report only the primary type. Do not read a brand leaf as a subtype.
  return parts.find(part=>/^(?:일반|관광|특급|비즈니스)?호텔$|^(?:여관,)?모텔$|^여관$|^펜션$|^리조트$|^게스트하우스$|^호스텔$|^민박$|^hotel$|^motel$/iu.test(part))||'';
}
const cultureFacility=/(?:문화시설|문화공간|문화센터|문화회관|문화원|아트센터|기념관|박물관|미술관|갤러리|전시관|전시장|영화관|영화의전당|공연장|극장|콘서트홀|도서관)(?=$|[^가-힣a-z0-9])|\b(?:museum|art gallery|exhibition hall|cinema|library)\b/iu;
export const cultureAdjacency=/(?:문화시설|문화공간|기념관|박물관|미술관|갤러리|전시관|전시장|영화관|공연장|극장|도서관|문화센터|문화회관|아트센터)\s*(?:앞|옆|인근|근처|주차장|공원|카페|식당|거리|산책로|가는길|버스정류장)/u;
export function isCulturePlace(place:TypedPlaceEvidence):boolean {
  if(hasStructuredCategory(place)) return cultureRoot.test(categoryParts(place)[0]||'')||Boolean(categorySubtype(place,'CULTURE'));
  const evidence=[place.name,...(place.tags??[])];
  return !cultureAdjacency.test(place.name)&&evidence.some(field=>cultureFacility.test(field)&&!cultureAdjacency.test(field));
}

/** Culture is a presentation category, derived from the existing persisted place evidence. */
export type PlaceDisplayKind = PlaceKind | 'CULTURE';
export const placeDisplayKindLabels: Record<PlaceDisplayKind,string> = {
  LANDMARK:'랜드마크', FOOD:'음식점', CAFE:'카페', STAY:'숙소', SHOP:'쇼핑', LEISURE:'레저', CULTURE:'문화시설',
};
export const placeDisplayKinds = ['FOOD','CAFE','STAY','LANDMARK','CULTURE','SHOP','LEISURE'] as const;
export type DisplayablePlace = TypedPlaceEvidence & Pick<Place,'kind'>;
export function placeDisplayKind(place:DisplayablePlace):PlaceDisplayKind {
  return (place.kind==='LEISURE'||place.kind==='LANDMARK')&&isCulturePlace(place)?'CULTURE':place.kind;
}

const cultureSubtypes: ReadonlyArray<[RegExp,string]> = [
  [/박물관|(?<!art )museum/i,'박물관'], [/미술관|갤러리|art gallery|art museum/i,'미술관'], [/전시관|전시장|exhibition hall/i,'전시관'],
  [/영화관|영화의전당|cinema/i,'영화관'], [/공연장|연극극장|콘서트홀|(?<!영화)극장/i,'공연장'],
  [/기념관/i,'기념관'], [/도서관|library/i,'도서관'], [/문화센터|문화회관|문화원|아트센터/i,'문화센터'],
];
function cultureSubtypeLabel(place:DisplayablePlace):string {
  const subtype=categorySubtype(place,'CULTURE');
  if(hasStructuredCategory(place)&&!typedCultureCategory.test(subtype)) return '';
  const evidence = hasStructuredCategory(place) ? [subtype] : [place.name,...(place.tags??[])].filter(field=>cultureFacility.test(field));
  const matches = cultureSubtypes.filter(([pattern])=>evidence.some(field=>pattern.test(field)&&!cultureAdjacency.test(field)));
  return matches.length===1?matches[0][1]:'';
}
export function placeDisplayLabel(place:DisplayablePlace, landmarkLabel='랜드마크'):string {
  const kind=placeDisplayKind(place);
  if(kind==='LANDMARK') return landmarkLabel;
  if(kind!=='CULTURE') return placeDisplayKindLabels[kind];
  const subtype=cultureSubtypeLabel(place);
  return subtype?'문화시설 · '+subtype:'문화시설';
}
