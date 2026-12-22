import { isLocalBackend } from './localBackend';
import { ServiceError } from './serviceRequest';
import { lazy, Suspense, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowUpRight, Car, LocateFixed, Navigation, TrainFront, Footprints } from 'lucide-react';
import { ROUTE_DIRECTIONS_CONSENT_VERSION } from '../../shared/hybridBridge.ts';
import { BottomSheet, useBottomSheetDetail } from './BottomSheet';
import { LazyRouteMap as RouteMap } from './LazyMaps';
import { isSkCRouteDemo, SEOUL_FOREST_ROUTE_DESTINATION, SK_C_ROUTE_ORIGIN, SK_C_TRANSIT_EMBED } from './directionsDemo';
import { isNativeShell, openExternal } from './nativeBridge';
import { isNativeCurrentLocationAvailable, requestNativeCurrentPosition } from './nativeLocationBridge';
import DirectionsDestinationSearch from './DirectionsDestinationSearch';
import {
  directionsCoordinates, fetchKakaoCarDirections, fetchKakaoDirections, googleDirectionsUrl, kakaoDirectionsUrl,
  naverDirectionsUrl, placeDirectionsEndpoint, type DirectionsPlace, type GoogleTravelMode, type KakaoRoute, type RouteCoordinates,
} from './placeDirections';
import { kakaoDayRouteEndpoint } from './routeData';
import './google-directions.css';

const KakaoDirectionsMap = lazy(() => import('./KakaoDirectionsMap'));
const kakaoMapKey = import.meta.env.VITE_KAKAO_MAP_JAVASCRIPT_KEY?.trim();
const kakaoEndpoint = typeof window !== 'undefined'
  ? placeDirectionsEndpoint(isLocalBackend() ? '/api/routes/directions' : import.meta.env.VITE_PLACE_DIRECTIONS_ENDPOINT?.trim(), window.location.origin)
  : null;
const drivingEndpoint = typeof window !== 'undefined'
  ? kakaoDayRouteEndpoint(isLocalBackend() ? '/api/routes/day' : import.meta.env.VITE_KAKAO_ROUTE_ENDPOINT?.trim() || '', window.location.origin)
  : null;

const modes = [
  { value: 'transit', ko: '대중교통', en: 'Transit', icon: TrainFront },
  { value: 'driving', ko: '자동차', en: 'Driving', icon: Car },
  { value: 'walking', ko: '도보', en: 'Walking', icon: Footprints },
] as const;

type Props = {
  place: DirectionsPlace;
  className?: string;
  iconOnly?: boolean;
  label?: string;
  en?: boolean;
  beforeLaunch?: () => boolean | void;
};

type RouteState = {
  origin?: RouteCoordinates;
  route?: KakaoRoute;
  phase: 'idle' | 'locating' | 'loading' | 'ready' | 'location-error' | 'route-error' | 'login-required' | 'no-route';
};

function getCurrentPosition(signal: AbortSignal): Promise<{ latitude: number; longitude: number }> {
  if (isNativeCurrentLocationAvailable('ROUTE_DIRECTIONS')) {
    return requestNativeCurrentPosition({ signal, consent: {
      accepted: true, version: ROUTE_DIRECTIONS_CONSENT_VERSION, purpose: 'ROUTE_DIRECTIONS',
    } });
  }
  if (isNativeShell()) return Promise.reject(new Error('Location bridge unavailable'));
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Geolocation unavailable')); return; }
    navigator.geolocation.getCurrentPosition(position => resolve(position.coords), reject,
      { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
  });
}

