import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Bookmark, Check, MapPin, Search } from 'lucide-react';
import { isLocalBackend } from '../localBackend';
import type { Place } from '../data';
import { placeDisplayLabel } from '../placeDisplayKind';
import GoogleDirectionsButton from '../GoogleDirectionsButton';
import { useKakaoBusinessRegistration } from './kakaoBusinessRegistration';
import { matchesRecommendationBusiness, searchDistanceMeters, type PlaceRecommendationConstraints, type PlaceSearchPosition } from '../placeRecommendationCriteria';
import { formatPlaceSearchDistance } from '../placeSearchPresentation';
import { useVenuePreference } from '../venuePreference';
import { preparePlaceAssistant } from '../placeAssistantModel';
import { venueCuisineCode } from '../venueRag';
import './kakao-business-search.css';

const categories = [
  ['', '전체'], ['FD6', '음식점'], ['CE7', '카페'], ['AD5', '숙소'], ['AT4', '명소'],
  ['CT1', '문화시설'], ['PK6', '주차장'], ['MT1', '마트'], ['CS2', '편의점'],
] as const;
export type KakaoCategory = (typeof categories)[number][0];
type Business = {
  providerId: string; name: string; category: string; categoryCode: string; address: string; area?: string;
  phone: string; lat: number; lng: number; url: string; distanceMeters?: number; selectionToken?: string;
};
type SearchResult = { source: 'KAKAO'; results: Business[]; page: number; hasMore: boolean; totalCount: number };
interface Props {
  userId: string; onLogin: () => void;
  initialQuery?: string; initialCategory?: KakaoCategory; autoSearch?: boolean; embedded?: boolean;
  onUsePlace?: (place: Place) => void | string | null | Promise<void | string | null>;
  useLabel?: string; allowSave?: boolean;
  constraints?: PlaceRecommendationConstraints;
  onPickPosition?: (position: PlaceSearchPosition) => void;
}

