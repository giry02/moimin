import { Suspense, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowDownWideNarrow, Bookmark, Check, ChevronDown, ChevronRight, List, Map, MapPin, Search, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import type { Place, PlaceKind } from './data';
import { groupDistrictOptions } from './together/groupRegions';
import { MY_REGION_OPTIONS } from './discoveryRegionStore';
import { appliesSpecificTerm, validSearchPosition, type PlaceSearchPosition } from './placeRecommendationCriteria';
import { LazyInterestPlacesMap as PlacesMap } from './LazyMaps';
import { publicPlaceRegion, type HomeRegionReference } from './homeDiscovery';
import { interestKindLabels } from './interestCollectionStore';
import { placeDisplayLabel, placeDisplayKind, placeDisplayKindLabels } from './placeDisplayKind';
import { requestPlaceAi } from './planningAiService';
import { publicSearchAiEndpoint as configuredEndpoint } from './planningAiAvailability';
import { useAiRuntimeStatus } from './aiRuntimeStatus';
import { placeAssistantPromptLimit, placeAssistantRegions, preparePlaceAssistant, type PlaceAssistantKind } from './placeAssistantModel';
import { buildPlaceSearchPresentation, formatPlaceSearchDistance, placeSearchOriginOptions, type PlaceSearchSort } from './placeSearchPresentation';
import KakaoBusinessSearch, { type KakaoCategory } from './group-site/KakaoBusinessSearch';
import { useKakaoBusinessRegistration } from './group-site/kakaoBusinessRegistration';
import { recommendVenues, venueBudgetLabel, venueCuisineCode, inferVenueSituation, venueAnswerStatus, type VenueRecommendationResult } from './venueRag';
import VenuePreferenceControls, { useVenuePreference } from './venuePreference';
import { businessPurposes, placeExperienceTags, type BusinessPurpose, type PlaceExperienceTag } from './together/businessAssessments';
import './place-assistant.css';

export interface PlaceAssistantSelection {
  /** Actor/room or trip/DAY identity. A late completion cannot update another selection context. */
  scopeKey: string; contextLabel: string; label: string;
  selectedIds?: ReadonlyArray<string>;
  reasonLabel?: string;
  actionLabel?: (place: Place) => string;
  onSelect: (place: Place) => string | null | Promise<string | null>;
}
export interface PlaceAssistantSheetProps {
  active: boolean; inline?: boolean; autoSearch?: boolean;
  places: ReadonlyArray<Place>; references?: ReadonlyArray<HomeRegionReference>;
  initialRegion?: string; initialDistrict?: string; initialPrompt?: string; initialOriginId?: string; initialKind?: PlaceAssistantKind;
  savedIds?: ReadonlyArray<string>; onToggleSave?: (id: string) => void;
  savedPlaceHint?: string;
  onOpenPlace: (place: Place) => void; onClose: () => void;
  selection?: PlaceAssistantSelection;
  ragScope?: { groupId: string; activityId?: string; people?: number; purpose?: BusinessPurpose; server?: boolean };
  onRegisteredPlace?: (place: Place) => void | string | null | Promise<void | string | null>;
}
type SearchRun = { type: 'idle' | 'busy' } | { type: 'error'; message: string }
  | { type: 'result'; mode: 'model' | 'catalog' | 'rag'; ids: string[]; criteriaKey: string; rag?: VenueRecommendationResult };
const emptyReferences: ReadonlyArray<HomeRegionReference> = [];
const pageSize = 8;
const sorts: Array<[PlaceSearchSort, string]> = [['RECOMMENDED', '추천순'], ['MATCH', '조건 맞는순'], ['DISTANCE', '가까운순'], ['NAME', '이름순']];
const kakaoKinds: Partial<Record<PlaceAssistantKind, [KakaoCategory, string]>> = {
  FOOD: ['FD6', '음식점'], CAFE: ['CE7', '카페'], STAY: ['AD5', '숙소'], LANDMARK: ['AT4', '명소'],
  SHOP: ['', '쇼핑'], LEISURE: ['', '레저'], CULTURE: ['CT1', '문화시설'],
};
type BusinessQuery = { query: string; category: KakaoCategory; label: string; kind?: PlaceKind };
function liveBusinessCriteria(prepared: ReturnType<typeof preparePlaceAssistant>): BusinessQuery[] {
  if (prepared.region && !(MY_REGION_OPTIONS as readonly string[]).includes(prepared.region)) return [];
  const locality = [...new Set([prepared.region, ...prepared.localityLabels].filter(Boolean))].join(' ');
  const requested = prepared.requestedKinds.length ? prepared.requestedKinds : [undefined];
  return requested.map(value => {
    const culture = value==='LEISURE' && prepared.cultureRequested;
    const kind = culture ? kakaoKinds.CULTURE : value ? kakaoKinds[value] : undefined;
    const terms = prepared.specificTerms.filter(term => (!value || appliesSpecificTerm(term,value)) && (term.type!=='CULTURE'||culture)).map(term => term.label);
    // Keep explicit names/cuisine. Broad atmospheric or reservation requests are not sent as hard facts.
    const keyword = terms.length ? terms.join(' ') : value==='FOOD' && prepared.constraints.mealRequired ? '맛집' : kind ? kind[1] : prepared.prompt;
    return { query:[locality,keyword].filter(Boolean).join(' ').slice(0,100), category:kind?.[0] || '', label:culture ? '문화시설' : value ? interestKindLabels[value] : '전체',kind:value };
  });
}

export default function PlaceAssistantSheet({ active, inline, autoSearch = false, places, references = emptyReferences, initialRegion, initialDistrict, initialPrompt, initialOriginId, initialKind='ALL', savedIds = [], onToggleSave, savedPlaceHint, onOpenPlace, onClose, selection, ragScope, onRegisteredPlace }: PlaceAssistantSheetProps) {
  const aiRuntime = useAiRuntimeStatus(active);
  const endpoint = aiRuntime.managed && !aiRuntime.capabilities?.planningConfigured ? '' : configuredEndpoint;
  const registration = useKakaoBusinessRegistration();
  const preferences = useVenuePreference();
  const [contextual, setContextual] = useState(true);
  const [purpose, setPurpose] = useState<BusinessPurpose | ''>('');
  const [people, setPeople] = useState('');
  const [budget, setBudget] = useState('');
  const [requiredTags, setRequiredTags] = useState<PlaceExperienceTag[]>([]);
  const ragActor = ragScope?.server === false ? '' : registration?.userId || '';
  const ragEnabled = Boolean(ragActor && contextual);
  const ragAnswer = ragEnabled && (!aiRuntime.managed || Boolean(aiRuntime.capabilities?.venueAnswerConfigured));
  const [liveCriteria, setLiveCriteria] = useState<{ queries: BusinessQuery[]; nonce: number } | null>(null);
  const [liveQueryIndex, setLiveQueryIndex] = useState(0);
  const liveCounter = useRef(0);
  const promptId = useId();
  const [prompt, setPrompt] = useState(initialPrompt?.slice(0, placeAssistantPromptLimit) ?? '');
  const [region, setRegion] = useState(''), [district, setDistrict] = useState(''), [neighborhood, setNeighborhood] = useState(''), [kind, setKind] = useState<PlaceAssistantKind>(initialKind);
  const [run, setRun] = useState<SearchRun>({ type: 'idle' });
  const [attempted, setAttempted] = useState(false), [editing, setEditing] = useState(true), [visible, setVisible] = useState(pageSize);
  const [sort, setSort] = useState<PlaceSearchSort>('RECOMMENDED');
  const [originId, setOriginId] = useState(initialOriginId || ''), [originQuery, setOriginQuery] = useState(''), [originOpen, setOriginOpen] = useState(false);
  const [adhocOrigin,setAdhocOrigin] = useState<PlaceSearchPosition>(), [radius,setRadius] = useState<number>();
  const [originLive,setOriginLive] = useState(false), [locating,setLocating] = useState(false), [locationError,setLocationError] = useState('');
  const locationRequest=useRef(0), distanceRef=useRef<HTMLElement>(null);
  const [selectingId, setSelectingId] = useState(''), [selectionError,setSelectionError] = useState('');
  const selectionLock = useRef<object|null>(null), selectionRef = useRef(selection), selectionEpoch = useRef(0);
  selectionRef.current = selection;
  const [selectedIds, setSelectedIds] = useState<string[]>([]), [comparing, setComparing] = useState(false), [mapOpen, setMapOpen] = useState(false), [feedback, setFeedback] = useState('');
  const initialSearchDone = useRef(false);
  const pending = useRef<{controller: AbortController; key: string} | null>(null);
  const outputRef = useRef<HTMLElement>(null), comparisonRef = useRef<HTMLElement>(null), contentRef = useRef<HTMLDivElement>(null), queryRef = useRef<HTMLDivElement>(null);
  const returnScroll = useRef<{id:string;top:number} | null>(null);
  const regions = useMemo(() => placeAssistantRegions(places, references), [places, references]);
  const allOrigins = useMemo(() => placeSearchOriginOptions(places),[places]);
  const availableOrigin = adhocOrigin ?? allOrigins.find(place => place.id === originId);
  const input = useMemo(() => ({ prompt, region, initialRegion, initialDistrict, district, neighborhood, kind, origin:availableOrigin, radiusMeters:radius }), [prompt, region, initialRegion, initialDistrict, district, neighborhood, kind, availableOrigin, radius]);
  const prepared = useMemo(() => preparePlaceAssistant(input, places, references), [input, places, references]);
  const criteriaKey = useMemo(() => JSON.stringify([prepared.prompt, prepared.region, prepared.district, prepared.requestedKinds, prepared.radiusMeters, availableOrigin?.lat,availableOrigin?.lng,ragActor,ragEnabled,ragScope?.groupId,ragScope?.activityId,ragScope?.people,ragScope?.purpose,purpose,people,budget,requiredTags,prepared.eligiblePlaces.map(place => [place.id, place.name, place.area, place.hook, place.description, place.tags, place.lat, place.lng, place.locationVerified])]), [prepared,availableOrigin,ragActor,ragEnabled,ragScope?.groupId,ragScope?.activityId,ragScope?.people,ragScope?.purpose,purpose,people,budget,requiredTags]);
  const latest = useRef({ active, criteriaKey }); latest.current = { active, criteriaKey };
  const inferredSituation = inferVenueSituation(prepared.prompt);
  const costQuery = ragEnabled && /비용|예산|얼마|금액|정산/u.test(prepared.prompt);
  const costOnly = Boolean(costQuery && !availableOrigin && !prepared.region && !prepared.distanceRequested && prepared.issue === '검색할 지역을 선택하거나 지역 이름을 문장에 적어 주세요.');
  const searchIssue = costOnly ? '' : prepared.issue;
  const result = run.type === 'result' && run.criteriaKey === criteriaKey ? run : null;
  const origins = useMemo(() => allOrigins.filter(place => !prepared.region || publicPlaceRegion(place,references) === prepared.region),[allOrigins,references,prepared.region]);
  const presentation = useMemo(() => buildPlaceSearchPresentation({ input, places, references, resultIds: result?.mode === 'rag' && sort === 'DISTANCE' ? prepared.localPlaceIds : result?.ids ?? [], sort, origin:availableOrigin, mode: result?.mode === 'model' ? 'model' : 'catalog' }), [input, places, references, result, sort, availableOrigin,prepared.localPlaceIds]);
  const selectedLiveQuery=liveCriteria?.queries[liveQueryIndex];
  const rows = presentation.rows;
  const estimatedCategories = result?.rag?.budget?.map(venueBudgetLabel).filter(Boolean) || [];
  const ragRows = new globalThis.Map(result?.rag?.candidates.map(row => [row.placeId, row]));
  const filteredOrigins = origins.filter(place => !originQuery.trim() || `${place.name} ${place.area}`.toLowerCase().includes(originQuery.trim().toLowerCase())).slice(0, 12);
  const selectedRows = selectedIds.flatMap(id => { const row = rows.find(item => item.place.id === id); return row ? [row] : []; });
  const scopeLabel = [prepared.region, ...(prepared.localityLabels.length ? prepared.localityLabels : [prepared.district])].filter(Boolean).join(' ');
  const appliedKinds = prepared.requestedKinds.map(item => item==='LEISURE'&&prepared.cultureRequested?'문화시설':interestKindLabels[item]);
  const criteriaLabels=[scopeLabel,...appliedKinds,...prepared.specificTerms.map(term=>term.label),...(availableOrigin?[availableOrigin.name+' 기준']:[]),...(prepared.radiusMeters!==undefined?[formatPlaceSearchDistance(prepared.radiusMeters/1000)+' 이내']:[])].filter(Boolean);
  const districtOptions=groupDistrictOptions(region || prepared.region);

  useEffect(() => {
    if (!autoSearch || !active || initialSearchDone.current || !prepared.prompt) return;
    initialSearchDone.current = true;
    setAttempted(true);
    if (!prepared.issue) {
      setRun({type:'result', mode:'catalog', ids:prepared.localPlaceIds, criteriaKey});
      setEditing(false);
    }
  }, [autoSearch, active, prepared, criteriaKey]);
  useEffect(() => () => { pending.current?.controller.abort(); pending.current = null; locationRequest.current+=1; }, []);
  useEffect(() => { selectionEpoch.current += 1; selectionLock.current=null; setSelectingId(''); setSelectionError(''); setFeedback(''); setLiveCriteria(null); return () => { selectionEpoch.current += 1; selectionLock.current=null; locationRequest.current+=1; }; }, [selection?.scopeKey]);
  useEffect(() => {
    if (pending.current && (!active || pending.current.key !== criteriaKey)) {
      pending.current.controller.abort(); pending.current = null; setRun({ type: 'idle' }); setEditing(true);
    }
    if (run.type === 'result' && run.criteriaKey !== criteriaKey) {
      setSelectedIds([]); setComparing(false); setMapOpen(false);
      // The signed-in catalogue can arrive just after a local recommendation finishes.
      // Recalculate deterministic matches against the current catalogue; model rankings still require a new request.
      if (run.mode === 'catalog' && !prepared.issue) {
        setRun({ type: 'result', mode: 'catalog', ids: prepared.localPlaceIds, criteriaKey });
        setFeedback('등록 장소 정보를 갱신했어요.');
      } else {
        setRun({ type: 'idle' }); setEditing(true);
        setFeedback('장소 정보나 조건이 바뀌었어요. 현재 조건으로 다시 찾아주세요.');
      }
    }
  }, [active, criteriaKey, run, prepared]);
  useEffect(() => { if (result && active) queryRef.current?.scrollIntoView({block:'start'}); }, [result]);
  useEffect(() => {
    if (!active || !returnScroll.current) return;
    const saved = returnScroll.current; returnScroll.current = null;
    const frame = requestAnimationFrame(() => {
      const container = contentRef.current?.closest<HTMLElement>('.phase-sheet-body, .content');
      if (container) container.scrollTop = saved.top;
      contentRef.current?.querySelector<HTMLElement>(`[data-place-open="${CSS.escape(saved.id)}"]`)?.focus({preventScroll:true});
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  useEffect(() => { if (comparing) comparisonRef.current?.scrollIntoView({block:'nearest'}); }, [comparing]);

  function resetSearch() {
    pending.current?.controller.abort(); pending.current = null;
    setLiveCriteria(null); setRun({type:'idle'}); setAttempted(false); setEditing(true); setVisible(pageSize); setSelectedIds([]); setComparing(false); setMapOpen(false); setFeedback('');
  }
  function changePrompt(value: string) { resetSearch(); setPrompt(value); }
  function trackSearch() {
    if (!ragScope && prepared.region) preferences?.track({
      action:'SEARCH', region:prepared.region, category:prepared.cultureRequested ? 'CULTURE' : prepared.requestedKinds.length===1?prepared.requestedKinds[0]:'ALL',
      cuisine:venueCuisineCode(prepared.specificTerms.find(term=>term.type==='CUISINE')?.label),
    });
  }
  function searchCatalog() {
    pending.current?.controller.abort(); pending.current = null; setAttempted(true); setVisible(pageSize);
    if (!prepared.issue) { trackSearch(); setRun({type:'result', mode:'catalog', ids:prepared.localPlaceIds, criteriaKey}); setEditing(false); setSort(availableOrigin?'DISTANCE':'RECOMMENDED'); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending.current) return; setAttempted(true); setFeedback('');
    if (searchIssue) {
      if (prepared.distanceRequested&&!availableOrigin){setOriginOpen(true);distanceRef.current?.scrollIntoView({block:'nearest'});}
      return;
    }
    if (registration && !costOnly) { setLiveCriteria({ queries:liveBusinessCriteria(prepared), nonce:++liveCounter.current }); setLiveQueryIndex(0); }
    if (!ragEnabled && (!endpoint || !prepared.candidateIds.length)) { searchCatalog(); return; }
    const controller = new AbortController(), key = criteriaKey;
    pending.current = {controller, key}; setVisible(pageSize); setRun({type:'busy'});
    try {
      if (ragEnabled) {
        const requestedKind = prepared.requestedKinds.length === 1 ? prepared.cultureRequested ? 'CULTURE' : prepared.requestedKinds[0] : undefined;
        const cuisine = prepared.specificTerms.filter(term=>term.type==='CUISINE');
        const party = people ? Number(people) : inferredSituation.people || ragScope?.people;
        const cuisineCode = cuisine.length === 1 ? venueCuisineCode(cuisine[0].label) : undefined;
        const rag = await recommendVenues(ragActor, {
          ...(ragScope ? {groupId:ragScope.groupId, activityId:ragScope.activityId} : {}), question:prepared.prompt, region:prepared.region || undefined,
          district:prepared.localityLabels.join(' '), kind:requestedKind, cuisine:cuisineCode,
          purpose:purpose || inferredSituation.purpose || ragScope?.purpose, people:party,
          budgetPerPerson:budget ? Number(budget) : inferredSituation.budgetPerPerson,
          origin:availableOrigin ? {lat:availableOrigin.lat,lng:availableOrigin.lng} : undefined,
          radiusMeters:prepared.radiusMeters, requiredTags:[...new Set([...requiredTags,...inferredSituation.tags])], candidateIds:prepared.candidateIds, limit:30, mode:ragAnswer?'answer':'retrieve',
        }, controller.signal);
        if (pending.current?.controller === controller && !controller.signal.aborted && latest.current.active && latest.current.criteriaKey === key) {
          trackSearch();
          setRun({type:'result', mode:'rag', ids:rag.candidates.map(row=>row.placeId), criteriaKey:key, rag});
          setEditing(false); setSort(availableOrigin?'DISTANCE':'RECOMMENDED');
        }
      } else {
        const response = await requestPlaceAi(endpoint, {prompt:prepared.prompt, region:prepared.region, eligiblePlaceIds:prepared.candidateIds}, controller.signal);
        if (pending.current?.controller === controller && !controller.signal.aborted && latest.current.active && latest.current.criteriaKey === key) {
          trackSearch();
          setRun({type:'result', mode:'model', ids:response.placeIds, criteriaKey:key}); setEditing(false); setSort(availableOrigin?'DISTANCE':'RECOMMENDED');
        }
      }
    } catch (cause) {
      if (pending.current?.controller === controller && !controller.signal.aborted) setRun({type:'error', message:cause instanceof Error ? cause.message : 'AI 추천을 불러오지 못했어요.'});
    } finally { if (pending.current?.controller === controller) pending.current = null; }
  }
  function chooseSort(value: PlaceSearchSort) {
    setVisible(pageSize); setFeedback('');
    if (value === 'DISTANCE' && !availableOrigin) { setOriginOpen(true); setSort(value); return; }
    setSort(value);
  }
  function chooseOrigin(position: PlaceSearchPosition, id='') {
    if (!validSearchPosition(position)) return;
    locationRequest.current+=1;setLocating(false);setLocationError('');setOriginId(id);setAdhocOrigin(id?undefined:position);setOriginLive(false);setOriginOpen(false);setSort('DISTANCE');setVisible(pageSize);
  }
  function clearOrigin() {
    locationRequest.current+=1;setLocating(false);setLocationError('');setOriginId('');setAdhocOrigin(undefined);setRadius(undefined);setSort('RECOMMENDED');setLiveCriteria(null);
  }
  function findCurrentPosition() {
    if (locating) return;
    if (!navigator.geolocation) {setLocationError('이 브라우저에서는 위치를 가져올 수 없어요. 기준 장소를 선택해 주세요.');return;}
    const token=++locationRequest.current;setLocating(true);setLocationError('');
    navigator.geolocation.getCurrentPosition(position=>{
      if(locationRequest.current!==token||!latest.current.active)return;
      setLocating(false);
      const value={name:'현재 위치',lat:position.coords.latitude,lng:position.coords.longitude};
      if (!validSearchPosition(value)||position.coords.accuracy>500||Date.now()-position.timestamp>15000) {setLocationError('정확한 최신 위치를 확인하지 못했어요. 다시 시도하거나 기준 장소를 골라 주세요.');return;}
      chooseOrigin(value);
    }, error=>{if(locationRequest.current===token){setLocating(false);setLocationError(error.code===1?'위치 권한을 허용하거나 직접 기준 장소를 골라 주세요.':'현재 위치를 가져오지 못했어요. 다시 시도해 주세요.');}}, {enableHighAccuracy:true,maximumAge:0,timeout:12000});
  }
  function openPlace(place: Place) {
    const current = places.find(item => item.id === place.id && !item.personal);
    if (!current) { setFeedback('현재 공개된 장소를 다시 확인해 주세요.'); return; }
    const container = contentRef.current?.closest<HTMLElement>('.phase-sheet-body, .content');
    returnScroll.current = {id:place.id, top:container?.scrollTop || 0};
    onOpenPlace(current);
  }
  function toggleCompare(id: string) {
    setFeedback('');
    if (selectedIds.includes(id)) { setSelectedIds(ids => ids.filter(value => value !== id)); return; }
    if (selectedRows.length >= 3) { setFeedback('한 번에 3곳까지 비교할 수 있어요. 먼저 선택한 장소를 빼주세요.'); return; }
    setSelectedIds(ids => [...ids.filter(value => rows.some(item => item.place.id === value)), id]);
  }
  async function selectPlace(place: Place) {
    if (selectionLock.current || !active || !selection) return;
    const current = places.find(item => item.id === place.id && !item.personal);
    if (!current || !rows.some(row => row.place.id === current.id)) { setFeedback('현재 조건에서 사용할 장소를 다시 확인해 주세요.'); return; }
    if (selection.selectedIds?.includes(current.id)) return;
    const epoch = selectionEpoch.current, scope = selection.scopeKey, operation={};
    selectionLock.current = operation; setSelectingId(current.id); setFeedback(''); setSelectionError('');
    try {
      const problem = await selection.onSelect(current);
      if (selectionEpoch.current !== epoch || selectionRef.current?.scopeKey !== scope) return;
      if(problem)setSelectionError(problem);else setFeedback(`${current.name} 선택을 반영했어요.`);
    } catch (cause) {
      if (selectionEpoch.current === epoch && selectionRef.current?.scopeKey === scope) setSelectionError(cause instanceof Error ? cause.message : '담지 못했어요. 장소와 선택은 그대로예요.');
    } finally { if(selectionLock.current===operation)selectionLock.current=null; if (selectionEpoch.current === epoch) setSelectingId(''); }
  }
  const selectionAction = (place: Place) => selection && <button type="button" className="place-assistant__select" aria-label={`${place.name} · ${selection.selectedIds?.includes(place.id)?'담김':selection.actionLabel?.(place)||selection.label}`} disabled={Boolean(selectingId) || selection.selectedIds?.includes(place.id)} onClick={() => void selectPlace(place)}>{selection.selectedIds?.includes(place.id) ? <><Check size={15}/>담김</> : selectingId === place.id ? '담는 중…' : selection.actionLabel?.(place) || selection.label}</button>;
  const useModel = ragAnswer || (!ragEnabled && Boolean(endpoint && prepared.candidateIds.length));
  const submitLabel = run.type === 'busy' ? '장소 찾는 중…' : ragEnabled ? ragAnswer?'기록 기반 AI 추천 받기':'기록 기반 추천 받기' : useModel ? 'AI 추천 받기' : registration ? '장소 추천 받기' : '등록 장소로 찾기';
  if (!active) return null;
  const content = <div ref={contentRef} className="place-assistant" data-has-results={Boolean(result)}>
    {selection && <p className="place-assistant__context"><MapPin size={16}/>{selection.contextLabel}<small>직접 고른 장소만 담아요.</small></p>}
    {!result && <p className="place-assistant__intro">{ragEnabled ? ragAnswer?'지역과 원하는 조건을 적으면 실제 기록을 비교하고 AI가 추천 근거를 설명해요.':'지역과 원하는 조건을 적으면 저장된 후기·평가·장소 기록으로 추천해요.' : endpoint ? '지역과 원하는 조건을 적으면 AI가 등록 장소에서 후보를 골라줘요.' : registration ? '지역과 원하는 조건을 입력하면 등록 장소와 카카오 실제 업체를 찾아요.' : '지역과 원하는 조건을 문장으로 적으면 등록 장소에서 찾아요.'}</p>}
    {aiRuntime.managed && !(ragEnabled ? ragAnswer : endpoint) && <p className="place-assistant__hint" role="status">{aiRuntime.checking?'AI 연결 상태를 확인하고 있어요.':'생성형 AI 모델은 아직 연결되지 않았어요.'} {ragEnabled?'현재는 기록과 조건으로 후보를 비교해요.':'현재는 등록 장소를 조건으로 찾아요.'}</p>}
    {result && <div ref={queryRef} className="place-assistant__query"><Search size={18}/><div><strong>{prompt}</strong><small>{criteriaLabels.join(' · ')}</small></div><button type="button" aria-expanded={editing} aria-controls={`${promptId}-form`} onClick={() => setEditing(value => !value)}><SlidersHorizontal size={17}/>{editing ? '접기' : '조건 수정'}</button></div>}
    <form id={`${promptId}-form`} className="place-assistant__form" hidden={!editing} onSubmit={submit}>
      <label htmlFor={promptId}>어떤 장소를 찾고 있나요?</label>
      <textarea id={promptId} value={prompt} onChange={event => changePrompt(event.target.value)} maxLength={placeAssistantPromptLimit} rows={2} aria-describedby={`${promptId}-hint`} aria-invalid={attempted && Boolean(searchIssue)} placeholder="예: 해운대에서 바다가 보이는 카페와 산책할 곳"/>
      <div className="place-assistant__examples" aria-label="입력 예시">{[['카페·산책', '카페와 산책할 명소를 찾아줘'], ['함께 식사', '함께 식사할 음식점을 찾아줘'], ['가볼 명소', '이번에 가볼 명소를 찾아줘']].map(([label, text]) => <button key={label} type="button" onClick={() => changePrompt(`${region || initialRegion || ''} ${text}`.trim())}>{label}</button>)}</div>
      <div className="place-assistant__filters"><label>지역<select aria-label="검색 지역" value={region} onChange={event => { resetSearch(); clearOrigin(); setRegion(event.target.value); setDistrict(''); setNeighborhood(''); }}><option value="">{initialRegion ? `자동 · ${initialRegion}` : '자동 선택'}</option>{regions.map(value => <option key={value} value={value}>{value}</option>)}</select></label><label>장소 종류<select aria-label="검색 장소 종류" value={kind} onChange={event => { resetSearch(); setKind(event.target.value as PlaceAssistantKind); }}><option value="ALL">자동 선택</option>{Object.entries(interestKindLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}<option value="CULTURE">문화시설</option></select></label></div>
      <div className="place-assistant__filters"><label>시·군·구<select aria-label="검색 시군구" value={district} disabled={!districtOptions.length} onChange={event=>{resetSearch();setDistrict(event.target.value);setNeighborhood('');}}><option value="">{prepared.localityLabels[0]?`자동 · ${prepared.localityLabels[0]}`:'자동 선택'}</option>{districtOptions.map(value=><option key={value} value={value}>{value}</option>)}</select></label><label>동·읍·면<input aria-label="검색 동읍면" placeholder="예: 성수동" value={neighborhood} maxLength={30} onChange={event=>{resetSearch();setNeighborhood(event.target.value);}}/></label></div>
      {ragActor && <details className="place-assistant__rag-options">
        <summary><Sparkles size={17}/><span>상황에 맞는 추천{ragScope ? ' · 우리 모임 기록' : ' · 개인 기록'}</span><ChevronDown size={16}/></summary>
        <label className="place-assistant__rag-toggle"><input type="checkbox" checked={contextual} onChange={event=>{resetSearch();setContextual(event.target.checked);}}/>후기와 비용 기록 반영</label>
        {contextual && <><div className="place-assistant__filters">
          <label>만남 성격<select aria-label="만남 성격" value={purpose} onChange={event=>{resetSearch();setPurpose(event.target.value as BusinessPurpose|'');}}><option value="">자동{(inferredSituation.purpose||ragScope?.purpose)?` · ${businessPurposes.find(item=>item.id===(inferredSituation.purpose||ragScope?.purpose))?.label}`: ' 선택'}</option>{businessPurposes.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <label>예상 인원<input type="number" aria-label="예상 인원" value={people} min={1} max={500} placeholder={String(inferredSituation.people||ragScope?.people||'예: 8명')} onChange={event=>{resetSearch();setPeople(event.target.value);}}/></label>
        </div><label>1인당 예산(원)<input type="number" aria-label="1인당 예산" min={1000} max={10000000} step={1} value={budget} placeholder={String(inferredSituation.budgetPerPerson ||'예: 30000')} onChange={event=>{resetSearch();setBudget(event.target.value);}}/></label>
        <div className="place-assistant__rag-tags" role="group" aria-label="선호하는 경험">{placeExperienceTags.filter(item=>item.id!=='RETURN_VISIT').map(item=><button type="button" key={item.id} aria-pressed={requiredTags.includes(item.id)} onClick={()=>{resetSearch();setRequiredTags(current=>current.includes(item.id)?current.filter(id=>id!==item.id):[...current,item.id]);}}>{item.filterLabel}</button>)}</div></>}
        <p className="place-assistant__hint">{ragScope ? '이 모임의 후기·가격·정산 기록을 사용해요.' : '공개 동의된 후기와 내 선호 기록을 사용해요.'} 실제 기록이 없으면 확인이 필요한 항목으로 알려줘요.</p>
        {!ragScope && <VenuePreferenceControls/>}
      </details>}
      <p id={`${promptId}-hint`} className="place-assistant__hint">지역·업종·업체명 조건과 실제 거리로 후보를 찾아요. 영업·가격·분위기는 확인이 필요한 항목으로 안내해요.</p>
      {attempted && searchIssue && <p className="place-assistant__issue" role="alert">{searchIssue}</p>}
      <div className="place-assistant__actions"><button type="submit" className="place-assistant__submit" disabled={run.type === 'busy'}>{useModel ? <Sparkles size={17}/> : <Search size={17}/>} {submitLabel}</button>{run.type === 'busy' && <button type="button" onClick={resetSearch}>취소</button>}</div>
    </form>
    <section ref={distanceRef} className="place-assistant__distance-panel" aria-label="거리 조건">
      <button type="button" className="place-assistant__origin-toggle" aria-expanded={originOpen} onClick={() => setOriginOpen(value=>!value)}><MapPin size={17}/><span>{availableOrigin?`거리 기준 · ${availableOrigin.name}`:'거리 기준 장소·현재 위치 선택'}{prepared.radiusMeters!==undefined?` · ${formatPlaceSearchDistance(prepared.radiusMeters/1000)} 이내`:''}</span><ChevronDown size={16}/></button>
      {originOpen && <section className="place-assistant__origin" aria-label="거리 기준 장소 고르기">
        <button type="button" disabled={locating} onClick={findCurrentPosition}><MapPin size={16}/>{locating?'현재 위치 확인 중…':'현재 위치 사용'}</button>
        <p className="place-assistant__hint">현재 위치는 이 검색에만 사용하고 실시간 카카오 검색에 위치 좌표를 전달해요.</p>
        {locationError&&<p className="place-assistant__issue" role="alert">{locationError}</p>}
        <label>기준 장소 검색<input type="search" value={originQuery} onChange={event=>setOriginQuery(event.target.value)} placeholder="랜드마크·카페·식당 이름"/></label>
        <div role="group" aria-label="선택할 거리 기준 장소">{filteredOrigins.map(place=><button type="button" aria-pressed={originId===place.id} key={place.id} onClick={()=>chooseOrigin(place,place.id)}><MapPin size={15}/><span><strong>{place.name}</strong><small>{place.area}</small></span>{originId===place.id&&<Check size={16}/>}</button>)}{!filteredOrigins.length&&<p>등록된 기준 장소가 없어요. 실제 업체 검색으로 찾아 보세요.</p>}</div>
        {registration&&<button type="button" aria-expanded={originLive} onClick={()=>setOriginLive(value=>!value)}><Search size={16}/>카카오에서 기준 장소 찾기</button>}
        {originLive&&registration&&<KakaoBusinessSearch userId={registration.userId} onLogin={()=>{}} embedded initialQuery={originQuery} allowSave={false} onPickPosition={position=>chooseOrigin(position)}/>}
        <label>검색 반경<select aria-label="검색 반경" value={radius??''} onChange={event=>{setRadius(event.target.value?Number(event.target.value):undefined);setVisible(pageSize);}}><option value="">{prepared.distanceRequested&&prepared.radiusMeters!==undefined?`문장 기준 · ${formatPlaceSearchDistance(prepared.radiusMeters/1000)}`:'거리 제한 없음'}</option>{[500,1000,2000,3000,5000,10000,20000].map(value=><option value={value} key={value}>{value<1000?`${value}m`:`${value/1000}km`} 이내</option>)}</select></label>
        {availableOrigin&&<button type="button" onClick={clearOrigin}>거리 기준 해제</button>}
      </section>}
    </section>
    {feedback && <p className="place-assistant__hint" role="status">{feedback}</p>}
    {selectionError && <p className="place-assistant__issue" role="alert">{selectionError}</p>}
    <section ref={outputRef} className="place-assistant__output" aria-label="장소 추천 결과" aria-busy={run.type === 'busy'}>
      {run.type === 'busy' && <div className="place-assistant__message" role="status">{ragAnswer ? '후기와 조건을 비교하고 AI 설명을 만들고 있어요.' : ragEnabled?'후기와 조건을 비교하고 있어요.':'지역과 요청에 맞는 장소를 찾고 있어요.'}</div>}
      {run.type === 'error' && <div className="place-assistant__message"><p role="alert">{run.message}</p><button type="button" onClick={searchCatalog}>등록 장소로 찾기</button></div>}
      {result && <>
        <div className="place-assistant__result-heading" role="status"><div><small>{result.mode === 'model' ? 'AI가 고른 후보' : result.mode === 'rag' ? '후기·조건 기반 추천' : '조건에 맞는 등록 장소'}</small><h3>{scopeLabel || '검색한 지역'} · {rows.length}곳</h3></div>{rows.length > 0 && <button type="button" aria-pressed={mapOpen} onClick={() => setMapOpen(value => !value)}>{mapOpen ? <List size={17}/> : <Map size={17}/>} {mapOpen ? '목록 보기' : '지도 보기'}</button>}</div>
        {result.rag?.note && <p className="place-assistant__hint">{result.rag.note}</p>}
        {result.rag?.issues.map(issue=><p key={issue} className="place-assistant__issue" role="alert">{issue}</p>)}
        {result.rag?.ai?.mode === 'generated' && <section className="place-assistant__rag-evidence" aria-label="AI 추천 설명">
          <strong><Sparkles size={15} aria-hidden="true"/> AI 추천 설명</strong>
          <p className="place-assistant__reason">{result.rag.ai.answer}</p>
          <details><summary>AI가 참고한 근거 {result.rag.ai.references.length}개<ChevronDown size={14}/></summary><ul>
            {result.rag.ai.references.map(ref=><li key={ref.ref}>근거 {ref.ref} · {ref.kind==='place'?'장소 후보':'예상 비용'} · {ref.label}</li>)}
          </ul></details>
        </section>}
        {result.rag && !result.rag.issues.length && venueAnswerStatus(result.rag.ai) && <p className="place-assistant__hint" role="status">{venueAnswerStatus(result.rag.ai)}</p>}
        {estimatedCategories.length>0 && <section className="place-assistant__rag-evidence" aria-label="분류별 예상 비용"><details open={!rows.length}><summary>분류별 예상 비용 {estimatedCategories.length}개<ChevronDown size={14}/></summary><ul>{estimatedCategories.map(label=><li key={label}>{label}</li>)}</ul><p className="place-assistant__hint">각 분류를 이용하는 경우의 예상 금액이에요. 실제 업체 가격과 예약을 확인해 주세요.</p></details></section>}
        {prepared.unverified.length > 0 && <details open={result.mode!=='rag'} className="place-assistant__verification"><summary>방문 전 확인할 조건 <span>{prepared.unverified.length}</span><ChevronDown size={14}/></summary><p>{prepared.unverified.join(' · ')}</p><p>등록 자료에서 확인되지 않았어요. 업체나 현장에서 직접 확인해 주세요.</p></details>}
        {rows.length > 0 && <>
        <div className="place-assistant__sort" role="group" aria-label="장소 정렬">{sorts.map(([id, label]) => <button type="button" aria-pressed={sort === id} key={id} onClick={() => chooseSort(id)}>{id === 'RECOMMENDED' && <ArrowDownWideNarrow size={15}/>} {label}</button>)}</div>
        {presentation.requestedCount && rows.length < presentation.requestedCount && <p className="place-assistant__hint">{presentation.requestedCount}곳을 요청했지만 현재 조건에서 확인한 후보는 {rows.length}곳이에요.</p>}
        <p className="place-assistant__sort-note">{sort === 'DISTANCE' ? availableOrigin ? `${availableOrigin.name}에서의 직선거리순이에요. 도보·차량 이동 거리와는 달라요.` : '가까운순으로 보려면 아래에서 기준 장소를 골라주세요.' : sort === 'MATCH' ? '등록 설명에서 확인한 조건이 많이 맞는 순서예요.' : sort === 'NAME' ? '장소 이름의 가나다순이에요.' : result.mode === 'model' ? '요청 문장에 따라 AI가 선택한 순서예요. 실제 인기·별점 순위는 아니에요.' : result.mode === 'rag' ? '조건과 확인된 기록을 함께 비교한 추천순이에요.' : '등록된 설명에서 찾는 조건을 확인한 순서예요.'}</p>
        {selectedRows.length > 0 && <div className="place-assistant__compare-bar"><span>비교할 후보 <strong>{selectedRows.length}/3</strong></span><button type="button" disabled={selectedRows.length < 2} aria-expanded={comparing} onClick={() => setComparing(value => !value)}>{comparing ? '비교 접기' : '선택한 장소 비교'}</button><button type="button" aria-label="비교 선택 초기화" onClick={() => { setSelectedIds([]); setComparing(false); }}><X size={18}/></button></div>}
        {mapOpen && <Suspense fallback={<p role="status">지도를 불러오고 있어요.</p>}><PlacesMap places={rows.map(row => row.place)} onSelectPlace={openPlace} heading="추천 장소의 위치" ariaLabel="추천 장소 지도" mapLabel="검색한 장소 위치 지도"/></Suspense>}
        </>}
        {!rows.length && <div className="place-assistant__message"><strong>{estimatedCategories.length?'현재 조건에서 비용을 계산했어요':'조건에 맞는 장소가 없어요'}</strong><p>{estimatedCategories.length?'장소 후보는 지역과 종류를 선택하면 찾을 수 있어요.':'검색 조건을 바꾸거나 특징을 줄여 다시 찾아보세요.'}</p><button type="button" onClick={() => setEditing(true)}>조건 수정</button>{result.mode === 'model' && <button type="button" onClick={searchCatalog}>등록 장소로 찾기</button>}</div>}
        <ol className="place-assistant__results" aria-label={`${sorts.find(([id]) => id === presentation.sort)?.[1] || '추천순'} 장소 목록`}>
          {rows.slice(0, visible).map((row, index) => { const place = row.place, saved = savedIds.includes(place.id), comparingPlace = selectedRows.some(item => item.place.id === place.id), ragRow = ragRows.get(place.id); return <li className="place-assistant__card" key={place.id}>
            <div className="place-assistant__card-heading">
              <button type="button" className="place-assistant__open" data-place-open={place.id} aria-label={`${place.name} 상세 보기`} onClick={() => openPlace(place)}>
                <span className="place-assistant__thumbnail"><MapPin size={24}/>{place.image && <img src={place.image} loading="lazy" alt="" onError={event => { event.currentTarget.hidden = true; }}/>}<span className="place-assistant__rank" aria-label={`결과 순서 ${index + 1}번째`}>{index + 1}</span></span>
                <span className="place-assistant__copy"><small>{placeDisplayLabel(place)} · {place.area}{place.source === 'KAKAO' && ' · 카카오맵'}</small><strong>{place.name}</strong>{row.distanceKm !== null && <span className="place-assistant__distance">{formatPlaceSearchDistance(row.distanceKm)}</span>}{availableOrigin && row.distanceKm === null && <span>거리 확인 전</span>}</span>
                <ChevronRight size={16} aria-hidden="true"/>
              </button>
              {onToggleSave && <button type="button" className="place-assistant__save" aria-label={`${place.name} ${saved ? '보관함에서 제거' : '보관함에 저장'}`} aria-pressed={saved} onClick={() => onToggleSave(place.id)}><Bookmark size={20} fill={saved ? 'currentColor' : 'none'}/></button>}
            </div>
            {row.matchedConditions.length > 0 && <div className="place-assistant__matches">{row.matchedConditions.slice(0, 4).map(term => <span key={term}><Check size={12}/>{term}</span>)}</div>}
            <p className="place-assistant__reason">{selection?.reasonLabel ? <><strong>{selection.reasonLabel} · </strong>{row.reason}</> : row.matchedConditions.some(term => term !== placeDisplayKindLabels[placeDisplayKind(place)]) ? row.reason : place.hook || place.description || row.reason}</p>
            {selection?.reasonLabel && (place.hook || place.description) && <p className="place-assistant__reason"><strong>장소 특징 · </strong>{place.hook || place.description}</p>}
            {ragRow && <section className="place-assistant__rag-evidence" aria-label={`${place.name} 추천 근거`}>
              <p><strong>{ragRow.score === null ? '추천 점수 미산정' : `추천 점수 ${Math.round(ragRow.score)}`}</strong>{<> · {ragRow.rating.count && ragRow.rating.average !== null ? `${ragScope?'모임':'내'} 별점 ${ragRow.rating.average.toFixed(1)} (${ragRow.rating.count}개)` : `${ragScope?'모임':'내'} 별점 확인 전`}</>}{ragRow.publicRating?.count && ragRow.publicRating.average !== null ? <> · 공개 별점 {ragRow.publicRating.average.toFixed(1)} ({ragRow.publicRating.count}개)</> : <> · 공개 별점 확인 전</>}{ragRow.coverage!==null && <> · 확인 근거 {Math.round(ragRow.coverage)}%</>}</p>
              {venueBudgetLabel(ragRow.budget) && <p className="place-assistant__rag-budget">{venueBudgetLabel(ragRow.budget)} <small>분류별 예상 비용 · 업체 실제 가격 확인 전</small></p>}
              {(ragRow.evidence.length>0 || ragRow.unknowns.length>0) && <details><summary>추천 근거 {ragRow.evidence.length}개 · 확인 필요 {ragRow.unknowns.length}개<ChevronDown size={14}/></summary>{ragRow.evidence.length>0 && <ul>{ragRow.evidence.map((item,index)=><li key={item.type+index}>{item.label}</li>)}</ul>}{ragRow.unknowns.length>0 && <p className="place-assistant__hint">확인 필요 · {ragRow.unknowns.join(' · ')}</p>}</details>}
            </section>}
            <div className="place-assistant__card-actions">{selectionAction(place)}<button type="button" aria-pressed={comparingPlace} onClick={() => toggleCompare(place.id)}>{comparingPlace ? <Check size={15}/> : <PlusCompare/>}{comparingPlace ? '비교에 담음' : '후보 비교'}</button></div>
          </li>; })}
        </ol>
        {rows.length > visible && <button type="button" className="place-assistant__more" onClick={() => setVisible(value => value + pageSize)}>장소 {Math.min(pageSize, rows.length - visible)}곳 더 보기<ChevronDown size={16}/></button>}

        {comparing && selectedRows.length > 0 && <section className="place-assistant__comparison" ref={comparisonRef} aria-label="선택한 장소 비교"><h3>우리에게 맞는 곳 비교하기</h3>{selectedRows.map(row => <article key={row.place.id}><div><strong>{row.place.name}</strong><button type="button" aria-label={`${row.place.name} 비교에서 빼기`} onClick={() => toggleCompare(row.place.id)}><X size={16}/></button></div><dl><dt>종류·지역</dt><dd>{placeDisplayLabel(row.place)} · {row.place.area}</dd><dt>맞는 조건</dt><dd>{row.matchedConditions.join(' · ') || '등록 설명에서 추가 확인'}</dd><dt>기준과 거리</dt><dd>{availableOrigin ? row.distanceKm === null ? '좌표 확인 전' : `${availableOrigin.name}에서 ${formatPlaceSearchDistance(row.distanceKm)}` : '기준 장소를 선택해 주세요'}</dd><dt>주소</dt><dd>{row.place.address || '등록 주소 확인 전'}</dd></dl><div className="place-assistant__card-actions">{selectionAction(row.place)}<button type="button" onClick={() => openPlace(row.place)}>장소 자세히 보기</button>{onToggleSave && <button type="button" aria-pressed={savedIds.includes(row.place.id)} onClick={() => onToggleSave(row.place.id)}>{savedIds.includes(row.place.id) ? '보관함에 저장됨' : '보관함에 저장'}</button>}</div></article>)}<p className="place-assistant__hint">{selection ? `${selection.contextLabel}에 쓸 장소를 직접 골라 담으세요.` : onToggleSave ? savedPlaceHint || '마음에 드는 곳을 보관함에 담아 모임 약속이나 내 여행에 사용할 수 있어요.' : '비교한 후보의 정보는 장소 상세에서 확인할 수 있어요.'}</p></section>}
      </>}
    </section>
    {liveCriteria && selectedLiveQuery && registration && !prepared.issue && <section className="business-ai-live" aria-label="카카오 실시간 장소 후보">
      <div className="business-scope-title"><h4>카카오 실시간 장소 후보</h4><p>입력한 지역·업종·업체명과 거리 조건에 맞는 업체를 표시해요. 영업·가격·예약·상세 조건은 업체에 확인해 주세요.</p></div>
      {liveCriteria.queries.length>1&&<div className="place-assistant__examples" role="group" aria-label="실시간 추천 업종">{liveCriteria.queries.map((query,index)=><button type="button" key={query.label} aria-pressed={liveQueryIndex===index} onClick={()=>setLiveQueryIndex(index)}>{query.label}</button>)}</div>}
      <KakaoBusinessSearch key={`${registration.userId}:${liveCriteria.nonce}:${liveQueryIndex}:${selection?.scopeKey || ''}:${availableOrigin?.lat ?? ''}:${availableOrigin?.lng ?? ''}:${prepared.radiusMeters ?? ''}`} userId={registration.userId} onLogin={() => {}}
        embedded autoSearch initialQuery={selectedLiveQuery.query} initialCategory={selectedLiveQuery.category} constraints={{...prepared.constraints,kinds:selectedLiveQuery.kind?[selectedLiveQuery.kind]:prepared.constraints.kinds,cultureRequired:selectedLiveQuery.category==='CT1',cultureExcluded:selectedLiveQuery.category!=='CT1'&&(selectedLiveQuery.kind==='LEISURE'||selectedLiveQuery.kind==='LANDMARK'),terms:selectedLiveQuery.category==='CT1'?prepared.constraints.terms:prepared.constraints.terms.filter(term=>term.type!=='CULTURE')}}
        allowSave={!selection} useLabel={selection?.label || '약속에 사용'} onUsePlace={selection ? async place => selectionRef.current?.onSelect(place) : onRegisteredPlace}/>
    </section>}
  </div>;
  return inline ? content : <BottomSheet title="장소 찾기·비교" onClose={onClose}>{content}</BottomSheet>;
}
function PlusCompare() { return <span aria-hidden="true">＋</span>; }