export function DirectionsOptions({ place, en, beforeLaunch }: Pick<Props, 'place' | 'en' | 'beforeLaunch'>) {
  const demo = isSkCRouteDemo(place);
  const [selectedPlace, setSelectedPlace] = useState<DirectionsPlace>();
  const targetPlace = selectedPlace ?? place;
  const destination = directionsCoordinates(targetPlace);
  const [mode, setMode] = useState<GoogleTravelMode>('transit');
  const [state, setState] = useState<RouteState>({ phase: 'idle' });
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);

  const transit = mode === 'transit';
  const nativeLocationReady = !isNativeShell() || isNativeCurrentLocationAvailable('ROUTE_DIRECTIONS');
  const canLocate = !demo && nativeLocationReady && Boolean(destination);
  const mapEndpointSupportsMode = kakaoEndpoint && (mode !== 'driving' || kakaoEndpoint.pathname === '/api/place-directions');
  const routeSource = mode === 'driving' && drivingEndpoint ? 'kakao-mobility' : mapEndpointSupportsMode ? 'kakao' : null;
  const canQueryRoute = Boolean(routeSource && destination);
  const busy = state.phase === 'locating' || state.phase === 'loading';
  const mobilityLabel = en ? 'Kakao Mobility' : '카카오모빌리티';
  const provider = routeSource === 'kakao-mobility' ? mobilityLabel : (en ? 'KakaoMap' : '카카오맵');

  const queryRoute = async (origin: RouteCoordinates, controller: AbortController) => {
    if (!routeSource || !destination) { setState({ phase: 'ready', origin }); return; }
    setState({ phase: 'loading', origin });
    const route = routeSource === 'kakao-mobility' && drivingEndpoint
      ? await fetchKakaoCarDirections(drivingEndpoint, origin, destination, controller.signal)
      : kakaoEndpoint ? await fetchKakaoDirections(kakaoEndpoint, mode, origin, destination, controller.signal) : null;
    if (!controller.signal.aborted && activeRequest.current === controller) setState(route ? { phase: 'ready', origin, route } : { phase: 'no-route', origin });
  };

  const chooseMode = (value: GoogleTravelMode) => {
    if (value === mode) return;
    activeRequest.current?.abort();
    activeRequest.current = null;
    setMode(value);
    // Retaining the start for an external link does not authorize sending it to a new provider.
    setState({ phase: 'idle', origin: state.origin });
  };

  const locate = async () => {
    if (!canLocate || activeRequest.current || beforeLaunch?.() === false) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const { signal } = controller;
    let origin: RouteCoordinates | undefined;
    try {
      setState({ phase: 'locating' });
      const position = await getCurrentPosition(signal);
      if (signal.aborted) return;
      origin = directionsCoordinates({ name: '', lat: position.latitude, lng: position.longitude }) ?? undefined;
      if (!origin) throw new Error('Invalid device location');
      await queryRoute(origin, controller);
    } catch (error) {
      if (!signal.aborted && error instanceof ServiceError && error.status === 401) setState({ phase: 'login-required' });
      else if (!signal.aborted) setState(origin ? { phase: 'route-error', origin } : { phase: 'location-error' });
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null;
    }
  };

  const handleLaunch = (event: MouseEvent<HTMLAnchorElement>) => {
    if (beforeLaunch?.() === false) event.preventDefault();
    else if (isNativeShell()) {
      event.preventDefault();
      openExternal(event.currentTarget.href);
    }
  };

  const confirmedOrigin = demo ? { name: SK_C_ROUTE_ORIGIN.name, address: SK_C_ROUTE_ORIGIN.address }
    : state.origin ? { name: en ? 'Current location' : '현재 위치', ...state.origin } : undefined;
  const transitMap = transit && demo ? SK_C_TRANSIT_EMBED : null;
  const fallbackUrl = demo
    ? googleDirectionsUrl({ name: SEOUL_FOREST_ROUTE_DESTINATION.name, address: SEOUL_FOREST_ROUTE_DESTINATION.address }, mode, confirmedOrigin)
    : kakaoDirectionsUrl(targetPlace, mode, confirmedOrigin);
  const fallbackLabel = demo ? (en ? 'Open Google Maps' : '구글 지도에서 자세히 보기')
    : (en ? 'Open KakaoMap' : '카카오맵에서 자세히 보기');
  const locationLabel = state.phase === 'locating' ? (en ? 'Finding location…' : '현재 위치 확인 중…')
    : state.phase === 'loading' ? (en ? 'Finding route…' : '경로 찾는 중…')
    : state.phase !== 'idle' && (state.origin || state.phase === 'location-error') ? (en ? 'Search again from current location' : '현재 위치로 다시 조회')
    : canQueryRoute ? (en ? 'Use current location' : '현재 위치로 경로 보기') : (en ? 'Choose current location as start' : '현재 위치를 출발지로 선택');
  const mapLoading = <p className="google-directions-note" role="status">{en ? 'Loading map…' : '지도를 불러오는 중이에요.'}</p>;

  return <div className="google-directions-options">
    <div className="google-directions-origin">
      <LocateFixed size={19} aria-hidden="true" />
      <span><strong>{demo ? 'SK-C타워' : (en ? 'Current location' : '현재 위치')}</strong>
        <small>{demo ? (en ? 'Demo start · 15 Chungmu-ro, Jung-gu, Seoul' : '시연 출발지 · 서울 중구 충무로 15')
          : state.origin ? (en ? 'Starting point confirmed' : '출발지 확인 완료') : (en ? 'Starting point' : '출발지')}</small></span>
    </div>
    <div className="google-directions-modes" role="group" aria-label={en ? 'Travel mode' : '이동수단'}>
      {modes.map(({ value, ko, en: english, icon: Icon }) => <button type="button" key={value} aria-pressed={mode === value} onClick={() => chooseMode(value)}>
        <Icon size={17} aria-hidden="true" />{en ? english : ko}
      </button>)}
    </div>
    {canLocate && <div className="google-directions-setup">
      {(!state.origin || state.phase === 'idle' && canQueryRoute) && <p>{canQueryRoute ? en ? `To find your route, share your current coordinates and destination with ${provider}. The app does not save your current coordinates.`
        : `경로를 찾을 때 현재 위치 좌표와 목적지를 ${provider}에 전달해요. 현재 위치는 앱에 저장하지 않아요.`
        : en ? 'Choose your current location as the start, then continue in KakaoMap. Your location is not saved.' : '현재 위치를 출발지로 고른 뒤 카카오맵에서 경로를 확인해요. 위치는 저장하지 않아요.'}</p>}
      <button type="button" className={state.phase === 'ready' ? 'google-directions-retry' : 'google-directions-primary'}
        onClick={locate} disabled={busy}>{locationLabel}</button>
    </div>}
    {busy && <p className="sr-only" role="status">{locationLabel}</p>}
    {state.phase === 'login-required' && <p role="status">{en ? 'Sign in to get directions in the app.' : '앱에서 길찾기를 이용하려면 먼저 로그인해 주세요.'}</p>}
    {state.phase === 'location-error' && <p className="google-directions-note" role="status">{en
      ? 'We couldn’t get your location. Check device location and app permissions, then try again.'
      : '현재 위치를 확인하지 못했어요. 기기의 위치 설정과 권한을 확인하고 다시 눌러 주세요.'}</p>}
    {(state.phase === 'route-error' || state.phase === 'no-route') && <p className="google-directions-note" role="status">{state.phase === 'no-route'
      ? (en ? 'No route was found for this destination.' : '이 목적지까지의 경로를 찾지 못했어요.')
      : (en ? 'We couldn’t load the route. Try again or open an external map.' : '경로를 불러오지 못했어요. 다시 조회하거나 아래 지도를 열어 주세요.')}</p>}
    {transitMap && <section className="google-directions-preview" aria-label={en ? 'Google Maps transit route' : '구글 대중교통 경로'}>
      <iframe title={en ? 'Google Maps transit route' : '구글 지도 대중교통 경로'} src={transitMap}
        referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
    </section>}
    {!demo && destination && (kakaoMapKey || state.route) && <Suspense fallback={mapLoading}>
      <KakaoDirectionsMap sdkKey={kakaoMapKey || ''} route={state.route} origin={state.origin} destination={{ ...destination, name: targetPlace.name, address: targetPlace.address }} en={en}
        mode={mode} providerLabel={routeSource === 'kakao-mobility' ? mobilityLabel : undefined} />
    </Suspense>}
    {demo && mode === 'driving' && <section className="google-directions-preview" aria-label={en ? 'Driving route' : '자동차 도로 경로'}>
      <Suspense fallback={mapLoading}><RouteMap places={[SK_C_ROUTE_ORIGIN, SEOUL_FOREST_ROUTE_DESTINATION]} /></Suspense>
    </section>}
    {!demo && !destination && kakaoMapKey && <DirectionsDestinationSearch initialName={place.name.trim() || place.address?.trim() || ''} sdkKey={kakaoMapKey} en={en} onSelect={setSelectedPlace}/>}
    {(!canLocate || !canQueryRoute) && (destination || !kakaoMapKey) && (!demo || mode === 'walking') && <p className="google-directions-note">{!nativeLocationReady
      ? (en ? 'Update the installed app to use its current location for directions.' : '앱에서 현재 위치로 길을 찾으려면 새 버전이 필요해요.') : !destination
      ? (en ? 'This place needs verified coordinates for in-app directions.' : '앱 안에서 길을 찾으려면 목적지의 지도 위치가 확인되어야 해요.')
      : (en ? 'Continue in KakaoMap to see the route.' : '아래 카카오맵에서 경로를 확인할 수 있어요.')}</p>}
    {!demo && !state.origin && canQueryRoute && <p className="google-directions-note">{en
      ? 'You can also choose a starting point and travel mode in KakaoMap.' : '출발지와 이동수단은 카카오맵에서도 정할 수 있어요.'}</p>}
    <div className="google-directions-fallback">
      {fallbackUrl && <a href={fallbackUrl} target="_blank" rel="noopener noreferrer" onClick={handleLaunch}>
        {fallbackLabel}<ArrowUpRight size={16} aria-hidden="true" />
      </a>}
      {!demo && <a href={naverDirectionsUrl(targetPlace)} target="_blank" rel="noopener noreferrer" onClick={handleLaunch}>
        {en ? 'Open NAVER Map' : '네이버 지도에서 찾기'}<ArrowUpRight size={16} aria-hidden="true" />
      </a>}
    </div>
  </div>;
}

