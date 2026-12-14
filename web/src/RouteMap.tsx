import { useUiCopy } from './frontendCopy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapIcon, MapPin, Footprints, Car, Check, Pencil, Pause, Play } from 'lucide-react';
import type { Place } from './data';
import { hasLocation } from './tripPlan';
import { distanceKm, makeEstimatedRoute, fetchRoadRoute,fetchServiceRoute, scheduleCheckForLeg, type RouteResult } from './routeData';
import { useLocale } from './locale';
import { NaverRouteCanvas } from './NaverRouteCanvas';
import { OfflineRouteMap } from './OfflineRouteMap';
import type { PolicyBundle } from './accountPolicies';
import { adjacentRouteLeg, routeWarnings, type RouteWarning } from './routeWarnings';
import { createRouteMotion, playRouteMotion, type RouteCoordinate, type RouteMotion } from './routeMotion';
import { canCreateWebGl2Context } from './webGlSupport';
import 'maplibre-gl/dist/maplibre-gl.css';
import './route-motion.css';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
export default function RouteMap({ places, selectedVisitId, onSelectVisit, onResolveWarning, offline = false, locationPolicy }: { places: Place[]; selectedVisitId?: string; onSelectVisit?: (id: string) => void; onResolveWarning?: (warning: RouteWarning) => void; offline?: boolean; locationPolicy?: PolicyBundle }) {
  const copy=useUiCopy();
  const {locale}=useLocale(),en=locale==='en';
  const naverClientId=import.meta.env.VITE_NAVER_MAP_CLIENT_ID?.trim()??'';
  const routeEndpoint=import.meta.env.VITE_ROUTE_ENDPOINT?.trim()??'';
  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const routeKey = JSON.stringify(places.map(place=>[place.visitId,place.id,place.lat,place.lng,place.time,place.duration,place.locationVerified,place.name,place.move]));
  const mappablePlaces = useMemo(() => places.filter(hasLocation), [routeKey]);
  const hasMap = mappablePlaces.length > 0;
  const markerNumbers=useMemo(()=>places.flatMap((p,index)=>hasLocation(p)?[index+1]:[]),[routeKey]);
  const selection = useRef({ selectedVisitId, onSelectVisit });
  selection.current = { selectedVisitId, onSelectVisit };
  const markerNodes = useRef(new Map<string, HTMLElement>());
  const [mapError, setMapError] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const offlineMode = offline || !online;
  const estimatedRoute = useMemo(() => makeEstimatedRoute(mappablePlaces), [mappablePlaces]);
  const [resolvedRoute, setResolvedRoute] = useState<{ base: RouteResult; result: RouteResult } | null>(null);
  const routeResult = resolvedRoute?.base === estimatedRoute ? resolvedRoute.result : estimatedRoute;
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeAttempt,setRouteAttempt]=useState(0);
  const [playing, setPlaying] = useState(() => typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [visible, setVisible] = useState(false);
  const running = playing && visible;
  const motion = useMemo(() => routeLoading ? null : createRouteMotion(routeResult.coordinates, mappablePlaces.map((place): RouteCoordinate => [place.lng, place.lat]), routeResult.legs.map(leg => leg.distanceKm)), [mappablePlaces, routeLoading, routeResult]);
  const currentRoute = useRef({ routeResult, motion, running });
  currentRoute.current = { routeResult, motion, running };
  const mapScene = useRef<{ draw: (result: RouteResult, motion: RouteMotion | null) => void; play: (value: boolean) => void } | null>(null);

  useEffect(() => {
    const connected = () => { setOnline(true); setMapError(false); };
    const disconnected = () => { setOnline(false); };
    window.addEventListener('online', connected); window.addEventListener('offline', disconnected);
    return () => { window.removeEventListener('online', connected); window.removeEventListener('offline', disconnected); };
  }, []);

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { if (preference.matches) setPlaying(false); };
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const element = cardRef.current?.querySelector('.route-map');
    if (!element || offlineMode || mapError) return;
    if (typeof IntersectionObserver !== 'function') { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [offlineMode, mapError, hasMap]);

  useEffect(() => {
    setResolvedRoute(null);
    if (offlineMode || mapError || mappablePlaces.length < 2 || naverClientId&&!routeEndpoint) {
      setRouteLoading(false);
      return;
    }
    const controller = new AbortController();
    setRouteLoading(true);
    const timeout=window.setTimeout(()=>{controller.abort();setRouteLoading(false);},8000);
    void (routeEndpoint?fetchServiceRoute(routeEndpoint,mappablePlaces,controller.signal):fetchRoadRoute(mappablePlaces, controller.signal))
      .then((result) => { if (!controller.signal.aborted) setResolvedRoute({ base: estimatedRoute, result }); })
      .catch(() => { /* The dashed visit-order line remains visible when routing fails. */ })
      .finally(() => {
        window.clearTimeout(timeout);
        if (!controller.signal.aborted) setRouteLoading(false);
      });
    return () => { window.clearTimeout(timeout);controller.abort(); };
  }, [estimatedRoute, mappablePlaces,routeAttempt,offlineMode,mapError,naverClientId,routeEndpoint]);

  useEffect(() => {
    if (offlineMode || mapError || !containerRef.current || !mappablePlaces.length || naverClientId) return;
    if (!canCreateWebGl2Context()) {
      setMapError(true);
      return;
    }
    const container = containerRef.current;
    markerNodes.current.clear();
    let disposed = false;
    let map: { remove: () => void } | null = null;
    let stopPlayback = () => {};
    let routeOverlay: SVGSVGElement | null = null;
    let detachOverlayListeners: (() => void) | null = null;
    void import('maplibre-gl').then(({ AttributionControl, LngLatBounds, Map: MapLibreMap, Marker, setWorkerUrl }) => {
      if (disposed) return;
      setWorkerUrl(mapWorkerUrl);
      const instance = new MapLibreMap({
        container,
        style: {
          version: 8,
          sources: {
            osm: {
              type: 'raster',
              tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
              tileSize: 256,
              attribution: '© OpenStreetMap contributors',
            },
          },
          layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
        },
        center: [mappablePlaces[0].lng, mappablePlaces[0].lat],
        zoom: 11,
        attributionControl: false,
      });
      // MapLibre may return a partial map if WebGL initialization fails.
      // Its remove() method requires a painter and cannot clean up that instance.
      if (!instance.painter) {
        setMapError(true);
        return;
      }
      map = instance;
      instance.on('error', () => { if (!disposed) setMapError(true); });
      instance.addControl(new AttributionControl({ compact: true }), 'bottom-right');
      const stopNodes: HTMLElement[] = [];
      mappablePlaces.forEach((place, index) => {
        const marker = document.createElement(place.visitId && selection.current.onSelectVisit ? 'button' : 'div');
        if (marker instanceof HTMLButtonElement) marker.type = 'button';
        marker.className = 'route-marker';
        const number = markerNumbers[index];
        marker.textContent = String(number);
        marker.title = `${number}. ${place.name}`;
        marker.setAttribute('aria-label', `${number}. ${place.name}`);
        stopNodes.push(marker);
        if (place.visitId) {
          markerNodes.current.set(place.visitId, marker);
          marker.dataset.selected = String(selection.current.selectedVisitId === place.visitId);
          marker.addEventListener('click', () => selection.current.onSelectVisit?.(place.visitId!));
        }
        const closeToPrevious = index > 0 && distanceKm(mappablePlaces[index - 1], place) < 0.8;
        const closeToNext = index < mappablePlaces.length - 1 && distanceKm(place, mappablePlaces[index + 1]) < 0.8;
        const offset: [number, number] = closeToPrevious ? [15, -8] : closeToNext ? [-15, 8] : [0, 0];
        new Marker({ element: marker, anchor: 'center', offset }).setLngLat([place.lng, place.lat]).addTo(instance);
      });
      const svgNamespace = 'http://www.w3.org/2000/svg';
      const overlay = document.createElementNS(svgNamespace, 'svg');
      routeOverlay = overlay;
      overlay.classList.add('route-map-overlay');
      overlay.setAttribute('aria-hidden', 'true');
      const casing = document.createElementNS(svgNamespace, 'path');
      casing.classList.add('route-overlay-casing');
      const line = document.createElementNS(svgNamespace, 'path');
      line.classList.add('route-overlay-line');
      overlay.append(casing, line);
      container.append(overlay);
      let coordinates: RouteCoordinate[] = [];
      const updateRouteOverlay = () => {
        const path = coordinates.length > 1 ? coordinates.map((coordinate, index) => {
          const point = instance.project(coordinate);
          return `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
        }).join(' ') : '';
        casing.setAttribute('d', path);
        line.setAttribute('d', path);
      };
      instance.on('move', updateRouteOverlay);
      instance.on('resize', updateRouteOverlay);
      detachOverlayListeners = () => {
        instance.off('move', updateRouteOverlay);
        instance.off('resize', updateRouteOverlay);
      };

      const traveler = document.createElement('div');
      traveler.className = 'route-traveler';
      traveler.setAttribute('aria-hidden', 'true');
      const arrow = document.createElement('span');
      arrow.textContent = '➜';
      traveler.append(arrow);
      const travelerMarker = new Marker({ element: traveler, anchor: 'center' });
      let play = (_value: boolean) => {};
      let activeStop: number | null = null;
      const highlightStop = (index: number | null) => {
        if (activeStop === index) return;
        if (activeStop !== null) stopNodes[activeStop]?.removeAttribute('data-route-current');
        if (index !== null) stopNodes[index]?.setAttribute('data-route-current', 'true');
        activeStop = index;
      };
      stopPlayback = () => { play(false); travelerMarker.remove(); highlightStop(null); };
      let fittedRoad = false;
      let fittedRoute = false;
      mapScene.current = {
        draw(result, nextMotion) {
          coordinates = result.coordinates;
          container.dataset.routeSource = result.source;
          const shouldFit = !fittedRoute || result.source === 'ROAD' && !fittedRoad;
          if (shouldFit) {
            const bounds = new LngLatBounds();
            coordinates.forEach(coordinate => bounds.extend(coordinate));
            mappablePlaces.forEach(place => bounds.extend([place.lng, place.lat]));
            instance.fitBounds(bounds, { padding: 34, maxZoom: 13, duration: 0 });
            fittedRoute = true;
            fittedRoad ||= result.source === 'ROAD';
          }
          updateRouteOverlay();
          stopPlayback();
          if (!nextMotion) return;
          travelerMarker.setLngLat(nextMotion.frameAt(0).coordinate).addTo(instance);
          play = playRouteMotion(nextMotion, ({ coordinate, bearing, stopIndex }) => {
            travelerMarker.setLngLat(coordinate);
            arrow.style.transform = `rotate(${bearing}rad)`;
            highlightStop(stopIndex);
          });
          play(currentRoute.current.running);
        },
        play(value) { play(value); },
      };
      mapScene.current.draw(currentRoute.current.routeResult, currentRoute.current.motion);
    }).catch(() => { if (!disposed) setMapError(true); });

    return () => {
      disposed = true;
      mapScene.current = null;
      stopPlayback();
      detachOverlayListeners?.();
      routeOverlay?.remove();
      map?.remove();
    };
  }, [mappablePlaces, markerNumbers, offlineMode, mapError, naverClientId]);

  useEffect(() => { mapScene.current?.draw(routeResult, motion); }, [routeResult, motion]);
  useEffect(() => { mapScene.current?.play(running); }, [running]);

  useEffect(() => { markerNodes.current.forEach((node,id) => { node.dataset.selected = String(id === selectedVisitId); }); }, [selectedVisitId]);

  if (offlineMode || mapError) return <section className="map-card"><div className="map-label"><MapIcon size={15}/><span>DAY ROUTE</span><strong>{en ? 'Saved positions' : '저장 위치'}</strong></div><OfflineRouteMap places={places} selectedVisitId={selectedVisitId} onSelectVisit={onSelectVisit} reason={offlineMode ? 'offline' : 'unavailable'} locationPolicy={locationPolicy}/>{!offlineMode && <button className="outline wide" onClick={() => { setMapError(false); setRouteAttempt(attempt => attempt + 1); }}>{en ? 'Reconnect map' : '지도 다시 연결'}</button>}</section>;

  const routeStatus = routeLoading
    ? copy("도로 경로 계산 중")
    : routeResult.legs.length
      ? `${routeResult.distanceKm.toFixed(1)}km · ${en?'reference route':'경로 참고'}`
      : `${places.length}${en?' places':'개 장소'}`;
  const warnings = routeWarnings(places, routeResult);
  const scheduleChecks = routeResult.legs.filter(leg=>adjacentRouteLeg(places,leg.from,leg.to)).map(scheduleCheckForLeg).filter((check): check is NonNullable<typeof check> => check !== null);
  const conflictCount = scheduleChecks.filter((check) => check.margin < 0).length;

  return <section className="map-card" ref={cardRef}>
    <div className="map-label"><MapIcon size={15} /><span>DAY ROUTE</span><strong aria-live="polite">{routeStatus}</strong></div>
    {mappablePlaces.length ? naverClientId?<NaverRouteCanvas places={mappablePlaces} numbers={markerNumbers} coordinates={routeResult.coordinates} estimated={routeResult.source === 'ESTIMATE'} motion={motion} motionPlaying={running} selectedVisitId={selectedVisitId} onSelectVisit={onSelectVisit} clientId={naverClientId} onUnavailable={() => setMapError(true)}/>:<div className="route-map" ref={containerRef} aria-label={en?'Trip map':copy("여행 지도")} /> : <div className="route-map-unavailable"><MapPin size={24} /><strong>{en?'No verified locations yet':copy("위치가 확인된 장소가 없어요")}</strong><span>{en?'Check the addresses to find these places on a map.':copy("주소를 확인한 뒤 지도에서 찾아볼 수 있어요.")}</span></div>}
    {motion && <div className="route-motion-controls">
      <span>{routeResult.source === 'ROAD' ? (en ? 'Route preview' : '동선 미리보기') : (en ? 'Stop order · estimated' : '방문 순서 · 추정 동선')}</span>
      <button type="button" onClick={() => setPlaying(value => !value)}>
        {playing ? <Pause size={14} aria-hidden="true"/> : <Play size={14} aria-hidden="true"/>}
        {playing ? (en ? 'Pause route' : '동선 일시정지') : (en ? 'Play route' : '동선 재생')}
      </button>
    </div>}
    {mappablePlaces.length < places.length && <p className="route-data-note">{copy("위치가 미확인인")}{' '}{places.length-mappablePlaces.length}{copy("곳은 지도에서 제외했어요.")}</p>}
    {routeResult.legs.length > 0 && <div className="route-leg-list">{routeResult.legs.map((leg) => {
      const schedule = adjacentRouteLeg(places,leg.from,leg.to)?scheduleCheckForLeg(leg):null;
      const warning = warnings.find(value=>value.fromVisitId===leg.from.visitId&&value.visitId===leg.to.visitId);
      return <div className="route-leg" key={`${leg.from.visitId??leg.from.id}-${leg.to.visitId??leg.to.id}`}><span className="route-leg-icon">{leg.mode === 'WALK' ? <Footprints size={15} /> : <Car size={15} />}</span><div><small>{leg.from.time ?? '--:--'} → {leg.to.time ?? '--:--'} · {leg.mode === 'WALK' ? copy("도보 경로 미확인") : copy("차량 추정")}</small><strong>{leg.from.name} → {leg.to.name}</strong>{schedule && <span className={`route-leg-schedule ${schedule.margin < 0 ? 'conflict' : 'okay'}`}>{en?`${Math.abs(schedule.margin)} min ${schedule.margin<0?'short':'spare'} · arrival ${schedule.arrival}`:schedule.text}</span>}{warning&&onResolveWarning&&<button className="route-warning-action" onClick={()=>onResolveWarning(warning)} aria-label={`${leg.to.name} · ${en?'Review connection':'구간 확인·수정'}`}><Pencil size={14}/>{warning.code==='SCHEDULE_INCOMPLETE'?(en?'Set planned times':'시간 설정'):(en?'Review and edit':'확인·수정')}</button>}</div><em>{leg.mode==='WALK'?copy("시간 미확인"):en?`Est. ${leg.minutes} min`:`추정 ${leg.minutes}분`}<br />{leg.distanceKm.toFixed(1)}km</em></div>;
    })}</div>}
    {onResolveWarning&&warnings.filter(warning=>warning.code==='LOCATION_UNVERIFIED').map(warning=><button key={warning.id} className="route-warning-action" onClick={()=>onResolveWarning(warning)}><MapPin size={14}/>{places.find(place=>place.visitId===warning.visitId)?.name} · {en?'Check location':'위치 확인'}</button>)}
    {routeResult.legs.length > 0 && <div className={`route-schedule-summary ${conflictCount ? 'conflict' : 'okay'}`}><Check size={15} /><span>{scheduleChecks.length === 0 ? copy("도착 시각과 체류시간을 입력하면 일정 충돌을 확인합니다.") : conflictCount ? en?`${conflictCount} estimated connections need more time.`:`추정 계산상 ${conflictCount}개 구간의 시간이 부족합니다.` : en?`${scheduleChecks.length} connections have estimated spare time. Check actual travel conditions.`:`추정 계산상 ${scheduleChecks.length}개 구간에 여유가 있습니다. 실제 이동은 확인이 필요합니다.`}</span></div>}
    {routeResult.legs.length > 0 && <p className="route-data-note">{routeLoading?copy("도로 경로를 확인하는 동안 직선 연결을 보여줘요."):naverClientId&&!routeEndpoint?(en?'Places are linked in visit order. Driving routes and travel times are not verified.':'방문 순서를 직선으로 연결했어요. 도로 경로와 이동 시간은 확인 전이에요.'):routeResult.source === 'ROAD' ? copy("자동차 도로 기준의 참고 경로입니다. 도보 경로와 시간은 미확인입니다. 실시간 교통·운영 정보는 길찾기에서 확인하세요.") : copy("도로 경로를 불러오지 못해 직선거리로 추정했습니다. 실제 이동 경로·시간이 아닙니다.")}</p>}
    {!routeLoading&&(!naverClientId||routeEndpoint)&&mappablePlaces.length>1&&routeResult.source==='ESTIMATE'&&<button className="outline wide" onClick={()=>setRouteAttempt(current=>current+1)}>{copy("도로 경로 다시 확인")}</button>}
  </section>;
}
