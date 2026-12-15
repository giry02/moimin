import { useEffect, useRef, useState } from 'react';
import type { RouteCoordinates, KakaoRoute, KakaoRouteMode } from './placeDirections';

type LatLng = object;
type Bounds = { extend: (point: LatLng) => void };
export type KakaoMap = { setBounds: (bounds: Bounds, top: number, right: number, bottom: number, left: number) => void; relayout?: () => void };
export type KakaoMaps = {
  load: (callback: () => void) => void;
  LatLng: new (lat: number, lng: number) => LatLng;
  LatLngBounds: new () => Bounds;
  Map: new (element: HTMLElement, options: { center: LatLng; level: number; scrollwheel: boolean }) => KakaoMap;
  Polyline: new (options: { map: KakaoMap; path: LatLng[]; strokeWeight: number; strokeColor: string; strokeOpacity: number; strokeStyle?: string; zIndex?: number }) => { setMap: (map: null) => void };
  Marker: new (options: { map: KakaoMap; position: LatLng; title: string }) => { setMap: (map: null) => void };
  CustomOverlay?: new (options: { map: KakaoMap; position: LatLng; content: HTMLElement; clickable?: boolean; xAnchor?: number; yAnchor?: number; zIndex?: number }) => {
    setMap: (map: null) => void;
    setPosition: (point: LatLng) => void;
  };
  services?: {
    Places: new (map?: KakaoMap) => { keywordSearch: (query: string, callback: (results: unknown[], status: string, pagination?: unknown) => void,
      options?: { size?: number; page?: number; x?: number; y?: number; radius?: number }) => void };
    Status: { OK: string; ZERO_RESULT: string; ERROR: string };
  };
  event?: { addListener: (target: object, type: string, handler: () => void) => void; removeListener: (target: object, type: string, handler: () => void) => void };
};
const getMaps = () => (window as Window & { kakao?: { maps?: KakaoMaps } }).kakao?.maps;
let sdk: Promise<KakaoMaps> | undefined;

export function loadKakaoMaps(key: string): Promise<KakaoMaps> {
  if (sdk) return sdk;
  sdk = new Promise<KakaoMaps>((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;
    const finish = (maps?: KakaoMaps) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (maps) resolve(maps);
      else {
        script.remove();
        reject(new Error('Kakao Maps unavailable'));
      }
    };
    const initialize = () => {
      const maps = getMaps();
      if (typeof maps?.load !== 'function') { finish(); return; }
      try { maps.load(() => finish(typeof maps.Map === 'function' ? maps : undefined)); }
      catch { finish(); }
    };
    const timeout = window.setTimeout(() => finish(), 10000);
    if (getMaps()?.load) initialize();
    else {
      script.src = `https://dapi.kakao.com/v2/maps/sdk.js?${new URLSearchParams({ appkey: key, autoload: 'false', libraries: 'services' })}`;
      script.async = true;
      script.onload = initialize;
      script.onerror = () => finish();
      document.head.append(script);
    }
  }).catch(error => { sdk = undefined; throw error; });
  return sdk;
}

