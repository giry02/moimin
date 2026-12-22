import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, LocateFixed, MapPin, Search } from 'lucide-react';
import type { Place } from '../data';
import KakaoBusinessSearch from '../group-site/KakaoBusinessSearch';
import { useKakaoBusinessRegistration } from '../group-site/kakaoBusinessRegistration';
import { directionsCoordinates } from '../placeDirections';
import { isChatSharedLocation, type ChatSharedLocation } from './chatSharedLocation';
import ChatKakaoStaticMap from './ChatKakaoStaticMap';
import './chat-location-share.css';

function shareablePlace(place: Place): ChatSharedLocation | null {
  if (place.personal || !directionsCoordinates(place)) return null;
  const location: ChatSharedLocation = {
    kind: 'PLACE', placeId: place.id, name: place.name, lat: place.lat, lng: place.lng,
    ...(place.address?.trim() ? { address: place.address.trim() } : {}),
  };
  return isChatSharedLocation(location) ? location : null;
}

export default function ChatLocationSharePanel({ userId, places, region, onShare }: {
  userId: string;
  places: Place[];
  region: string;
  onShare: (location: ChatSharedLocation) => Promise<boolean>;
}) {
  const registration = useKakaoBusinessRegistration();
  const searchId = useId();
  const [mode, setMode] = useState<'places' | 'current'>('places');
  const [provider, setProvider] = useState<'catalog' | 'kakao'>('catalog');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  const [selection, setSelection] = useState<ChatSharedLocation | null>(null);
  const [locating, setLocating] = useState(false);
  const [accuracy, setAccuracy] = useState<number>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const locationRequest = useRef(0);
  const shareRequest = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; locationRequest.current++; };
  }, []);
  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rows = places.filter(place => shareablePlace(place) && words.every(word =>
      `${place.name} ${place.area} ${place.address}`.toLowerCase().includes(word)));
    if (!query.trim() && region) rows.sort((a, b) => Number(b.area.includes(region)) - Number(a.area.includes(region)));
    return rows;
  }, [places, query, region]);

  function switchMode(value: 'places' | 'current') {
    locationRequest.current++;
    setMode(value); setSelection(null); setLocating(false); setError(''); setAccuracy(undefined);
  }

  function pickPlace(place: Place) {
    const candidate = shareablePlace(place);
    if (!candidate) return '지도 위치가 확인된 장소를 골라 주세요.';
    setSelection(candidate); setError('');
    return undefined;
  }

  function locate() {
    const requestId = ++locationRequest.current;
    setError(''); setSelection(null); setAccuracy(undefined);
    if (!navigator.geolocation) { setError('이 기기에서는 위치 확인을 지원하지 않아요. 장소 찾기를 이용해 주세요.'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(position => {
      if (!mounted.current || requestId !== locationRequest.current) return;
      setLocating(false);
      const location: ChatSharedLocation = {
        kind: 'CURRENT', name: '현재 위치', lat: position.coords.latitude, lng: position.coords.longitude,
      };
      if (!isChatSharedLocation(location)) { setError('현재 위치를 확인하지 못했어요. 다시 시도해 주세요.'); return; }
      setAccuracy(Number.isFinite(position.coords.accuracy) ? Math.round(position.coords.accuracy) : undefined);
      setSelection(location);
    }, reason => {
      if (!mounted.current || requestId !== locationRequest.current) return;
      setLocating(false);
      setError(reason.code === 1 ? '위치 권한이 허용되지 않았어요. 브라우저의 위치 설정을 확인해 주세요.' : '현재 위치를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  }

  async function share() {
    if (!selection || shareRequest.current) return;
    shareRequest.current = true; setSending(true); setError('');
    try {
      if (!await onShare(selection) && mounted.current) setError('위치를 보내지 못했어요. 연결 상태를 확인하고 다시 시도해 주세요.');
    } catch {
      if (mounted.current) setError('위치를 보내지 못했어요. 다시 시도해 주세요.');
    } finally {
      shareRequest.current = false;
      if (mounted.current) setSending(false);
    }
  }

  return <section className="tg-location-share" aria-label="지도·위치 공유">
    <div className="tg-location-tabs" role="group" aria-label="공유할 위치 종류">
      <button type="button" aria-pressed={mode === 'places'} disabled={sending} onClick={() => switchMode('places')}><MapPin size={17}/>장소 찾기</button>
      <button type="button" aria-pressed={mode === 'current'} disabled={sending} onClick={() => switchMode('current')}><LocateFixed size={17}/>현재 위치</button>
    </div>
    {selection ? <section className="tg-location-review" aria-label="보낼 위치 확인">
      <div className="tg-location-review-pin"><MapPin size={26} aria-hidden="true"/></div>
      <h3>{selection.name}</h3>
      {selection.address && <p>{selection.address}</p>}
      {selection.kind === 'CURRENT' && <>
        <p className="tg-location-coordinates">위도 {selection.lat.toFixed(5)} · 경도 {selection.lng.toFixed(5)}</p>
        {accuracy !== undefined && <small>위치 정확도 약 {accuracy.toLocaleString('ko-KR')}m</small>}
      </>}
      <ChatKakaoStaticMap key={`${selection.lat}:${selection.lng}`} location={selection} large/>
      <p className="tg-location-note">{selection.kind === 'CURRENT' ? '이 대화방의 멤버에게 현재 위치를 한 번 공유해요. 전송한 위치는 대화 기록에 남아요.' : '이 대화방에 장소를 공유하면 멤버가 지도와 길찾기를 열 수 있어요.'}</p>
      <button type="button" className="tg-location-primary" disabled={sending} onClick={() => void share()}>{sending ? '보내는 중…' : '이 위치 보내기'}</button>
      <button type="button" className="tg-location-back" disabled={sending} onClick={() => { setSelection(null); setError(''); setAccuracy(undefined); }}><ArrowLeft size={16}/>{mode === 'places' ? '다른 장소 고르기' : '현재 위치 다시 확인'}</button>
    </section> : mode === 'current' ? <div className="tg-location-current">
      <div className="tg-location-review-pin"><LocateFixed size={28} aria-hidden="true"/></div>
      <h3>내 위치 확인하기</h3>
      <p>기기의 위치를 한 번 확인한 후, 직접 전송 여부를 결정할 수 있어요. 지도 미리보기와 길찾기에는 위치 좌표를 카카오맵에 전달해요.</p>
      <button type="button" className="tg-location-primary" disabled={locating} onClick={locate}>{locating ? '현재 위치 확인 중…' : '현재 위치 확인'}</button>
    </div> : <>
      {registration?.userId === userId && <div className="tg-location-providers" role="group" aria-label="장소 검색 종류">
        <button type="button" aria-pressed={provider === 'catalog'} onClick={() => { setProvider('catalog'); setError(''); }}>등록 장소</button>
        <button type="button" aria-pressed={provider === 'kakao'} onClick={() => { setProvider('kakao'); setError(''); }}>카카오 검색</button>
      </div>}
      {provider === 'kakao' && registration?.userId === userId
        ? <KakaoBusinessSearch userId={userId} onLogin={() => setError('로그인 상태를 확인해 주세요.')} embedded initialQuery={query || region} onUsePlace={pickPlace} useLabel="공유할 장소 선택" allowSave={false}/>
        : <>
          <label className="tg-location-search" htmlFor={searchId}><Search size={18} aria-hidden="true"/><input id={searchId} type="search" value={query} onChange={event => { setQuery(event.target.value); setLimit(12); }} placeholder="장소명 또는 지역 검색" aria-label="등록 장소 검색"/></label>
          <p className="tg-location-result-count">{filtered.length}곳</p>
          <ul className="tg-location-results">{filtered.slice(0, limit).map(place => <li key={place.id}><button type="button" onClick={() => { const problem = pickPlace(place); if (problem) setError(problem); }}><span className="tg-location-list-pin"><MapPin size={18}/></span><span><strong>{place.name}</strong><small>{place.address || place.area}</small></span><ChevronRight size={17} aria-hidden="true"/></button></li>)}</ul>
          {!filtered.length && <p className="tg-location-note">검색어에 맞는 장소가 없어요. 다른 장소명을 입력해 주세요.</p>}
          {limit < filtered.length && <button type="button" className="tg-location-back" onClick={() => setLimit(current => current + 12)}>더 보기</button>}
        </>}
    </>}
    {error && <p role="alert" className="tg-location-error">{error}</p>}
  </section>;
}
