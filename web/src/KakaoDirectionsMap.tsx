import { useEffect, useRef, useState } from 'react';
import type { RouteCoordinates, KakaoRoute } from './placeDirections';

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
      script.src = `https://dapi.kakao.com/v2/maps/sdk.js?${new URLSearchParams({ appkey: key, autoload: 'false' })}`;
      script.async = true;
      script.onload = initialize;
      script.onerror = () => finish();
      document.head.append(script);
    }
  }).catch(error => { sdk = undefined; throw error; });
  return sdk;
}

export default function KakaoDirectionsMap({ sdkKey, route, origin, destination, en }: {
  sdkKey: string;
  route: KakaoRoute;
  origin: RouteCoordinates;
  destination: RouteCoordinates & { name: string };
  en?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    setStatus(sdkKey ? 'loading' : 'error');
    if (!sdkKey) return;
    let cancelled = false;
    let clearMap: (() => void) | undefined;
    loadKakaoMaps(sdkKey).then(maps => {
      if (cancelled || !container.current) return;
      const element = container.current;
      const start = new maps.LatLng(origin.lat, origin.lng);
      const end = new maps.LatLng(destination.lat, destination.lng);
      const path = route.geometry.map(([lng, lat]) => new maps.LatLng(lat, lng));
      const map = new maps.Map(element, { center: start, level: 5, scrollwheel: false });
      const segments = route.steps?.filter(step => step.geometry.length >= 2);
      const lines = segments?.length ? segments.map(step => new maps.Polyline({ map,
        path: step.geometry.map(([lng, lat]) => new maps.LatLng(lat, lng)), strokeWeight: step.mode === 'WALKING' ? 4 : 6,
        strokeColor: step.mode === 'WALKING' ? '#61736c' : step.mode === 'SUBWAY' ? '#7654aa' : '#2573ef',
        strokeOpacity: .9, strokeStyle: step.mode === 'WALKING' ? 'shortdash' : 'solid' }))
        : [new maps.Polyline({ map, path, strokeWeight: 6, strokeColor: '#2573ef', strokeOpacity: .9 })];
      const from = new maps.Marker({ map, position: start, title: en ? 'Current location' : '현재 위치' });
      const to = new maps.Marker({ map, position: end, title: destination.name });
      clearMap = () => {
        from.setMap(null);
        to.setMap(null);
        lines.forEach(line => line.setMap(null));
        element.replaceChildren();
      };
      const bounds = new maps.LatLngBounds();
      path.forEach(point => bounds.extend(point));
      bounds.extend(start);
      bounds.extend(end);
      map.setBounds(bounds, 34, 34, 34, 34);
      setStatus('ready');
    }).catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; clearMap?.(); };
  }, [sdkKey, route, origin.lat, origin.lng, destination.lat, destination.lng, destination.name, en]);

  const distance = route.distanceMeters < 1000
    ? `${route.distanceMeters.toLocaleString(en ? 'en' : 'ko')} m`
    : `${(route.distanceMeters / 1000).toLocaleString(en ? 'en' : 'ko', { maximumFractionDigits: 1 })} km`;
  const minutes = Math.max(1, Math.ceil(route.durationSeconds / 60));

  return <section className="google-directions-preview" aria-label={en ? 'Kakao route' : '카카오 경로'}>
    <p className="google-directions-result"><strong>{en ? 'KakaoMap' : '카카오맵'}</strong>
      <span>{distance} · {en ? `${minutes} min` : `약 ${minutes}분`}</span></p>
    {status !== 'ready' && <p className="google-directions-note" role="status">{status === 'error'
      ? (en ? 'The map could not be loaded. You can open KakaoMap below.' : '지도를 불러오지 못했어요. 아래에서 카카오맵을 열 수 있어요.')
      : (en ? 'Loading map…' : '지도를 불러오는 중이에요.')}</p>}
    <div ref={container} className="kakao-directions-map" hidden={status === 'error'} data-kakao-map-state={status} />
    {route.mode === 'transit' && route.steps && <div className="kakao-directions-transit">
      {(route.transfers !== undefined || route.fareKrw !== undefined) && <p className="kakao-directions-transit-meta">{[
        route.transfers !== undefined ? en ? `${route.transfers} transfers` : `환승 ${route.transfers}회` : '',
        route.fareKrw !== undefined ? en ? `Fare ₩${route.fareKrw.toLocaleString('en')}` : `요금 ${route.fareKrw.toLocaleString('ko')}원` : '',
      ].filter(Boolean).join(' · ')}</p>}
      <ol aria-label={en ? 'Transit steps' : '대중교통 이동 안내'}>{route.steps.map((step, index) => <li key={index}>
        <div><strong>{step.vehicles?.join(' · ') || (step.mode === 'BUS' ? en ? 'Bus' : '버스' : step.mode === 'SUBWAY' ? en ? 'Subway' : '지하철' : en ? 'Walk' : '도보')}</strong><span>{en ? `${Math.ceil(step.durationSeconds / 60)} min` : `약 ${Math.ceil(step.durationSeconds / 60)}분`}</span></div>
        {step.from && step.to && <p>{step.from} → {step.to}</p>}<p>{step.guidance}</p>
      </li>)}</ol>
      <p className="google-directions-note">{en ? 'Check current operation and fares in KakaoMap.' : '운행 시간과 요금은 카카오맵에서 다시 확인해 주세요.'}</p>
    </div>}
  </section>;
}
