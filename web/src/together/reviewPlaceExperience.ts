import type { Place } from '../data';
import type { TogetherState } from './model';
import { assertMemberRecordWriteAccess } from './memberRecords.ts';
import { addGroupPost, type GroupPostInput } from './groupContent.ts';
import { isPlaceExperienceTags, readPlaceAssessment, upsertPlaceFeedback, type PlaceExperienceTag } from './businessAssessments.ts';

export const MAX_REVIEW_PLACE_EXPERIENCES = 8;
export interface ReviewPlaceExperienceDraft {
  placeId: string;
  sourceVersion: string;
  rating: number;
  note: string;
  recommended: boolean;
  experienceTags: PlaceExperienceTag[];
}
export interface ReviewExperiencePlace {
  place: Place;
  sourceVersion: string;
  source: 'SHARED' | 'CATALOG';
  /** Existing and withdrawn own records are never overwritten by this new-post flow. */
  hasOwnReview: boolean;
  ownReview?: { rating: number; note: string; recommended: boolean; experienceTags: PlaceExperienceTag[]; withdrawn: boolean };
}

const CATALOG_REVIEW_VERSION = 'catalog-review-v1';
export const MAX_REVIEW_PLACE_SEARCH_RESULTS = 12;

/** Only unambiguous, currently public canonical records can be selected for a review. */
function publicReviewCatalogue(places: ReadonlyArray<Place>): Map<string, Place> {
  const counts = new Map<string, number>();
  for (const place of places) counts.set(place.id, (counts.get(place.id) || 0) + 1);
  return new Map(places.filter(place => {
    const status = place as Place & { visibility?: string; publicationStatus?: string };
    return counts.get(place.id) === 1 && !place.personal && typeof place.id === 'string' && Boolean(place.id.trim())
      && typeof place.name === 'string' && Boolean(place.name.trim()) && status.visibility !== 'PRIVATE'
      && !['DRAFT', 'WITHDRAWN', 'HIDDEN'].includes(status.publicationStatus || '');
  }).map(place => [place.id, place]));
}

function isCatalogSelection(draft: ReviewPlaceExperienceDraft): boolean {
  if (typeof draft?.sourceVersion !== 'string') return false;
  try { const version: unknown = JSON.parse(draft.sourceVersion); return Array.isArray(version) && version[0] === CATALOG_REVIEW_VERSION; }
  catch { return false; }
}

/** Shared places by default; other canonical places require an explicit review-only selection. */
export function selectReviewExperiencePlaces(state: TogetherState, actorId: string, groupId: string, places: ReadonlyArray<Place>, activityId?: string,
  selectedCatalogIds: ReadonlyArray<string> = []): ReviewExperiencePlace[] {
  assertMemberRecordWriteAccess(state, actorId, groupId, activityId);
  const group = state.groups.find(item => item.id === groupId)!;
  const activity = activityId ? state.activities.find(item => item.id === activityId && item.groupId === groupId) : undefined;
  const sharedIds = new Set(activity ? [
    ...(activity.journey?.days.flatMap(day => day.places.map(place => place.id)) || []),
    ...(activity.venuePlaceId ? [activity.venuePlaceId] : []), ...(activity.placeCandidateIds || []),
  ] : group.interestPlaceIds || []);
  const ids = [...new Set([...sharedIds, ...selectedCatalogIds])];
  const catalogue = publicReviewCatalogue(places);
  return ids.flatMap(id => {
    const place = catalogue.get(id);
    if (!place) return [];
    const scope = { groupId, ...(activityId ? { activityId } : {}), placeId: id };
    const assessment = readPlaceAssessment(state, actorId, scope, [...places]);
    if (!assessment.canReview) return [];
    const own = assessment.ownReview;
    const source = sharedIds.has(id) ? 'SHARED' as const : 'CATALOG' as const;
    const identity = [actorId, groupId, activityId || null, place.id, place.kind, place.name, place.address || '', place.area];
    return [{ place, source, sourceVersion: JSON.stringify(source === 'CATALOG' ? [CATALOG_REVIEW_VERSION, ...identity] : identity),
      hasOwnReview: Boolean(own), ...(own ? { ownReview: { rating: own.rating, note: own.note, recommended: own.recommended, experienceTags: [...(own.experienceTags || [])], withdrawn: Boolean(own.withdrawnAt) } } : {}) }];
  });
}

