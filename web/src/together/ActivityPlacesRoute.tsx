import { placeDisplayLabel, type PlaceDisplayKind, placeDisplayKind } from '../placeDisplayKind';
import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Map as MapIcon, MapPin, MapPinCheck, MapPinPlus, MoreHorizontal, Plus, Route, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { Place } from '../data';
import GoogleDirectionsButton from '../GoogleDirectionsButton';
import { LazyInterestPlacesMap as InterestPlacesMap, LazyRouteMap as RouteMap } from '../LazyMaps';
import { BottomSheet } from '../BottomSheet';
import { getPlacePhotos } from '../PhotoPlaceCard';
import { PhotoCredit } from '../PublicTourismCredit';
import { getPhotoSource } from '../photoSources';
import type { TogetherState } from './model';
import { activityDayKey, activityMeetingPlaceSearchContext, selectActivityPlaces, type ActivityPlaceAction } from './activityPlaces';
import { placeSearchAiAvailable } from '../planningAiAvailability';
import KakaoBusinessSearch from '../group-site/KakaoBusinessSearch';
import { isKakaoPlaceUrl, useKakaoBusinessRegistration } from '../group-site/kakaoBusinessRegistration';
import './activity-places-route.css';

const MeetingPlaceAssistant = lazy(() => import('../PlaceAssistantSheet'));
const kindNames: Record<PlaceDisplayKind, string> = { LANDMARK: '명소', FOOD: '음식점', CAFE: '카페', STAY: '숙소', SHOP: '쇼핑', LEISURE: '레저', CULTURE: '문화시설' };
// The family sample meets at the railway exit, distinct from Busan Metro Exit 2.
// https://place.map.kakao.com/17491868
const familyMeetingExit = { name: '부산역 2번 출구', address: '부산 동구 중앙대로 206', lat: 35.11500762086877, lng: 129.0410821453515 };
export interface ActivityPlacesRouteProps {
  state: TogetherState; userId: string; groupId: string; activityId: string; places: Place[];
  onAction?: (action: ActivityPlaceAction) => boolean | Promise<boolean>;
  onOpenPlace?: (place: Place) => void;
  onSavePlace?: (place: Place) => void;
  /** Optional: open the host's existing place-vote flow in this exact appointment. */
  onCreatePlacePoll?: () => void;
  renderPlaceDetail?: (place: Place) => ReactNode;
  /** The host already shows the date and meeting point; put the live route first. */
  compactContext?: boolean;
}

/** Shared venue facts only. Can be hosted in a room sheet without changing room navigation. */
export function ActivityPlaceDetail({ place, onSavePlace }: { place: Place; onSavePlace?: (place: Place) => void }) {
  const photo = getPlacePhotos(place, place.source !== 'KAKAO')[0];
  const source = photo ? getPhotoSource(photo.image) : undefined;
  const illustrative = !source || source.placeId !== place.id;
  return <article className="activity-place-detail" data-place-id={place.id}>
    {photo && <><img src={photo.image} alt={illustrative ? `${place.name} 설명용 참고 사진` : photo.alt || place.name} loading="lazy"/>{illustrative ? <p className="activity-place-muted">설명용 사진 · 해당 장소의 실제 모습과 다를 수 있어요.</p> : photo.caption && <p className="activity-place-muted">{photo.caption}</p>}<PhotoCredit image={photo.image} sourceId={photo.sourceId}/></>}
    <small>{placeDisplayLabel(place, '명소')} · {place.area}</small><h3>{place.name}</h3>
    <p className="activity-place-address"><MapPin size={16}/><span>{place.address || '주소 확인 전'}</span></p>
    {place.description && <p>{place.description}</p>}
    {place.source === 'KAKAO' && isKakaoPlaceUrl(place.url) && <p className="activity-place-muted">카카오맵 제공 · <a href={place.url} target="_blank" rel="noopener noreferrer">업체 상세·후기 확인</a>{place.phone && <> · <a href={`tel:${place.phone}`}>{place.phone}</a></>}</p>}
    {place.duration && <p className="activity-place-muted">머무는 시간 참고 · {place.duration}</p>}
    <div className="activity-place-actions"><GoogleDirectionsButton place={place}/>{onSavePlace && <button type="button" onClick={() => onSavePlace(place)}>내 장소에 저장</button>}</div>
    <p className="activity-place-muted">영업·예약 가능 여부와 실제 이동 시간은 길찾기 및 장소 안내에서 확인해 주세요.</p>
  </article>;
}

