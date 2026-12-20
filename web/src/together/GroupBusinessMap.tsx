import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, MapPin } from 'lucide-react';
import { loadKakaoMaps } from '../KakaoDirectionsMap';
import type { InterestPlacesMapProps } from '../InterestPlacesMap';
import { LazyInterestPlacesMap as FallbackMap } from '../LazyMaps';
import { hasLocation } from '../tripPlan';
import { placeDisplayLabel } from '../placeDisplayKind';
import '../interest-places-map.css';

const configuredKey = import.meta.env.VITE_KAKAO_MAP_JAVASCRIPT_KEY?.trim() || '';
const sdkKey = /^[a-f\d]{32}$/i.test(configuredKey) ? configuredKey : '';

/** Catalogue positions only. No keyword API, route/GPS requests or implicit place selection. */
export default function GroupBusinessMap(props: InterestPlacesMapProps) {
  const identity = JSON.stringify(props.places.map(place => [place.id, place.name, placeDisplayLabel(place), place.lat, place.lng, place.locationVerified]));
  return <BusinessMapBody key={identity} {...props}/>;
}
function BusinessMapBody({ places, onSelectPlace, heading = '업체 위치', ariaLabel = '업체 위치 지도', mapLabel = '업체 위치 지도', interactiveMarkers = true }: InterestPlacesMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const current = useRef({ places, onSelectPlace }); current.current = { places, onSelectPlace };
  const mapKey = JSON.stringify(places.map(place => [place.id, place.name, placeDisplayLabel(place), place.lat, place.lng, place.locationVerified]));
  const unique = useMemo(() => [...new Map(places.map(place => [place.id, place])).values()], [mapKey]);
  const located = useMemo(() => unique.filter(hasLocation), [unique]);
  const unknown = unique.filter(place => !hasLocation(place));
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>(() => sdkKey && located.length ? 'loading' : 'fallback');

  useEffect(() => {
    if (!sdkKey || !located.length) { setStatus('fallback'); return; }
    let disposed = false;
    let cleanupMap: (() => void) | undefined;
    setStatus('loading');
    void loadKakaoMaps(sdkKey).then(maps => {
      if (disposed || !container.current) return;
      if (!maps.event?.addListener) throw new Error('Map events unavailable');
      const element = container.current;
      const markers: { marker: InstanceType<typeof maps.Marker>; select: () => void }[] = [];
      let observer: ResizeObserver | undefined;
      let frame: number | undefined;
      const points = located.map(place => new maps.LatLng(place.lat, place.lng));
      const multiplePositions = new Set(located.map(place => `${place.lat}:${place.lng}`)).size > 1;
      const map = new maps.Map(element, { center: points[0], level: multiplePositions ? 7 : 3, scrollwheel: false });
      const bounds = new maps.LatLngBounds();
      points.forEach(point => bounds.extend(point));
      const fit = () => { map.relayout?.(); if (multiplePositions) map.setBounds(bounds, 36, 36, 36, 36); };
      const resize = () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => { frame = undefined; if (!disposed) fit(); });
      };
      cleanupMap = () => {
        observer?.disconnect(); window.removeEventListener('resize', resize);
        if (frame !== undefined) cancelAnimationFrame(frame);
        for (const { marker, select } of markers) {
          maps.event?.removeListener(marker, 'click', select); marker.setMap(null);
        }
        element.replaceChildren();
      };
      located.forEach((place, index) => {
        const marker = new maps.Marker({ map, position: points[index], title: place.name });
        const select = () => {
          if (disposed || !interactiveMarkers) return;
          const latest = current.current.places.find(candidate => candidate.id === place.id);
          if (latest && hasLocation(latest)) current.current.onSelectPlace(latest);
        };
        markers.push({ marker, select });
        if (interactiveMarkers) maps.event!.addListener(marker, 'click', select);
      });
      fit();
      if (typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(resize); observer.observe(element); }
      window.addEventListener('resize', resize);
      setStatus('ready');
    }).catch(() => { if (!disposed) { cleanupMap?.(); cleanupMap = undefined; setStatus('fallback'); } });
    return () => { disposed = true; cleanupMap?.(); };
  }, [mapKey, interactiveMarkers]);

  if (status === 'fallback') return <div className="group-business-map-fallback">
    <p className="room-business-muted">지도 제공 · OpenStreetMap</p>
    <Suspense fallback={<p role="status">업체 지도를 불러오는 중…</p>}><FallbackMap places={places} onSelectPlace={onSelectPlace} heading={heading} ariaLabel={ariaLabel} mapLabel={mapLabel} interactiveMarkers={interactiveMarkers}/></Suspense>
  </div>;
  const placeRow = (place: typeof places[number]) => interactiveMarkers
    ? <button type="button" key={place.id} onClick={() => onSelectPlace(place)}><MapPin size={16} aria-hidden="true"/><span><strong>{place.name}</strong><small>{placeDisplayLabel(place)} · {place.area}</small></span><ChevronRight size={16} className="interest-map-list-arrow" aria-hidden="true"/></button>
    : <div className="interest-map-static-place" key={place.id}><MapPin size={16} aria-hidden="true"/><span><strong>{place.name}</strong><small>{placeDisplayLabel(place)} · {place.area}</small></span></div>;
  return <section className="interest-places-map group-business-map" aria-label={ariaLabel}>
    <div className="interest-map-heading"><strong>{heading}</strong><span>{status === 'ready' ? `카카오맵 · ${located.length}곳` : '지도 연결 중'}</span></div>
    <p className="interest-map-note">{interactiveMarkers ? '핀이나 아래 장소 목록을 누르면 상세가 열려요.' : '등록된 장소의 위치예요.'}</p>
    <div className="interest-map-surface"><div className="interest-map-canvas" ref={container} role="img" aria-label={mapLabel}/>{status === 'loading' && <p className="interest-map-loading" role="status">지도 불러오는 중</p>}</div>
    <details className="interest-map-list"><summary>지도에 표시한 장소 · {located.length}곳</summary><div>{located.map(placeRow)}</div></details>
    {!!unknown.length && <details className="interest-map-list interest-map-unknown"><summary>위치 확인이 필요한 장소 · {unknown.length}곳</summary><p>주소·좌표가 확인되지 않아 지도에서 제외했어요.</p><div>{unknown.map(placeRow)}</div></details>}
  </section>;
}
