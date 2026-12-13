import type { Place } from '../data';
import {
  buildCreationGroupDraft, buildCreationPlans, creationBriefTopics, creationCatalogPlaces, creationCatalogRegions,
  interpretCreationPrompt, refreshCreationPlan, validateCreationBrief,
  type CreationBrief, type CreationGroupDraft, type CreationPlan, type CreationPurpose,
} from './creationPlanner.ts';

export interface QuickCreationInput {
  /** The entry point decides what is created; words in the request cannot switch it. */
  purpose?: CreationPurpose;
  prompt?: string;
  /** Existing group/region context and values the person has already entered. */
  initial?: Partial<CreationBrief>;
  name?: string;
  /** On the first screen inherited home/group region is a hint, not a manual destination choice. */
  preferPromptRegion?: boolean;
  /** Calendar reference in Korea: a YYYY-MM-DD day or an instant, injectable for deterministic previews/tests. */
  referenceDay?: string | Date;
}

export interface QuickCreationDraft {
  brief: CreationBrief;
  plan: CreationPlan | null;
  groupDraft?: CreationGroupDraft;
  /** Invalid explicit values require correction; unspecified optional values do not. */
  issues: string[];
}

/** Preserve the chosen number of days when a creator moves the start date. */
export function quickCreationStartDatePatch(purpose: CreationPurpose, date: string, dayCount: number): Pick<CreationBrief, 'date' | 'endDate'> {
  if (!date) return { date: '', endDate: '' };
  const at = Date.parse(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== date) throw new Error('시작 날짜를 확인해 주세요.');
  if (!Number.isInteger(dayCount) || dayCount < 1 || dayCount > 7) throw new Error('여행 일수를 확인해 주세요.');
  return { date, endDate: purpose === 'TRIP' ? new Date(at + (dayCount - 1) * 86400000).toISOString().slice(0, 10) : '' };
}