export default function KakaoDirectionsMap({ sdkKey, route, origin, destination, en, mode, providerLabel }: {
  sdkKey: string;
  route?: KakaoRoute;
  origin?: RouteCoordinates;
  destination: RouteCoordinates & { name: string; address?: string };
  en?: boolean;
  mode?: KakaoRouteMode;
  providerLabel?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const directions = origin ? route : undefined;
  const startLat = directions ? origin?.lat : undefined;
  const startLng = directions ? origin?.lng : undefined;
  const routeMode = directions ? mode : undefined;
  useEffect(() => {
    setStatus(sdkKey ? 'loading' : 'error');
    const element = container.current;
    if (!sdkKey || !element) return;
    let cancelled = false;
    let clearMap = () => element.replaceChildren();
    const deadline = window.setTimeout(fail, 12_000);
    function cancel() {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(deadline);
      clearMap();
    }
    function fail() {
      if (cancelled) return;
      cancel();
      setStatus('error');
    }
    void loadKakaoMaps(sdkKey).then(maps => {
      if (cancelled) return;
      const end = new maps.LatLng(destination.lat, destination.lng);
      const start = startLat !== undefined && startLng !== undefined ? new maps.LatLng(startLat, startLng) : undefined;
      const map = new maps.Map(element, { center: start ?? end, level: start ? 5 : 4, scrollwheel: false });
      const overlays: { setMap: (map: null) => void }[] = [];
      let resizeObserver: ResizeObserver | undefined;
      const markReady = () => {
        if (cancelled) return;
        maps.event?.removeListener(map, 'tilesloaded', markReady);
        window.clearTimeout(deadline);
        setStatus('ready');
      };
      clearMap = () => {
        maps.event?.removeListener(map, 'tilesloaded', markReady);
        resizeObserver?.disconnect();
        overlays.forEach(overlay => overlay.setMap(null));
        element.replaceChildren();
      };
      maps.event?.addListener(map, 'tilesloaded', markReady);
      if (start && directions) {
        const path = directions.geometry.map(([lng, lat]) => new maps.LatLng(lat, lng));
        const segments = routeMode === 'transit' ? directions.steps?.filter(step => step.geometry.length >= 2) : undefined;
        if (segments?.length) {
          for (const step of segments) overlays.push(new maps.Polyline({ map,
            path: step.geometry.map(([lng, lat]) => new maps.LatLng(lat, lng)), strokeWeight: step.mode === 'WALKING' ? 4 : 6,
            strokeColor: step.mode === 'WALKING' ? '#61736c' : step.mode === 'SUBWAY' ? '#7654aa' : '#2573ef',
            strokeOpacity: .9, strokeStyle: step.mode === 'WALKING' ? 'shortdash' : 'solid' }));
        } else {
          overlays.push(new maps.Polyline({ map, path, strokeWeight: 5, strokeColor: routeMode === 'walking' ? '#28775c' : '#2573ef', strokeOpacity: .9 }));
        }
        overlays.push(new maps.Marker({ map, position: start, title: en ? 'Current location' : '현재 위치' }));
        const bounds = new maps.LatLngBounds();
        path.forEach(point => bounds.extend(point));
        bounds.extend(start);
        bounds.extend(end);
        map.setBounds(bounds, 34, 34, 34, 34);
      }
      overlays.push(new maps.Marker({ map, position: end, title: destination.name }));
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => { if (!cancelled) map.relayout?.(); });
        resizeObserver.observe(element);
      }
      if (!maps.event) markReady();
    }).catch(fail);
    return cancel;
  }, [sdkKey, directions, startLat, startLng, destination.lat, destination.lng, destination.name, en, routeMode]);

  const mapStatus = status !== 'ready' && <p className="google-directions-note" role="status">{status === 'error'
    ? (en ? 'The map could not be loaded. You can open KakaoMap below.' : '지도를 불러오지 못했어요. 아래에서 카카오맵을 열 수 있어요.')
    : (en ? 'Loading map…' : '지도를 불러오는 중이에요.')}</p>;
  const map = <div key="kakao-map" ref={container} className="kakao-directions-map" hidden={status === 'error'} data-kakao-map-state={status} />;
  if (!directions) return <section className="google-directions-preview google-directions-destination" aria-label={en ? 'Destination map' : '목적지 지도'}>
    <p className="google-directions-result"><strong>{destination.name}</strong><span>{en ? 'KakaoMap' : '카카오맵'}</span></p>
    {destination.address && <p className="google-directions-note google-directions-destination-address">{destination.address}</p>}
    {mapStatus}{map}
  </section>;

  const distance = directions.distanceMeters < 1000
    ? `${directions.distanceMeters.toLocaleString(en ? 'en' : 'ko')} m`
    : `${(directions.distanceMeters / 1000).toLocaleString(en ? 'en' : 'ko', { maximumFractionDigits: 1 })} km`;
  const minutes = Math.max(1, Math.ceil(directions.durationSeconds / 60));

  const travelLabel = mode === 'transit' ? (en ? 'Transit' : '대중교통') : mode === 'walking' ? (en ? 'Walking' : '도보') : (en ? 'Driving' : '자동차');
  const range = directions.fareRangeKrw;
  const fare = directions.fareKrw ?? (range && range.min === range.max ? range.min : undefined);
  const fareText = fare !== undefined ? (en ? `Fare ₩${fare.toLocaleString('en')}` : `요금 ${fare.toLocaleString('ko')}원`)
    : range ? (en ? `Fare ₩${range.min.toLocaleString('en')}–₩${range.max.toLocaleString('en')}` : `요금 ${range.min.toLocaleString('ko')}~${range.max.toLocaleString('ko')}원`) : '';
  const steps = directions.steps && <ol aria-label={en ? `${travelLabel} steps` : `${travelLabel} 이동 안내`}>
    {directions.steps.map((step, index) => <li key={index}>
      <div><strong>{step.vehicles?.join(' · ') || (step.mode === 'BUS' ? en ? 'Bus' : '버스' : step.mode === 'SUBWAY' ? en ? 'Subway' : '지하철' : en ? 'Walk' : '도보')}</strong>
        {step.durationSeconds > 0 && <span>{en ? `${Math.ceil(step.durationSeconds / 60)} min` : `약 ${Math.ceil(step.durationSeconds / 60)}분`}</span>}</div>
      {step.from && step.to && <p>{step.from} → {step.to}</p>}<p>{step.guidance}</p>
    </li>)}
  </ol>;

  return <section className="google-directions-preview" aria-label={en ? `${travelLabel} route` : `${travelLabel} 경로`}>
    <p className="google-directions-result"><strong>{providerLabel || (en ? 'KakaoMap' : '카카오맵')}</strong>
      <span>{distance} · {en ? `${minutes} min` : `약 ${minutes}분`}</span></p>
    {mapStatus}{map}
    {mode === 'transit' && steps && <div className="kakao-directions-transit">
      {(directions.transfers !== undefined || fareText) && <p className="kakao-directions-transit-meta">{[
        directions.transfers !== undefined ? en ? `${directions.transfers} transfers` : `환승 ${directions.transfers}회` : '',
        fareText,
      ].filter(Boolean).join(' · ')}</p>}
      {steps}
      <p className="google-directions-note">{en ? 'Check current operation and fares in KakaoMap.' : '운행 시간과 요금은 카카오맵에서 다시 확인해 주세요.'}</p>
    </div>}
    {mode === 'walking' && steps && <details className="kakao-directions-transit kakao-directions-walking">
      <summary>{en ? `Walking directions · ${directions.steps?.length} steps` : `도보 안내 ${directions.steps?.length}단계`}</summary>
      {steps}
    </details>}
  </section>;
}