/** Text search only returns selectable records. It never shares a candidate or infers a visit. */
export function searchReviewExperiencePlaces(state: TogetherState, actorId: string, groupId: string, places: ReadonlyArray<Place>, query: string,
  activityId?: string): ReviewExperiencePlace[] {
  assertMemberRecordWriteAccess(state, actorId, groupId, activityId);
  if (typeof query !== 'string') return [];
  const normalized = query.normalize('NFKC').trim().toLocaleLowerCase('ko-KR');
  if (!normalized || normalized.length > 120) return [];
  const terms = normalized.split(/\s+/);
  const matches = [...publicReviewCatalogue(places).values()].filter(place => {
    const text = `${place.name} ${place.area} ${place.address || ''}`.normalize('NFKC').toLocaleLowerCase('ko-KR');
    return terms.every(term => text.includes(term));
  }).slice(0, MAX_REVIEW_PLACE_SEARCH_RESULTS);
  const ids = new Set(matches.map(place => place.id));
  const rows = new Map(selectReviewExperiencePlaces(state, actorId, groupId, places, activityId, [...ids]).map(item => [item.place.id, item]));
  return matches.flatMap(place => { const row = rows.get(place.id); return row ? [row] : []; });
}

/** Check fresh space, source and own-record status before any mutation; input body/photos never enter place feedback. */
export function validateReviewPlaceExperiences(state: TogetherState, actorId: string, groupId: string, input: GroupPostInput,
  experiences: ReadonlyArray<ReviewPlaceExperienceDraft>, places: ReadonlyArray<Place>, activityId?: string): void {
  assertMemberRecordWriteAccess(state, actorId, groupId, activityId);
  if (!Array.isArray(experiences) || experiences.length > MAX_REVIEW_PLACE_EXPERIENCES) throw new Error('장소 경험은 한 번에 8곳까지 선택해 주세요.');
  if (experiences.length && input.category !== 'REVIEW') throw new Error('장소 경험은 모임·약속 후기에서 함께 남길 수 있어요.');
  if (!experiences.length) return;
  const selectedCatalogIds = experiences.filter(isCatalogSelection).map(draft => draft.placeId);
  const eligible = new Map(selectReviewExperiencePlaces(state, actorId, groupId, places, activityId, selectedCatalogIds).map(item => [item.place.id, item]));
  const seen = new Set<string>();
  for (const draft of experiences) {
    if (!draft || typeof draft !== 'object' || Object.keys(draft).some(key => !['placeId', 'sourceVersion', 'rating', 'note', 'recommended', 'experienceTags'].includes(key))
      || typeof draft.placeId !== 'string' || seen.has(draft.placeId)) throw new Error('경험을 남길 장소를 중복 없이 다시 확인해 주세요.');
    seen.add(draft.placeId);
    const source = eligible.get(draft.placeId);
    if (!source || source.sourceVersion !== draft.sourceVersion) throw new Error('공유 장소나 검색한 장소·작성 공간이 바뀌었어요. 선택한 장소를 다시 확인해 주세요.');
    if (source.hasOwnReview) throw new Error(`${source.place.name}에 이미 내 평가가 있어요. 기존 평가에서 확인·수정하거나 이번 선택에서 빼 주세요.`);
    if (!Number.isInteger(draft.rating) || draft.rating < 1 || draft.rating > 5 || typeof draft.note !== 'string' || draft.note.length > 2000
      || typeof draft.recommended !== 'boolean' || !Array.isArray(draft.experienceTags) || !isPlaceExperienceTags(draft.experienceTags)) throw new Error(`${source.place.name}의 별점 1~5점과 경험 내용을 확인해 주세요.`);
  }
}

/** Use inside repository.update. A failure leaves both post and all place experiences untouched. */
export function commitReviewPostWithExperiences(state: TogetherState, actorId: string, groupId: string, input: GroupPostInput,
  experiences: ReadonlyArray<ReviewPlaceExperienceDraft>, places: ReadonlyArray<Place>, activityId?: string): string {
  validateReviewPlaceExperiences(state, actorId, groupId, input, experiences, places, activityId);
  const catalogue = publicReviewCatalogue(places);
  const placeRatings = experiences.map(experience => {
    const place = catalogue.get(experience.placeId)!;
    if (place.id.length > 300 || place.name.length > 300) throw new Error('선택한 장소의 이름과 식별자를 다시 확인해 주세요.');
    return { placeId: place.id, placeName: place.name, rating: experience.rating };
  });
  const draft = structuredClone(state);
  const postId = addGroupPost(draft, actorId, groupId, input, activityId);
  if (placeRatings.length) draft.posts.find(post => post.id === postId)!.placeRatings = placeRatings;
  for (const experience of experiences) upsertPlaceFeedback(draft, actorId, { groupId, ...(activityId ? { activityId } : {}), placeId: experience.placeId }, {
    rating: experience.rating, note: experience.note, recommended: experience.recommended, purposes: [],
    experienceTags: [...experience.experienceTags], photos: [], expectedRevision: 0,
  }, [...places]);
  state.posts = draft.posts;
  if (experiences.length) state.placeFeedback = draft.placeFeedback;
  return postId;
}
