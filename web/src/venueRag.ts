import { DAILY_AI_LIMIT_MESSAGE, isRecord, requestJson, ServiceError } from './serviceRequest.ts';
import type { BusinessPurpose, PlaceAssessmentScope, PlaceExperienceTag, PlaceFeedbackInput, PlaceMenuInput } from './together/businessAssessmentTypes';
import type { PlaceSearchPosition } from './placeRecommendationCriteria';

export type VenuePreference = { enabled: boolean; savedPlaceIds: string[]; searches: unknown[]; visits: unknown[]; publicRatingPlaceIds: string[] };
export type VenuePreferenceAction =
  | { action: 'SET_TRACKING'; enabled: boolean }
  | { action: 'SAVE' | 'UNSAVE' | 'VISIT' | 'UNVISIT'; placeId: string }
  | { action: 'SEARCH'; region: string; category: string; cuisine?: string }
  | { action: 'CLEAR' } | { action: 'WITHDRAW_PUBLIC_RATING'; placeId: string };

export type VenueRecommendationRequest = {
  groupId?: string; activityId?: string; region?: string; district?: string; kind?: string; cuisine?: string;
  purpose?: BusinessPurpose; people?: number; budgetPerPerson?: number;
  origin?: Pick<PlaceSearchPosition, 'lat' | 'lng'>; radiusMeters?: number;
  requiredTags?: PlaceExperienceTag[]; question?: string; candidateIds: string[]; limit?: number; mode?: 'retrieve' | 'answer';
};
export type VenueRecommendationCandidate = {
  placeId: string; score: number | null; coverage: number | null;
  rating: { average: number | null; count: number };
  publicRating?: { average: number | null; count: number };
  distanceMeters: number | null; evidence: { type: string; label: string }[];
  unknowns: string[]; budget?: unknown;
};
export type VenueAnswerReference = { ref: number; label: string } & (
  | { kind: 'place'; placeId: string }
  | { kind: 'budget'; category: string }
);
export type VenueAnswer =
  | { mode: 'generated'; modelAvailable: true; answer: string; references: VenueAnswerReference[] }
  | { mode: 'retrieval'; modelAvailable: boolean; reason?: string };
export type VenueRecommendationResult = { candidates: VenueRecommendationCandidate[]; budget?: unknown[]; note: string; issues: string[]; ai?: VenueAnswer };