export default function ActivityPlacesRoute(props: ActivityPlacesRouteProps) {
  return <ActivityPlacesBody key={`${props.userId}:${props.groupId}:${props.activityId}`} {...props}/>;
}
function ActivityPlacesBody({ state, userId, groupId, activityId, places, onAction, onOpenPlace, onSavePlace, onCreatePlacePoll, renderPlaceDetail, compactContext = false }: ActivityPlacesRouteProps) {
  const [view, setView] = useState<'route' | 'candidates'>('route');
  const [showCandidateMap, setShowCandidateMap] = useState(false);
  const registration = useKakaoBusinessRegistration();
  const [businessPicker, setBusinessPicker] = useState(false);
  const [picker, setPicker] = useState(false), [query, setQuery] = useState(''), [kind, setKind] = useState<PlaceDisplayKind | 'ALL'>('ALL');
  const [dayId, setDayId] = useState(''), [detail, setDetail] = useState<Place | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  const [assistantRevision, setAssistantRevision] = useState<number | null>(null);
  const pending = useRef(false);
  let context;
  try { context = selectActivityPlaces(state, userId, { groupId, activityId }, places); }
  catch { return <p className="activity-place-muted">현재 이 약속의 장소를 볼 수 없어요.</p>; }
  const { activity, group, candidates, days, venue, writable, canEdit, missingCandidateCount } = context;
  const meetingSearch = activityMeetingPlaceSearchContext(state, userId, { groupId, activityId }, places);
  const assistantStale = assistantRevision !== null && assistantRevision !== activity.revision;
  const meetingPoint = activity.meetingPoint.trim();
  const meetingPointName = meetingPoint.replace(/(?:^|\s*·\s*)(?:[01]?\d|2[0-3]):[0-5]\d$/, '').trim();
  const venueTitle = meetingPoint || '아직 정해지지 않았어요';
  const familyRailwayExit = group.id === 'family-busan' && activity.id === 'family-next' && !activity.venuePlaceId
    && meetingPointName === familyMeetingExit.name ? familyMeetingExit : undefined;
  const directionsPlace = venue ?? familyRailwayExit ?? (meetingPointName ? { name: meetingPointName, area: group.region } : undefined);
  const venueHint = activity.venuePlaceId ? '선택한 장소의 현재 정보를 찾지 못했어요.' : familyRailwayExit ? 'KTX 부산역 · 부산 동구 중앙대로 206' : '';
  const routeCount = days.reduce((count, day) => count + day.places.length, 0);
  const routeOnly = compactContext && routeCount > 0 && candidates.length === 0 && missingCandidateCount === 0;
  const activeView = routeCount ? routeOnly ? 'route' : view : 'candidates';
  const openPlace = (place: Place) => onOpenPlace ? onOpenPlace(place) : setDetail(place);
  const base = { groupId, activityId, expectedRevision: activity.revision };
  const run = async (input: ActivityPlaceAction, success: string) => {
    if (!onAction || pending.current) return false;
    pending.current = true; setBusy(true); setError(''); setStatus('');
    try {
      if (await onAction(input)) {
        setStatus(success);
        return true;
      }
      setError('변경하지 못했어요. 현재 장소를 확인하고 다시 선택해 주세요.');
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '장소를 변경하지 못했어요.'); }
    finally { pending.current = false; setBusy(false); }
    return false;
  };
  const currentDayId = days.some((day, index) => activityDayKey(day, index) === dayId) ? dayId : days[0] ? activityDayKey(days[0], 0) : undefined;
  const catalog = [...new Map(places.filter(place => !place.personal).map(place => [place.id, place])).values()];
  const search = query.trim().toLocaleLowerCase('ko-KR');
  const matching = catalog.filter(place => (kind === 'ALL' || placeDisplayKind(place) === kind) && (!search || [place.name, place.address, place.area].join(' ').toLocaleLowerCase('ko-KR').includes(search)));
  const region = group.region.trim().split(/\s+/)[0];
  const results = [...matching].sort((a, b) => Number(Boolean(region && `${b.area} ${b.address}`.includes(region))) - Number(Boolean(region && `${a.area} ${a.address}`.includes(region)))).slice(0, 12);
  const pins = [...new Map([...(venue ? [venue] : []), ...candidates].map(place => [place.id, place])).values()];
  const venueInformation = <div className="activity-venue-block"><div className="activity-venue"><MapPin size={19}/><div><small>만나는 장소</small>{venue ? <button type="button" onClick={() => openPlace(venue)}><strong>{venue.name}</strong><span>{venue.address || venue.area}</span></button> : <><strong>{venueTitle}</strong>{venueHint && <span>{venueHint}</span>}</>}</div>{directionsPlace && <GoogleDirectionsButton place={directionsPlace} className="activity-place-icon" iconOnly/>}</div>
    {writable && onAction && <div className="activity-venue-tools">{registration && <button type="button" className="activity-venue-recommend" aria-expanded={businessPicker} onClick={() => { setBusinessPicker(value => !value); setAssistantRevision(null); }}><Search size={17} aria-hidden="true"/>카카오 업체 검색</button>}<button type="button" className="activity-venue-recommend" aria-expanded={assistantRevision !== null} onClick={() => { setBusinessPicker(false); setAssistantRevision(value => value === null ? activity.revision : null); }}><Sparkles size={17} aria-hidden="true"/>{placeSearchAiAvailable ? 'AI로 만날 장소 찾기' : '만날 장소 추천받기'}</button>{onCreatePlacePoll && candidates.length > 1 && <button type="button" className="activity-venue-vote" onClick={onCreatePlacePoll}>투표로 함께 정하기</button>}</div>}
  </div>;
  return <section className={`activity-places${compactContext ? ' activity-places--compact-context' : ''}`} aria-label="약속 장소와 동선">
    <header className="activity-places-heading">
      <h2>장소와 동선{compactContext && routeCount > 0 && <span className="activity-route-total"> {routeCount}곳</span>}</h2>
      {writable && onAction && <button type="button" className="activity-place-icon activity-place-add" aria-label="장소 담기" title="장소 담기" aria-expanded={picker} onClick={() => setPicker(value => !value)}>
        <MapPinPlus size={20} aria-hidden="true"/>
      </button>}
    </header>
    {compactContext ? <details className="activity-venue-details"><summary><MapPin size={16} aria-hidden="true"/><span>{directionsPlace ? '만나는 장소 안내·길찾기' : '만나는 장소 안내'}</span><ChevronDown size={16} aria-hidden="true"/></summary>{venueInformation}</details> : venueInformation}
    {businessPicker && registration && writable && onAction && <section className="activity-venue-assistant" aria-label="카카오에서 약속 장소 찾기">
      <div className="activity-picker-title"><h3>{canEdit ? '실제 만나는 장소 선택' : '실제 업체 제안'}</h3><button type="button" aria-label="카카오 업체 검색 닫기" onClick={() => setBusinessPicker(false)}><X size={18}/></button></div>
      <KakaoBusinessSearch key={`${groupId}:${activityId}:${activity.revision}`} userId={userId} initialQuery={meetingSearch.region || group.region}
        onLogin={() => {}} embedded allowSave={false} useLabel={canEdit ? '이곳으로 정하기' : '장소 제안하기'} onUsePlace={async place => {
          if (await run({ ...base, type: canEdit ? 'SET_VENUE' : 'ADD_CANDIDATE', placeId: place.id }, `${place.name}${canEdit ? '을 만나는 장소로 정했어요.' : '을 후보로 제안했어요.'}`)) { setBusinessPicker(false); return null; }
          return '현재 약속과 선택한 장소를 다시 확인해 주세요.';
        }}/>
    </section>}
    {assistantRevision !== null && writable && onAction && <section className="activity-venue-assistant" aria-label="만나는 장소 추천">
      <div className="activity-picker-title"><h3>{canEdit ? '만날 장소를 찾아 바로 정해요' : '함께 만날 장소를 제안해요'}</h3><button type="button" aria-label="만나는 장소 추천 닫기" onClick={() => setAssistantRevision(null)}><X size={18}/></button></div>
      {!canEdit && <p className="activity-venue-search-note">제안은 후보에만 담겨요. 약속 편집자가 만날 장소를 확정해요.</p>}
      {assistantStale && <div className="activity-venue-stale" role="status"><p>약속 내용이 바뀌었어요. 현재 날짜와 장소를 확인한 뒤 계속해 주세요.</p><button type="button" onClick={() => setAssistantRevision(activity.revision)}>현재 약속으로 계속 찾기</button></div>}
      <fieldset disabled={assistantStale || busy}>
        <Suspense fallback={<p className="activity-venue-search-note" role="status">장소 추천을 여는 중…</p>}><MeetingPlaceAssistant inline active={!assistantStale && !detail} places={catalog}
          initialRegion={meetingSearch.region} initialDistrict={meetingSearch.district} initialOriginId={meetingSearch.originId} initialPrompt="함께 만날 장소를 찾아줘"
          ragScope={{groupId,activityId,server:group.sourceKind==='SERVER',people:Object.values(activity.participants).filter(status=>status==='JOINED').length || undefined,purpose:activity.kind==='TRIP'?'GROUP_TRIP':group.kind==='FAMILY'?'FAMILY':group.kind==='FRIENDS'?'FRIENDS':undefined}}
          onOpenPlace={openPlace} onClose={() => setAssistantRevision(null)}
          selection={{ scopeKey: `${userId}:${groupId}:${activityId}:${assistantRevision}:${canEdit ? 'confirm' : 'propose'}`, contextLabel: canEdit ? '이 약속 · 만나는 장소' : '이 약속 · 장소 제안', label: canEdit ? '이곳으로 정하기' : '장소 제안하기',
            selectedIds: canEdit ? activity.venuePlaceId ? [activity.venuePlaceId] : [] : [...(activity.placeCandidateIds ?? []), ...(activity.venuePlaceId ? [activity.venuePlaceId] : [])], reasonLabel: '추천 근거',
            onSelect: async place => {
              const ok = await run({ ...base, expectedRevision: assistantRevision, type: canEdit ? 'SET_VENUE' : 'ADD_CANDIDATE', placeId: place.id }, canEdit ? `${place.name}을 만나는 장소로 정했어요.` : `${place.name}을 만날 장소로 제안했어요.`);
              if (ok) { setAssistantRevision(null); return null; }
              return '현재 약속과 선택한 장소를 다시 확인해 주세요.';
            } }}/></Suspense>
      </fieldset>
    </section>}
    {picker && writable && onAction && <section className="activity-place-picker" aria-label="이 약속에 장소 담기">
      <div className="activity-picker-title"><h3>어디에 갈까요?</h3><button type="button" aria-label="장소 찾기 닫기" onClick={() => setPicker(false)}><X size={18}/></button></div>
      <label className="activity-place-search"><Search size={17}/><input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="장소 이름·지역·주소 검색" aria-label="장소 검색"/></label>
      <div className="activity-kind-filter" role="group" aria-label="장소 종류">{(['ALL', 'FOOD', 'CAFE', 'STAY', 'LANDMARK', 'CULTURE', 'SHOP', 'LEISURE'] as const).map(value => <button type="button" key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>{value === 'ALL' ? '전체' : kindNames[value]}</button>)}</div>
      <p className="activity-place-muted">음식점·카페·숙소만으로도 약속을 만들 수 있어요.</p>{registration && <button type="button" className="activity-venue-select" onClick={() => { setBusinessPicker(true); setPicker(false); }}><Search size={16}/>카카오에서 실제 업체 찾기</button>}
      <div className="activity-picker-results">{results.map(place => { const added = activity.placeCandidateIds?.includes(place.id), isVenue = activity.venuePlaceId === place.id; return <div className="activity-picker-result" key={place.id}><button type="button" className="activity-result-info" onClick={() => openPlace(place)}><small>{placeDisplayLabel(place, '명소')}</small><strong>{place.name}</strong><span>{place.address || place.area}</span></button><div className="activity-result-controls">{canEdit && <button type="button" className="activity-venue-select" disabled={busy || isVenue} onClick={() => void run({ ...base, type: 'SET_VENUE', placeId: place.id }, `${place.name}을 만나는 장소로 정했어요.`)} aria-label={`${place.name} ${isVenue ? '만나는 장소' : '만날 곳으로'}`}><MapPinCheck size={16}/>{isVenue ? '만나는 장소' : '만날 곳으로'}</button>}<button type="button" className={canEdit ? 'activity-result-add' : 'activity-venue-select'} disabled={busy || added} onClick={() => void run({ ...base, type: 'ADD_CANDIDATE', placeId: place.id }, `${place.name}을 이 약속의 후보에 제안했어요.`)} aria-label={`${place.name} ${added ? '담은 후보' : canEdit ? '후보에 담기' : '장소 제안하기'}`}>{added ? <Check size={18}/> : <Plus size={18}/>}<span>{added ? '제안됨' : canEdit ? '후보 담기' : '장소 제안하기'}</span></button></div></div>; })}</div>
      {!results.length && <p className="activity-place-muted">조건에 맞는 공개 장소가 없어요. 다른 이름이나 지역을 검색해 주세요.</p>}
      {matching.length > results.length && <p className="activity-place-muted">{matching.length}곳 중 12곳 · 지역이나 지점명으로 좁혀 주세요.</p>}
    </section>}
    {!routeOnly && <div className="activity-place-toolbar">
      <div className="activity-place-tabs" role="group" aria-label="장소 보기">
        <button type="button" aria-pressed={activeView === 'route'} disabled={!routeCount} onClick={() => setView('route')}>방문 동선 <span>{routeCount}</span></button>
        <button type="button" aria-pressed={activeView === 'candidates'} onClick={() => setView('candidates')}>후보 장소 <span>{candidates.length}</span></button>
      </div>
      {activeView === 'candidates' && pins.length > 0 && <button type="button" className="activity-place-icon" aria-label="후보 지도 보기" title="후보 지도 보기" aria-expanded={showCandidateMap} onClick={() => setShowCandidateMap(value => !value)}>
        <MapIcon size={19} aria-hidden="true"/>
      </button>}
    </div>}
    {activeView === 'route' ? <div className="activity-route-days">
      {days.map((day, index) => {
        const routeDayId = activityDayKey(day, index);
        return <section key={routeDayId} className="activity-route-day">
          <div className="activity-day-heading"><h3>DAY {day.day}</h3><span>{/^\d{4}-\d{2}-\d{2}$/.test(day.date) ? day.date : '날짜 미정'} · {day.places.length}곳</span></div>
          {day.places.length > 0 && <Suspense fallback={<p className="activity-map-loading">동선 지도를 불러오는 중…</p>}>
            <RouteMap places={day.places} onSelectVisit={id => { const place = day.places.find(item => item.visitId === id); if (place) openPlace(place); }}/>
          </Suspense>}
          <ol className="activity-route-list">
            {day.places.map((place, placeIndex) => {
              const visitId = place.visitId;
              return <li key={visitId || `${place.id}:${placeIndex}`}>
                <span className="activity-stop-number">{placeIndex + 1}</span>
                <div className="activity-stop-body">
                  <button type="button" className="activity-stop-info" onClick={() => openPlace(place)}>
                    <small>{place.time || '시각 미정'} · {placeDisplayLabel(place, '명소')}{place.bookingFixed ? ' · 고정 방문' : ''}</small>
                    <strong>{place.name}</strong><span>{place.address || place.area}</span>
                  </button>
                  <div className="activity-stop-actions">
                    <GoogleDirectionsButton place={place} className="activity-place-icon activity-directions" iconOnly/>
                    {canEdit && onAction && visitId && <>
                      <button type="button" className="activity-place-icon" disabled={busy || placeIndex === 0 || place.bookingFixed || day.places[placeIndex - 1]?.bookingFixed} aria-label={`${place.name} 방문 순서 앞으로`} title="방문 순서 앞으로" onClick={() => void run({ ...base, type: 'MOVE_STOP', dayId: routeDayId, visitId, direction: -1 }, '방문 순서를 바꿨어요.')}><ArrowUp size={17} aria-hidden="true"/></button>
                      <button type="button" className="activity-place-icon" disabled={busy || placeIndex === day.places.length - 1 || place.bookingFixed || day.places[placeIndex + 1]?.bookingFixed} aria-label={`${place.name} 방문 순서 뒤로`} title="방문 순서 뒤로" onClick={() => void run({ ...base, type: 'MOVE_STOP', dayId: routeDayId, visitId, direction: 1 }, '방문 순서를 바꿨어요.')}><ArrowDown size={17} aria-hidden="true"/></button>
                      <button type="button" className="activity-place-icon" disabled={busy || place.bookingFixed} aria-label={`${place.name} 방문에서 제외`} title="방문에서 제외" onClick={() => void run({ ...base, type: 'REMOVE_STOP', dayId: routeDayId, visitId }, '이 방문을 동선에서 제외했어요.')}><Trash2 size={17} aria-hidden="true"/></button>
                    </>}
                  </div>
                </div>
              </li>;
            })}
          </ol>
        </section>;
      })}
    </div> : <div className="activity-candidates">
      {canEdit && candidates.length > 0 && days.length > 1 && <label className="activity-target-day">
        방문에 추가할 DAY
        <select value={currentDayId} onChange={event => setDayId(event.target.value)}>
          {days.map((day, index) => <option key={activityDayKey(day, index)} value={activityDayKey(day, index)}>DAY {day.day} · {day.date || '날짜 미정'}</option>)}
        </select>
      </label>}
      {showCandidateMap && pins.length > 0 && <div className="activity-candidate-map">
        <Suspense fallback={<p className="activity-map-loading">장소 지도를 불러오는 중…</p>}>
          <InterestPlacesMap places={pins} onSelectPlace={openPlace} heading="약속 장소 위치" ariaLabel="약속 후보 지도" mapLabel="후보 장소와 만나는 장소 위치"/>
        </Suspense>
      </div>}
      {!candidates.length && <div className="activity-place-empty">
        <MapPin size={24} aria-hidden="true"/><strong>{venue ? '추가로 제안된 장소가 없어요' : writable ? '함께 가고 싶은 곳을 담아요' : '이 약속에 저장된 후보 장소가 없어요'}</strong>
        {writable && onAction && <button type="button" onClick={() => setPicker(true)}>장소 찾아 담기<ChevronRight size={16} aria-hidden="true"/></button>}
      </div>}
      {candidates.map(place => {
        const isVenue = activity.venuePlaceId === place.id;
        return <article className="activity-candidate" key={place.id}>
          <div className="activity-candidate-row">
            <button type="button" className="activity-candidate-info" onClick={() => openPlace(place)}>
              {place.image && <img src={place.image} alt="" loading="lazy"/>}
              <span><small>{placeDisplayLabel(place, '명소')}{isVenue && ' · 만나는 장소'}</small><strong>{place.name}</strong><span>{place.address || place.area}</span></span>
              <ChevronRight size={16} aria-hidden="true"/>
            </button>
            <GoogleDirectionsButton place={place} className="activity-place-icon activity-directions" iconOnly/>
            {canEdit && onAction && <details className="activity-candidate-options" name="activity-candidate-options">
              <summary className="activity-place-icon" aria-label={`${place.name} 후보 관리`} title="후보 관리"><MoreHorizontal size={20} aria-hidden="true"/></summary>
              <div className="activity-candidate-actions">
                <button type="button" disabled={busy} onClick={async () => {
                  if (await run({ ...base, type: 'ADD_STOP', placeId: place.id, dayId: currentDayId }, '방문 동선에 추가했어요.')) setView('route');
                }}><Route size={16} aria-hidden="true"/>방문에 추가</button>
                <button type="button" disabled={busy} aria-label={`${place.name} 후보에서 제외`} onClick={() => void run({ ...base, type: 'REMOVE_CANDIDATE', placeId: place.id }, '이 약속의 후보에서 제외했어요.')}><X size={16} aria-hidden="true"/>후보에서 제외</button>
              </div>
            </details>}
          </div>
          {canEdit && onAction && <div className="activity-candidate-confirm"><button type="button" className="activity-venue-select" disabled={busy || isVenue} onClick={() => void run({ ...base, type: 'SET_VENUE', placeId: place.id }, `${place.name}을 만나는 장소로 정했어요.`)} aria-label={`${place.name} ${isVenue ? '만나는 장소' : '만날 곳으로'}`}><MapPinCheck size={16} aria-hidden="true"/>{isVenue ? '만나는 장소' : '만날 곳으로'}</button></div>}
        </article>;
      })}
      {missingCandidateCount > 0 && <p className="activity-place-muted">현재 정보를 찾을 수 없는 후보 {missingCandidateCount}곳이 있어요.</p>}
    </div>}
    {detail && <BottomSheet title={detail.name} onClose={() => setDetail(null)}><div className="activity-inline-detail">{renderPlaceDetail ? renderPlaceDetail(detail) : <ActivityPlaceDetail place={detail} onSavePlace={onSavePlace}/>}</div></BottomSheet>}
    {error && <p className="activity-place-error" role="alert">{error}</p>}{status && <p className="activity-place-status" role="status">{status}</p>}
  </section>;
}