const text = (value: unknown, limit: number) => typeof value === 'string'
  ? value.normalize('NFKC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit) : '';
const singleDayTrip = (prompt: string) => /(?:^|[^가-힣])(?:당일|하루)(?:\s|[,.!?]|치기|여행|나들이|종일|일정|코스|동안|만|짜리|로|에|$)/.test(prompt);

function calendarReferenceDay(reference: string | Date): string {
  const day = reference instanceof Date
    ? Number.isFinite(reference.getTime()) ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(reference) : ''
    : reference;
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00Z`) : NaN;
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day ? day : '';
}

/**
 * Appointment-only assistance, not a general calendar/LLM parser. A week starts Monday.
 * Bare weekdays, an already-passed "this week" day and all alternatives/ranges remain undecided.
 */
export function resolveQuickAppointmentDate(prompt: string, referenceDay: string | Date = new Date()): string {
  const request = text(prompt, 1000), reference = calendarReferenceDay(referenceDay);
  if (!reference || /\d{4}\s*[-/.년]|\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*[/.-]\s*\d{1,2}|\d{1,2}\s*일(?:에|날|\s|[,.!?]|$)/.test(request)) return '';
  const at = Date.parse(`${reference}T12:00:00Z`), weekday = (new Date(at).getUTCDay() + 6) % 7;
  const candidates: Array<{ start: number; end: number; offset: number }> = [];
  const relative = /(^|[^가-힣])(오늘|내일|모레)(?=$|[\s,.!?~～–—-]|[은는이가을를에도만]|부터|까지|쯤|무렵|전후)/g;
  for (const match of request.matchAll(relative)) {
    const start = match.index! + match[1].length;
    candidates.push({ start, end: start + match[2].length, offset: ['오늘', '내일', '모레'].indexOf(match[2]) });
  }
  const namedWeekday = /(^|[^가-힣])((?:이번\s*(?:주\s*)?|다음\s*주\s*)([월화수목금토일])요일)(?=$|[\s,.!?~～–—-]|[은는이가을를에도만]|부터|까지|쯤|무렵|전후)/g;
  for (const match of request.matchAll(namedWeekday)) {
    const start = match.index! + match[1].length, nextWeek = /^다음/.test(match[2]);
    const offset = '월화수목금토일'.indexOf(match[3]) - weekday + (nextWeek ? 7 : 0);
    if (offset < 0) return '';
    candidates.push({ start, end: start + match[2].length, offset });
  }
  if (!candidates.length) return '';
  const residual = request.split('');
  for (const candidate of candidates) {
    const after = request.slice(candidate.end);
    if (/^\s*(?:[은는이가을를에도만]\s*)?(?:부터|까지|이후|이전|전후|쯤|무렵|또는|혹은|이나|든지|아니|아닌|말고|말곤|빼고|제외|불가|안\s*(?:돼|되|가|만나)|못\s*(?:가|만나)|전(?:에|후)|[~～–—-])/.test(after)) return '';
    residual.fill(' ', candidate.start, candidate.end);
  }
  // A second unsupported calendar expression must not disappear behind a recognized one.
  if (/오늘|내일|모레|[월화수목금토일]요일|주말|이번\s*(?:주|달)|다음\s*(?:주|달)|다다음|매주|매일|격주|매월|주마다/.test(residual.join(''))) return '';
  const offsets = [...new Set(candidates.map(candidate => candidate.offset))];
  if (offsets.length !== 1) return '';
  const result = new Date(at + offsets[0] * 86400000).toISOString().slice(0, 10);
  return calendarReferenceDay(result);
}

function rangeDays(start: string, end: string): number | undefined {
  if (![start, end].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value))) return undefined;
  const count = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000 + 1;
  return Number.isInteger(count) && count >= 1 && count <= 7 ? count : undefined;
}

function draftDays(brief: CreationBrief): number {
  if (brief.purpose !== 'TRIP') return 1;
  return rangeDays(brief.date, brief.endDate)
    ?? (Number.isInteger(brief.dayCount) && brief.dayCount! >= 1 && brief.dayCount! <= 7 ? brief.dayCount! : 2);
}

function draftTitle(brief: CreationBrief, name: string): string {
  if (name) return name;
  if (nameOnly(brief.prompt) && brief.prompt !== brief.region && !/\b\d{4}[-/.년]/.test(brief.prompt)) return text(brief.prompt, 100);
  const label = brief.purpose === 'TRIP' ? '여행' : brief.purpose === 'OUTING' ? '나들이' : '약속';
  return `${brief.region ? `${brief.region} ` : ''}${label}`;
}

function emptyPlan(brief: CreationBrief, name: string, catalog: Place[]): CreationPlan {
  return refreshCreationPlan(brief, {
    id: 'catalog-quick-draft', source: 'CATALOG', title: draftTitle(brief, name), placeIds: [],
    days: Array.from({ length: draftDays(brief) }, (_, index) => ({ day: index + 1, placeIds: [] })),
    explanation: [], unknowns: [],
  }, catalog);
}

function nameOnly(prompt: string): boolean {
  return Boolean(prompt && prompt.length <= 60 && !/[\n.!?。]|만들(?:어|고|기|자)|개설|추천|찾(?:아|고|기)|하고\s*싶|(?:에서|으로).*(?:모임|함께|하)/.test(prompt));
}

/** A uniquely named registered venue is a region hint when no region was written. */
function regionFromNamedPlace(prompt: string, catalog: Place[]): string {
  if (!prompt || /(?:빼고|제외|말고|안\s*가|못\s*가|않)/.test(prompt)) return '';
  const matches = catalog.filter(place => {
    const name = text(place?.name, 200);
    if (name.length < 3 || place.personal) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[\\s("'“‘])${escaped}(?:에서|에|으로|로|부터|\\s+근처)(?=\\s|[,.!?]|$)`, 'i').test(prompt);
  });
  if (matches.length !== 1) return '';
  const place = matches[0];
  const [region] = creationCatalogRegions([place]);
  return region && creationCatalogPlaces({ region }, [place]).length ? region : '';
}