export function venueCuisineCode(label?: string) {
  if (!label) return undefined;
  return ({ '고깃집':'MEAT','삼겹살':'PORK','갈비':'MEAT','스테이크':'BEEF','횟집':'FISH','한식':'KOREAN','국밥':'KOREAN','한정식':'KOREAN','중식':'CHINESE','마라탕':'CHINESE','일식':'JAPANESE','초밥':'JAPANESE','양식':'WESTERN','파스타':'WESTERN','피자':'WESTERN','치킨':'CHICKEN' } as Record<string,string>)[label];
}
export function inferVenueSituation(prompt: string) {
  const purpose: BusinessPurpose | undefined = /회식|직장.*식사|부서.*식사/u.test(prompt) ? 'TEAM_DINNER'
    : /접대|미팅|손님/u.test(prompt) ? 'CLIENT_MEETING' : /가족/u.test(prompt) ? 'FAMILY'
    : /친구/u.test(prompt) ? 'FRIENDS' : /데이트/u.test(prompt) ? 'DATE' : /혼자/u.test(prompt) ? 'SOLO'
    : /단체.*여행|여행.*단체/u.test(prompt) ? 'GROUP_TRIP' : undefined;
  const people = Number(prompt.match(/(\d{1,3})\s*명/u)?.[1] || 0) || undefined;
  const budgetMatch = prompt.match(/(?:1\s*인(?:당)?|인당|한\s*명당|사람당)\s*(?:예산|비용|금액|기준)?\s*([\d,]+(?:\.\d+)?)\s*(만|천)?\s*원/u);
  const budgetPerPerson = budgetMatch ? Number(budgetMatch[1].replace(/,/gu,'')) * (budgetMatch[2]==='만'?10000:budgetMatch[2]==='천'?1000:1) : undefined;
  const tags: PlaceExperienceTag[] = [];
  if (/조용|한적/u.test(prompt) && !/조용하지\s*않|한적하지\s*않/u.test(prompt)) tags.push('QUIET');
  if (/주차/u.test(prompt) && !/주차\s*(?:상관없|필요\s*없|없이|제외)/u.test(prompt)) tags.push('PARKING');
  if (/아이\s*동반|어린이\s*동반|아이와/u.test(prompt)) tags.push('CHILD_FRIENDLY');
  if (/걷기\s*부담|적게\s*걷|걷기\s*적/u.test(prompt)) tags.push('LOW_WALK');
  if (/단체\s*(?:이용|석|예약)|대가족/u.test(prompt)) tags.push('GROUP_FRIENDLY');
  return { purpose, people, budgetPerPerson:Number.isFinite(budgetPerPerson) ? budgetPerPerson : undefined, tags };
}
const headers = (actor: string) => ({ 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': actor });
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const boundedStrings = (value: unknown, limit = 20) => Array.isArray(value)
  ? value.filter((text): text is string => typeof text === 'string' && Boolean(text.trim())).slice(0, limit) : [];

export function parseVenuePreferences(raw: unknown): VenuePreference {
  if (!isRecord(raw) || typeof raw.enabled !== 'boolean' || !Array.isArray(raw.savedPlaceIds)
      || !Array.isArray(raw.searches) || !Array.isArray(raw.visits)) throw new ServiceError(502, 'invalid-response');
  return { enabled: raw.enabled, savedPlaceIds: boundedStrings(raw.savedPlaceIds, 500), searches: raw.searches, visits: raw.visits, publicRatingPlaceIds: boundedStrings(raw.publicRatingPlaceIds, 500) };
}

export async function fetchVenuePreferences(actor: string, signal?: AbortSignal) {
  return parseVenuePreferences(await requestJson('/api/rag/preferences', { headers: headers(actor), signal }));
}

export async function postVenuePreference(actor: string, action: VenuePreferenceAction, signal?: AbortSignal) {
  return parseVenuePreferences(await requestJson('/api/rag/preferences', {
    method: 'POST', headers: headers(actor), body: JSON.stringify(action), signal,
  }));
}

/** An explanation is useful only if every referenced place or budget is in the displayed result. */
function parseVenueAnswer(raw: unknown, allowedPlaces: Set<string>, budgets: unknown[]): VenueAnswer | undefined {
  if (raw === undefined) return undefined;
  const modelAvailable = isRecord(raw) && raw.modelAvailable === true;
  const invalid: VenueAnswer = { mode:'retrieval', modelAvailable, reason:'INVALID_MODEL_RESULT' };
  if (!isRecord(raw) || typeof raw.modelAvailable !== 'boolean') return invalid;
  if (raw.mode === 'retrieval') return { mode:'retrieval', modelAvailable,
    ...(typeof raw.reason === 'string' && raw.reason.length <= 80 && { reason:raw.reason }) };
  if (raw.mode !== 'generated' || !modelAvailable || typeof raw.answer !== 'string' || !raw.answer.trim()
      || raw.answer.length > 300 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(raw.answer)
      || !Array.isArray(raw.references) || !raw.references.length || raw.references.length > 5) return invalid;
  const allowedBudgets = new Set(budgets.flatMap(budget => isRecord(budget) && typeof budget.category === 'string' && venueBudgetLabel(budget) ? [budget.category] : []));
  const references: VenueAnswerReference[] = [], seen = new Set<number>();
  for (const item of raw.references) {
    if (!isRecord(item) || !Number.isInteger(item.ref) || typeof item.ref !== 'number' || item.ref < 1 || item.ref > 10 || seen.has(item.ref)
        || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 200 || /[\u0000-\u001f\u007f]/u.test(item.label)) return invalid;
    const { ref, label } = item;
    if (item.kind === 'place' && typeof item.placeId === 'string' && allowedPlaces.has(item.placeId)) references.push({ ref, label, kind:'place', placeId:item.placeId });
    else if (item.kind === 'budget' && typeof item.category === 'string' && allowedBudgets.has(item.category)) references.push({ ref, label, kind:'budget', category:item.category });
    else return invalid;
    seen.add(ref);
  }
  return { mode:'generated', modelAvailable:true, answer:raw.answer, references };
}

export function venueAnswerStatus(ai?: VenueAnswer) {
  if (!ai || ai.mode !== 'retrieval') return '';
  if (ai.reason === 'INSUFFICIENT_EVIDENCE') return '';
  if (!ai.modelAvailable || ai.reason === 'MODEL_NOT_CONFIGURED') return 'AI 모델 연결 전이에요. 확인된 기록과 예상 비용을 보여드려요.';
  if (ai.reason === 'DAILY_AI_LIMIT') return DAILY_AI_LIMIT_MESSAGE + ' 확인된 기록과 예상 비용을 먼저 보여드려요.';
  if (ai.reason === 'MODEL_BUSY') return '지금은 AI 설명을 만들기 어려워요. 확인된 기록과 예상 비용을 먼저 보여드려요.';
  if (ai.reason === 'SOURCE_CHANGED') return '추천 근거가 바뀌었어요. 최신 기록을 보여드려요.';
  if (ai.reason === 'INSUFFICIENT_MODEL_EVIDENCE') return 'AI 설명에 사용할 근거가 부족해요. 아래 기록을 확인해 주세요.';
  return 'AI 설명을 만들지 못했어요. 확인된 기록을 보여드려요.';
}

/** The caller's hard-filtered canonical IDs provide a second boundary against unrelated results. */
export function parseVenueRecommendation(raw: unknown, candidateIds: readonly string[]): VenueRecommendationResult {
  if (!isRecord(raw) || !Array.isArray(raw.candidates) || raw.candidates.length > 100) throw new ServiceError(502, 'invalid-response');
  const allowed = new Set(candidateIds), seen = new Set<string>();
  const percentage = (value: unknown) => { const parsed = number(value); return parsed !== null && parsed >= 0 && parsed <= 100 ? parsed : null; };
  const candidates: VenueRecommendationCandidate[] = [];
  for (const item of raw.candidates) {
    if (!isRecord(item) || !isRecord(item.place) || typeof item.place.id !== 'string'
        || !allowed.has(item.place.id) || seen.has(item.place.id)) continue;
    seen.add(item.place.id);
    const parseRating = (raw: unknown) => {
      const rating = isRecord(raw) ? raw : {}, average = number(rating.average), count = Math.max(0, Math.floor(number(rating.count) ?? 0));
      return { average: count > 0 && average !== null && average >= 1 && average <= 5 ? average : null, count };
    };
    candidates.push({
      placeId: item.place.id, score: percentage(item.score), coverage: percentage(item.coverage),
      rating: parseRating(item.rating), publicRating: parseRating(item.publicRating),
      distanceMeters: number(item.distanceMeters), evidence: Array.isArray(item.evidence) ? item.evidence.flatMap(value =>
        isRecord(value) && typeof value.type === 'string' && typeof value.label === 'string'
          ? [{ type: value.type, label: value.label }] : []).slice(0, 15) : [],
      unknowns: boundedStrings(item.unknowns), budget: item.budget,
    });
  }
  const budget = Array.isArray(raw.budget) ? raw.budget.slice(0,20) : [];
  const ai = parseVenueAnswer(raw.ai, seen, budget);
  return { candidates, budget, issues:isRecord(raw.criteria)?boundedStrings(raw.criteria.issues):[], note: typeof raw.note === 'string' ? raw.note : '', ...(ai && { ai }) };
}

export async function recommendVenues(actor: string, criteria: VenueRecommendationRequest, signal: AbortSignal) {
  const raw = await requestJson('/api/rag/places/recommend', { method: 'POST', headers: headers(actor), body: JSON.stringify(criteria), signal }, criteria.mode === 'answer' ? 35_000 : 20_000);
  const parsed = parseVenueRecommendation(raw, criteria.candidateIds);
  if (criteria.mode === 'answer' && !parsed.ai) parsed.ai = { mode:'retrieval', modelAvailable:false, reason:'MODEL_NOT_CONFIGURED' };
  return parsed;
}

export function venueBudgetLabel(value: unknown) {
  if (!isRecord(value) || typeof value.source !== 'string' || !isRecord(value.perPerson) || !isRecord(value.total)) return '';
  const low = number(value.perPerson.low), high = number(value.perPerson.high), totalLow = number(value.total.low), totalHigh = number(value.total.high);
  if (low === null || high === null || totalLow === null || totalHigh === null || low < 0 || low > high || totalLow < 0 || totalLow > totalHigh) return '';
  const won = (n: number) => n.toLocaleString('ko-KR')+'원';
  const sample = isRecord(value.sample) ? number(value.sample.count) : null;
  const quantity = number(value.quantity);
  const unit = typeof value.unit==='string' ? value.unit : '';
  const price = isRecord(value.unitPrice) ? number(value.unitPrice.mid) : null;
  return [`1인 ${won(low)}~${won(high)}`,`합계 ${won(totalLow)}~${won(totalHigh)}`,value.label,value.source,quantity && unit ? `${quantity.toLocaleString('ko-KR')}${unit}` : '',price && unit ? `${unit}당 기준 ${won(price)}`:'',sample ? `근거 ${sample}건` : ''].filter(Boolean).join(' · ');
}

export type VenueAssessmentAction =
  | { action: 'SAVE_FEEDBACK'; scope: PlaceAssessmentScope; input: PlaceFeedbackInput }
  | { action: 'SAVE_MENU'; scope: PlaceAssessmentScope; input: PlaceMenuInput }
  | { action: 'PUBLISH_PUBLIC_RATING'; scope: PlaceAssessmentScope; expectedRevision: number }
  | { action: 'WITHDRAW_FEEDBACK'; scope: PlaceAssessmentScope; expectedRevision: number }
  | { action: 'WITHDRAW_MENU'; scope: PlaceAssessmentScope; expectedRevision: number; menuId: string };

export async function fetchVenueAssessment(actor: string, scope: PlaceAssessmentScope, signal?: AbortSignal) {
  const query = new URLSearchParams({ groupId: scope.groupId, placeId: scope.placeId, ...(scope.activityId ? { activityId: scope.activityId } : {}) });
  return requestJson('/api/rag/assessment?' + query, { headers: headers(actor), signal });
}
export async function postVenueAssessment(actor: string, action: VenueAssessmentAction, signal?: AbortSignal) {
  return requestJson('/api/rag/assessment', { method: 'POST', headers: headers(actor), body: JSON.stringify(action), signal });
}
