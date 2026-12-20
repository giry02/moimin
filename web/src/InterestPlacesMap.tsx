import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronRight, MapPin, RefreshCw } from 'lucide-react';
import type { Map as MapInstance, Marker as MapMarker } from 'maplibre-gl';
import type { Place } from './data';
import { hasLocation } from './tripPlan';
import { placeDisplayLabel, placeDisplayKind } from './placeDisplayKind';
import { canCreateWebGl2Context } from './webGlSupport';
import { watchRasterMapStartup } from './rasterMapStartup';
import 'maplibre-gl/dist/maplibre-gl.css';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import './interest-places-map.css';

export interface InterestPlacesMapProps { places: Place[]; onSelectPlace: (place: Place) => void; heading?: string; ariaLabel?: string; mapLabel?: string; interactiveMarkers?: boolean }
const pinGraphic = '<svg viewBox="0 0 28 32" aria-hidden="true" focusable="false"><path d="M14 2a11 11 0 0 1 11 11c0 7-11 17-11 17S3 20 3 13A11 11 0 0 1 14 2Z" fill="currentColor" stroke="white" stroke-width="2" stroke-linejoin="round"/><circle cx="14" cy="13" r="3.5" fill="white"/></svg>';

/** Saved positions only: no ordering, route requests, GPS, or map tile caching. */
export default function InterestPlacesMap({ places, onSelectPlace, heading = '저장한 장소 위치', ariaLabel = '관심 장소 지도', mapLabel = '저장한 장소 위치 지도', interactiveMarkers = true }: InterestPlacesMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const current = useRef({ places, onSelectPlace }); current.current = { places, onSelectPlace };
  const noteId = useId();
  const mapKey = JSON.stringify(places.map(place => [place.id, placeDisplayLabel(place), place.name, place.lat, place.lng, place.locationVerified]));
  const unique = useMemo(() => [...new Map(places.map(place => [place.id, place])).values()], [mapKey]);
  const mappable = useMemo(() => unique.filter(hasLocation), [unique]);
  const unknown = unique.filter(place => !hasLocation(place));
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const connected = () => { setOnline(true); setError(false); setAttempt(value => value + 1); };
    const disconnected = () => setOnline(false);
    window.addEventListener('online', connected); window.addEventListener('offline', disconnected);
    return () => { window.removeEventListener('online', connected); window.removeEventListener('offline', disconnected); };
  }, []);
  useEffect(() => {
    if (!online || error || !mappable.length || !container.current) return;
    if (!canCreateWebGl2Context()) {
      setError(true);
      return;
    }
    let disposed = false, instance: MapInstance | null = null;
    const markers: MapMarker[] = [];
    let observer: ResizeObserver | null = null, frame: number | null = null;
    let stopWatchingMap: (() => void) | undefined;
    setLoaded(false);
    const fail = () => { if (!disposed) setError(true); };
    const moduleDeadline = window.setTimeout(fail, 12_000);
    const resize = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = null; if (!disposed) instance?.resize(); });
    };
    void import('maplibre-gl').then(({ AttributionControl, LngLatBounds, Map: MapLibreMap, Marker, setWorkerUrl }) => {
      window.clearTimeout(moduleDeadline);
      if (disposed || !container.current) return;
      setWorkerUrl(mapWorkerUrl);
      const map = new MapLibreMap({
        container: container.current,
        style: {
          version: 8,
          sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, attribution: '© OpenStreetMap contributors' } },
          layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
        },
        center: [mappable[0].lng, mappable[0].lat], zoom: 12, attributionControl: false,
      });
      // A map returned without a painter cannot render or be removed safely.
      if (!map.painter) {
        fail();
        return;
      }
      instance = map;
      stopWatchingMap = watchRasterMapStartup(map, 'osm', fail, () => { if (!disposed) setLoaded(true); });
      map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
      const bounds = new LngLatBounds();
      const samePosition = new Map<string, number>();
      for (const place of mappable) {
        bounds.extend([place.lng, place.lat]);
        const pin = document.createElement(interactiveMarkers ? 'button' : 'span');
        pin.className = 'interest-map-pin';
        pin.dataset.kind = placeDisplayKind(place);
        pin.innerHTML = pinGraphic;
        pin.title = place.name;
        if (pin instanceof HTMLButtonElement) {
          pin.type = 'button';
          pin.setAttribute('aria-label', `${place.name} · ${placeDisplayLabel(place)} 상세보기`);
          pin.addEventListener('click', () => {
            const latest = current.current.places.find(item => item.id === place.id);
            if (latest) current.current.onSelectPlace(latest);
          });
        } else {
          pin.setAttribute('role', 'img');
          pin.setAttribute('aria-label', `${place.name} · ${placeDisplayLabel(place)} 위치`);
        }
        const position = `${place.lat}:${place.lng}`, offsetIndex = samePosition.get(position) ?? 0;
        samePosition.set(position, offsetIndex + 1);
        // Small visual offsets avoid hiding identical-coordinate pins; the source position stays unchanged.
        const offset: [number, number] = offsetIndex ? [offsetIndex % 2 ? 22 : -22, -Math.ceil(offsetIndex / 2) * 20] : [0, 0];
        markers.push(new Marker({ element: pin, anchor: 'bottom', offset }).setLngLat([place.lng, place.lat]).addTo(map));
      }
      map.fitBounds(bounds, { padding: 44, maxZoom: 14, duration: 0 });
      map.resize();
      if (typeof ResizeObserver !== 'undefined' && container.current) { observer = new ResizeObserver(resize); observer.observe(container.current); }
      window.addEventListener('resize', resize);
    }).catch(fail);
    return () => {
      disposed = true; window.clearTimeout(moduleDeadline); stopWatchingMap?.();
      observer?.disconnect(); window.removeEventListener('resize', resize);
      if (frame !== null) cancelAnimationFrame(frame);
      markers.forEach(marker => marker.remove()); instance?.remove();
    };
  }, [mappable, online, error, attempt, interactiveMarkers]);
  const unavailable = !online || error || !mappable.length;
  const placeRow = (place: Place) => interactiveMarkers
    ? <button type="button" key={place.id} onClick={() => onSelectPlace(place)}><MapPin size={16} aria-hidden="true" /><span><strong>{place.name}</strong><small>{placeDisplayLabel(place)} · {place.area}</small></span><ChevronRight size={16} className="interest-map-list-arrow" aria-hidden="true" /></button>
    : <div className="interest-map-static-place" key={place.id}><MapPin size={16} aria-hidden="true"/><span><strong>{place.name}</strong><small>{placeDisplayLabel(place)} · {place.area}</small></span></div>;
  return <section className="interest-places-map" aria-label={ariaLabel}>
    <div className="interest-map-heading"><strong>{heading}</strong><span>{mappable.length}곳 표시</span></div>
    <p className="interest-map-note" id={noteId}>{interactiveMarkers ? '핀을 누르면 장소 상세가 열려요.' : '등록된 장소의 위치예요.'}</p>
    {unavailable ? <div className="interest-map-fallback"><MapPin size={28} aria-hidden="true" /><strong>{!mappable.length ? '위치가 확인된 장소가 없어요' : !online ? '인터넷 연결 후 지도를 볼 수 있어요' : '지도를 불러오지 못했어요'}</strong><p>{interactiveMarkers ? '아래 목록에서 사진과 상세정보를 확인할 수 있어요.' : '장소 주소와 길찾기는 상세 화면에서 확인해 주세요.'}</p>{online && error && <button type="button" onClick={() => { setError(false); setAttempt(value => value + 1); }}><RefreshCw size={16} />지도 다시 연결</button>}</div> : <div className="interest-map-surface" aria-describedby={noteId}><div ref={container} className="interest-map-canvas" aria-label={mapLabel} />{!loaded && <p className="interest-map-loading" role="status">지도 불러오는 중</p>}</div>}
    {!!mappable.length && <details className="interest-map-list" open={unavailable}><summary>지도에 표시한 장소 · {mappable.length}곳</summary><div>{mappable.map(placeRow)}</div></details>}
    {!!unknown.length && <details className="interest-map-list interest-map-unknown"><summary>위치 확인이 필요한 장소 · {unknown.length}곳</summary><p>주소·좌표가 확인되지 않아 지도에서 제외했어요.</p><div>{unknown.map(placeRow)}</div></details>}
    {!unique.length && <p className="interest-map-empty">조건에 맞는 저장 장소가 없어요. 목록이나 필터를 바꿔보세요.</p>}
  </section>;
}