function draftIssues(brief: CreationBrief): string[] {
  const issues = validateCreationBrief(brief).filter(issue => !(brief.locationUndecided && !brief.region && issue === '지역을 먼저 선택해 주세요.'));
  if (brief.purpose !== 'GROUP' && brief.startTime && !brief.date) issues.push('시작 시각을 정하려면 날짜도 함께 정해 주세요.');
  if (brief.purpose === 'TRIP' && singleDayTrip(brief.prompt) && (brief.dayCount !== 1 || (rangeDays(brief.date, brief.endDate) ?? 1) > 1)) issues.push('당일·하루 여행 요청과 여행 일수가 달라요. 일수나 요청 내용을 확인해 주세요.');
  return issues;
}

/**
 * A page-memory starter, never a save or an AI response. It uses the same public catalog
 * allowlist and refresh function as the detailed planner. No member state is accepted.
 */
export function prepareQuickCreation(input: QuickCreationInput, catalog: Place[]): QuickCreationDraft {
  const initial = input.initial ?? {};
  const prompt = text(input.prompt ?? initial.prompt, 1000);
  const name = text(input.name, input.purpose === 'GROUP' ? 60 : 100);
  const purpose = input.purpose ?? initial.purpose ?? 'MEETUP';
  // Empty contextual defaults must not hide a region or interests actually written in the request.
  const inherited: Partial<CreationBrief> = { ...initial, purpose };
  if (!initial.region?.trim()) delete inherited.region;
  const interpreted = interpretCreationPrompt(prompt, { purpose });
  const requestedRegion = input.preferPromptRegion ? interpreted.region : '';
  if (requestedRegion) inherited.region = requestedRegion;
  if (!interpreted.region && !interpreted.notes.includes('지역이 여러 곳이에요.')) {
    const placeRegion = !inherited.region || input.preferPromptRegion ? regionFromNamedPlace(prompt, catalog) : '';
    if (placeRegion) inherited.region = placeRegion;
  }
  if (initial.topics) inherited.topics = [...initial.topics];
  const brief = interpretCreationPrompt(prompt, inherited);
  if ((purpose === 'MEETUP' || purpose === 'OUTING') && !brief.date && !brief.endDate && (brief.dayCount ?? 1) <= 1) {
    const date = resolveQuickAppointmentDate(prompt, input.referenceDay);
    if (date) {
      brief.date = date;
      if (initial.notes === undefined) brief.notes = brief.notes.split('\n').filter(note => note !== '날짜는 연도까지 포함해 직접 확인해 주세요.').join('\n');
    }
  }
  if (purpose === 'TRIP' && brief.dayCount === undefined) brief.dayCount = rangeDays(brief.date, brief.endDate) ?? (singleDayTrip(prompt) ? 1 : 2);
  if (!brief.region) brief.locationUndecided = true;

  if (purpose === 'GROUP') {
    const groupDraft = buildCreationGroupDraft(brief);
    groupDraft.name = name || (nameOnly(prompt) ? text(prompt, 60) : groupDraft.name) || '새 모임';
    return { brief, plan: null, groupDraft, issues: draftIssues(brief) };
  }

  const topics = creationBriefTopics(brief);
  const wanted = {
    food: topics.includes('FOOD'), cafe: topics.includes('CAFE'),
    stay: /숙소|숙박|호텔|리조트|펜션|게스트하우스|잠잘/.test(prompt),
  };
  // A trip request alone does not silently add meals or a hotel booking candidate.
  // Generic meetups may start from a single public venue when no activity was specified.
  const genericMeetup = purpose === 'MEETUP' && !topics.some(topic => !['FAMILY', 'SOCIAL'].includes(topic));
  const eligible = creationCatalogPlaces(brief, catalog).filter(place =>
    place.kind === 'FOOD' ? wanted.food || genericMeetup
      : place.kind === 'CAFE' ? wanted.cafe || genericMeetup
        : place.kind === 'STAY' ? wanted.stay : true);
  const plan = buildCreationPlans(brief, eligible)[0];
  if (plan?.placeIds.length) {
    const refreshed = refreshCreationPlan(brief, { ...plan, title: draftTitle(brief, name) }, catalog);
    return { brief, plan: refreshed, issues: draftIssues(brief) };
  }

  // Missing catalog data stays editable instead of guessing a city, date or unrelated venue.
  brief.locationUndecided = true;
  return { brief, plan: emptyPlan(brief, name, catalog), issues: draftIssues(brief) };
}