export default function GoogleDirectionsButton({ place, className, iconOnly, label, en, beforeLaunch }: Props) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [inlineOpen, setInlineOpen] = useState(false);
  const openDetail = useBottomSheetDetail();
  if (!kakaoDirectionsUrl(place, 'transit')) return null;

  const title = en ? 'Directions' : '길찾기';
  const action = label || (en ? 'Directions' : '길찾기');
  const destination = place.name.trim() || place.address?.trim();
  const options = <DirectionsOptions key={googleDirectionsUrl(place)} place={place} en={en} beforeLaunch={beforeLaunch} />;
  return <>
    <button type="button" className={['google-directions-trigger', className].filter(Boolean).join(' ')}
      aria-label={destination ? `${destination} · ${action}` : action} aria-haspopup="dialog" aria-expanded={sheetOpen || inlineOpen}
      title={iconOnly ? action : undefined} onClick={event => {
        if (!openDetail) { setSheetOpen(true); return; }
        if (event.currentTarget.closest('[data-spotlog-sheet-detail]')) { setInlineOpen(value => !value); return; }
        openDetail({ title, description: destination, children: options });
      }}><Navigation size={17} aria-hidden="true" />{!iconOnly && action}</button>
    {inlineOpen && <section className="google-directions-inline" aria-label={title}>{options}</section>}
    {sheetOpen && <BottomSheet title={title} description={destination} onClose={() => setSheetOpen(false)}>{options}</BottomSheet>}
  </>;
}
