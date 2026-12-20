import type { Place } from '../data';
import { placeAssistantPromptLimit, preparePlaceAssistant } from '../placeAssistantModel.ts';
import { creationBriefTopics, creationCatalogPlaces, type CreationBrief } from './creationPlanner.ts';
import { parseGroupLocality } from './groupRegions.ts';
import { isInPlanningLocality } from '../planningConditions.ts';

const namedPlace = (prompt: string, name: string) => {
  const literal = name.normalize('NFKC').trim().replace(/\s+/gu, ' ').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return literal && new RegExp(`(?:^|[^가-힣a-z0-9])${literal}(?=$|[^가-힣a-z0-9]|(?:에서부터|에서만|에서|으로|까지|주변|근처|쪽|에|로|의|은|는|과|와|랑|하고|가|이|를|을|만|도)(?=$|[^가-힣a-z0-9]))`, 'iu').test(prompt);
};

/** Public, current candidates only. A failed scope never falls back to the whole city. */
export function selectCreationAiCandidates(brief: CreationBrief, places: Place[]): Place[] {
  const base = creationCatalogPlaces(brief, places);
  // Travel can intentionally cross neighborhoods and mix sightseeing, meals, and accommodation.
  if (brief.purpose === 'TRIP') return base;
  if (!['MEETUP', 'OUTING'].includes(brief.purpose) || !base.length) return [];
  const locality = parseGroupLocality(brief.region);
  if (!locality.region) return [];
  const city = creationCatalogPlaces({ region: locality.region }, places);
  const prompt = [brief.prompt, brief.notes].filter(Boolean).join(' ').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const requested = new Set<Place['kind']>(), excluded = new Set<Place['kind']>(), districts = new Set<string>();
  const districtLabels = new Set<string>();
  let hasFocusedSearch = false;
  const namedLodging = new Set<string>();
  const specificScopes: Array<Set<string>> = [];
  // The place assistant bounds a search phrase. Overlap keeps normal district/exclusion phrases
  // intact, and combines constraints across the full authored request instead of dropping its end.
  const windows = prompt ? Array.from({ length: Math.ceil(prompt.length / (placeAssistantPromptLimit - 40)) }, (_, index) =>
    prompt.slice(index * (placeAssistantPromptLimit - 40), index * (placeAssistantPromptLimit - 40) + placeAssistantPromptLimit)) : ['함께 만날 장소'];
  for (const phrase of windows) {
    const scope = preparePlaceAssistant({ prompt: phrase, region: locality.region }, city);
    if (scope.issue || scope.region !== locality.region) return [];
    scope.requestedKinds.forEach(kind => requested.add(kind));
    scope.excluded.forEach(kind => excluded.add(kind));
    if (scope.district) districts.add(scope.district);
    scope.constraints.localityLabels.forEach(label => districtLabels.add(label));
    if (scope.cultureRequested && scope.eligiblePlaces.some(place=>place.kind==='LANDMARK')) requested.add('LANDMARK');
    if (scope.specificTerms.length || scope.cultureRequested) specificScopes.push(new Set(scope.eligiblePlaces.map(place=>place.id)));
    const named = scope.eligiblePlaces.filter(place => namedPlace(phrase, place.name));
    if (named.length || !scope.broadCatalog && !scope.excluded.length) hasFocusedSearch = true;
    named.filter(place => place.kind === 'STAY').forEach(place => namedLodging.add(place.id));
  }
  if (districts.size > 1) return [];
  // Reuse the verified locality labels instead of constructing a second natural-language
  // query. Ordinary verbs such as '만날' may be interpreted as literal venue names.
  const districtIds = districts.size ? new Set(city.filter(place => isInPlanningLocality(place, [...districtLabels])).map(place => place.id)) : null;
  const filtered = base.filter(place => !excluded.has(place.kind) && (!requested.size || requested.has(place.kind))
    && (place.kind !== 'STAY' || requested.has('STAY') || namedLodging.has(place.id))
    && (!districtIds || districtIds.has(place.id)) && specificScopes.every(scope=>scope.has(place.id)));
  const specificInterest = creationBriefTopics(brief).some(topic => !['FAMILY', 'SOCIAL'].includes(topic));
  if (brief.purpose === 'MEETUP' && !requested.size && !hasFocusedSearch && !specificInterest) {
    const casual = filtered.filter(place => place.kind === 'FOOD' || place.kind === 'CAFE');
    if (casual.length) return casual;
  }
  return filtered;
}