export default function KakaoBusinessSearch({ userId, onLogin, initialQuery = '', initialCategory = '', autoSearch = false, embedded = false,
  onUsePlace, useLabel = '약속에 사용', allowSave = true, constraints, onPickPosition }: Props) {
  const registration = useKakaoBusinessRegistration();
  const preference = useVenuePreference();
  const fieldId = useId();
  const [query, setQuery] = useState(initialQuery), [category, setCategory] = useState<KakaoCategory>(initialCategory);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false), [message, setMessage] = useState('');
  const [searched, setSearched] = useState({ query: '', category: '', page: 1 });
  const [choosing, setChoosing] = useState(''), [choiceError, setChoiceError] = useState('');
  const savedIds = registration?.savedPlaceIds ?? [];
  const pending = useRef<AbortController | null>(null), selection = useRef<AbortController | null>(null);
  const authenticated = registration?.userId === userId;
  useEffect(() => () => { pending.current?.abort(); selection.current?.abort(); }, []);
  useEffect(() => {
    if (autoSearch && userId && initialQuery.trim()) {
      void run(initialQuery, initialCategory);
    }
  }, [autoSearch, userId, initialQuery, initialCategory, constraints?.origin?.lat, constraints?.origin?.lng, constraints?.radiusMeters]);

  if (!isLocalBackend()) return <section className="kakao-business-search"><p>실시간 업체 검색은 클라우드 계정 서비스에서 이용할 수 있어요.</p><a className="business-link" href="https://spotinmoim-cloud.vercel.app/#business-search">클라우드 업체 검색 열기</a></section>;
  if (!userId) return <section className="kakao-business-search"><p>로그인하면 카카오맵에서 실제 업체를 검색할 수 있어요.</p><button className="business-primary" type="button" onClick={onLogin}>로그인</button></section>;

  async function run(value: string, code: string, page = 1) {
    const trimmed = value.trim();
    if (!trimmed) { setMessage('업체명이나 지역을 입력해 주세요.'); return; }
    if (selection.current) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setSearched({ query: trimmed, category: code, page });
    setLoading(true); setMessage(''); setChoiceError(''); setResult(null);
    try {
      const response = await fetch('/api/business/search', {
        method: 'POST', credentials: 'same-origin', signal: request.signal,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': userId },
        body: JSON.stringify({ query: trimmed, category: code, page, ...(constraints?.origin ? { lat:constraints.origin.lat,lng:constraints.origin.lng,sort:'distance', ...(constraints.radiusMeters!==undefined?{radius:constraints.radiusMeters}:{}) } : {}) }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json() as SearchResult;
      if (data.source !== 'KAKAO' || !Array.isArray(data.results)) throw new Error('invalid');
      if (!request.signal.aborted) {
        const rows = constraints ? data.results.filter(place => matchesRecommendationBusiness(place,constraints)) : data.results;
        if (constraints?.origin) rows.sort((left,right)=>(searchDistanceMeters(constraints.origin!,left)??Infinity)-(searchDistanceMeters(constraints.origin!,right)??Infinity));
        setResult({ ...data, results:rows });
        if (!embedded && page===1 && preference?.preference?.enabled) {
          const prepared = preparePlaceAssistant({prompt:trimmed},[]);
          const categoryMap: Record<string,string> = {FD6:'FOOD',CE7:'CAFE',AD5:'STAY',CT1:'CULTURE',AT4:'LANDMARK',MT1:'SHOP',CS2:'SHOP'};
          const trackedCategory = categoryMap[code] || (prepared.requestedKinds.length===1 ? prepared.cultureRequested?'CULTURE':prepared.requestedKinds[0] : 'ALL');
          if (prepared.region || trackedCategory!=='ALL') preference.track({action:'SEARCH',region:prepared.region,category:trackedCategory,cuisine:venueCuisineCode(prepared.specificTerms.find(term=>term.type==='CUISINE')?.label)});
        }
      }
    } catch (error) {
      if (!request.signal.aborted) {
        const status = error instanceof Error ? error.message : '';
        setMessage(status === '429' ? '검색 요청이 많아요. 잠시 뒤 다시 시도해 주세요.' : status === '401' ? '로그인 상태를 확인해 주세요.' : '업체를 불러오지 못했어요. 연결을 확인해 주세요.');
      }
    } finally {
      if (pending.current === request && !request.signal.aborted) setLoading(false);
    }
  }
  function submit(event: FormEvent) { event.preventDefault(); event.stopPropagation(); void run(query, category); }
  async function choose(business: Business, action: 'save' | 'use') {
    if (!registration || !authenticated || selection.current || !business.selectionToken) return;
    const request = new AbortController();
    selection.current = request; setChoosing(business.providerId); setChoiceError('');
    try {
      const place = await registration.register(business.selectionToken, request.signal);
      if (request.signal.aborted) return;
      if (action === 'save') {
        await registration.save(place);
        if (request.signal.aborted) return;
      } else {
        const problem = await onUsePlace?.(place);
        if (problem && !request.signal.aborted) setChoiceError(problem);
      }
    } catch (error) {
      if (!request.signal.aborted) setChoiceError(error instanceof Error ? error.message : '업체를 등록하지 못했어요. 다시 검색해 주세요.');
    } finally {
      if (selection.current === request) { selection.current = null; if (!request.signal.aborted) setChoosing(''); }
    }
  }

  return <section className={`kakao-business-search${embedded ? ' kakao-business-search--embedded' : ''}`} aria-label="카카오 업체 검색">
    {constraints ? <p className="business-applied"><small>검색어</small><strong>{initialQuery}</strong>{constraints.origin && <small>{constraints.origin.name} 기준{constraints.radiusMeters!==undefined?` · ${formatPlaceSearchDistance(constraints.radiusMeters/1000).replace('직선 ','')} 이내`:''}</small>}</p> : <form onSubmit={submit} className="business-form">
      <label htmlFor={`${fieldId}-query`}>업체명 또는 지역·업종</label>
      <div className="business-input-row"><input id={`${fieldId}-query`} type="search" placeholder="예: 성수동 카페" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} required/>
        <button className="business-primary" type="submit" disabled={loading || Boolean(choosing)}><Search size={17} aria-hidden="true"/>검색</button></div>
      <label htmlFor={`${fieldId}-category`}>업체 종류</label><select id={`${fieldId}-category`} value={category} onChange={event => setCategory(event.target.value as KakaoCategory)}>
        {categories.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select>
    </form>}
    {loading && <p className="business-status" role="status"><span className="business-spinner" aria-hidden="true"/>카카오에서 업체를 찾고 있어요…</p>}
    {message && <div className="business-error" role="alert"><p>{message}</p>{searched.query && <button type="button" onClick={() => void run(searched.query, searched.category, searched.page)}>다시 검색</button>}</div>}
    {choiceError && <p className="business-error" role="alert">{choiceError}</p>}
    {result && <>
      <header className="business-result-heading"><h3>{constraints?'조건에 맞는 업체':'검색 결과'} {result.results.length}곳</h3><small>카카오맵 · {constraints?.origin?'가까운순':'정확도순'}</small></header>
      {!result.results.length && <p className="business-status">{constraints ? result.hasMore ? '현재 페이지에 조건과 맞는 업체가 없어요. 다음 페이지 또는 검색 조건을 확인해 주세요.' : '조건을 확인할 수 있는 업체가 없어요. 지역·업종·업체명·반경을 확인해 주세요.' : '검색 결과가 없어요. 지역이나 업종을 바꿔 보세요.'}</p>}
      <ul className="business-results">{result.results.map(place => <li key={place.providerId}>
        <div className="business-row"><span className="business-marker"><MapPin size={23} aria-hidden="true"/></span><div className="business-facts"><small>{place.categoryCode==='CT1' ? placeDisplayLabel({kind:'LEISURE',name:place.name,description:place.category,source:'KAKAO'}) : place.category}</small><strong>{place.name}</strong><span>{place.address}</span>{constraints?.origin && <span className="business-distance">{formatPlaceSearchDistance((searchDistanceMeters(constraints.origin,place)??NaN)/1000)}</span>}{place.phone && <a href={`tel:${place.phone}`}>{place.phone}</a>}</div></div>
        {onPickPosition && <div className="business-actions"><button type="button" className="business-primary" aria-label={`${place.name} 거리 기준으로 선택`} onClick={() => onPickPosition({name:place.name,lat:place.lat,lng:place.lng})}>거리 기준으로 선택</button></div>}
        {authenticated && place.selectionToken && (onUsePlace || allowSave) && <div className="business-actions business-actions--select">
          {onUsePlace && <button type="button" className="business-primary" disabled={Boolean(choosing)} aria-label={`${place.name} ${useLabel}`} onClick={() => void choose(place, 'use')}>{choosing === place.providerId ? '등록 중…' : useLabel}</button>}
          {allowSave && <button type="button" disabled={Boolean(choosing) || savedIds.includes('kakao-'+place.providerId)} onClick={() => void choose(place, 'save')} aria-label={`${place.name} 장소 저장`}>{savedIds.includes('kakao-'+place.providerId) ? <Check size={16}/> : <Bookmark size={16}/>} {savedIds.includes('kakao-'+place.providerId) ? '저장됨' : '장소 저장'}</button>}
        </div>}
        <div className="business-actions"><GoogleDirectionsButton place={{ name: place.name, address: place.address, lat: place.lat, lng: place.lng }} label="길찾기"/>
          <a href={place.url} target="_blank" rel="noopener noreferrer">카카오맵 상세·후기</a></div>
      </li>)}</ul>
      {(result.page > 1 || result.hasMore) && <nav className="business-pagination" aria-label="검색 결과 페이지"><button type="button" disabled={result.page <= 1 || loading || Boolean(choosing)} onClick={() => void run(searched.query, searched.category, result.page - 1)}>이전</button><span>{result.page} 페이지</span><button type="button" disabled={!result.hasMore || loading || Boolean(choosing)} onClick={() => void run(searched.query, searched.category, result.page + 1)}>다음</button></nav>}
    </>}
  </section>;
}
