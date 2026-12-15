import { useEffect, useRef, useState } from 'react';
import type { Place } from './data';
import { loadKakaoMaps, type KakaoMaps } from './KakaoDirectionsMap';
import { distanceKm, type RouteResult } from './routeData';
import { createRouteStopMarker } from './routeMapMarker';
import { playRouteMotion, type RouteMotion } from './routeMotion';

type DayRoute = Pick<RouteResult, 'coordinates' | 'source'>;
type Overlay = InstanceType<NonNullable<KakaoMaps['CustomOverlay']>>;
type Line = InstanceType<KakaoMaps['Polyline']>;

interface KakaoRouteCanvasProps {
  sdkKey: string;
  places: Place[];
  numbers: number[];
  route: DayRoute;
  motion: RouteMotion | null;
  motionPlaying: boolean;
  selectedVisitId?: string;
  onSelectVisit?: (id: string) => void;
  onUnavailable: () => void;
  label: string;
  loadingLabel: string;
}

/** Renders the itinerary's supplied coordinates on Kakao's basemap. */
export function KakaoRouteCanvas({ sdkKey, places, numbers, route, motion, motionPlaying,
  selectedVisitId, onSelectVisit, onUnavailable, label, loadingLabel }: KakaoRouteCanvasProps) {
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef({ route, motion, motionPlaying, selectedVisitId, onSelectVisit, onUnavailable });
  latest.current = { route, motion, motionPlaying, selectedVisitId, onSelectVisit, onUnavailable };
  const markerNodes = useRef(new Map<string, HTMLElement>());
  const scene = useRef<{ draw: (route: DayRoute, motion: RouteMotion | null) => void; play: (value: boolean) => void } | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const target = container.current;
    if (!target || !places.length) return;
    setReady(false);
    let disposed = false;
    let disposeMap = () => target.replaceChildren();
    const deadline = window.setTimeout(fail, 12_000);

    function cleanup() {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(deadline);
      scene.current = null;
      markerNodes.current.clear();
      disposeMap();
    }

    function fail() {
      if (disposed) return;
      cleanup();
      latest.current.onUnavailable();
    }

    void loadKakaoMaps(sdkKey).then(maps => {
      if (disposed) return;
      const { CustomOverlay, event } = maps;
      if (!CustomOverlay || !event) throw new Error('Kakao Maps overlays unavailable');
      const points = places.map(place => new maps.LatLng(place.lat, place.lng));
      const map = new maps.Map(target, { center: points[0], level: places.length === 1 ? 4 : 6, scrollwheel: false });
      const pins: Overlay[] = [];
      const stopNodes: HTMLElement[] = [];
      let lines: Line[] = [];
      let travelerOverlay: Overlay | undefined;
      let resizeObserver: ResizeObserver | undefined;
      let play = (_playing: boolean) => {};
      let activeStop: number | null = null;

      function highlightStop(index: number | null) {
        if (index === activeStop) return;
        if (activeStop !== null) stopNodes[activeStop]?.removeAttribute('data-route-current');
        if (index !== null) stopNodes[index]?.setAttribute('data-route-current', 'true');
        activeStop = index;
      }

      function clearRoute() {
        play(false);
        play = () => {};
        travelerOverlay?.setMap(null);
        travelerOverlay = undefined;
        highlightStop(null);
        for (const line of lines) line.setMap(null);
        lines = [];
      }

      const markReady = () => {
        if (disposed) return;
        event.removeListener(map, 'tilesloaded', markReady);
        window.clearTimeout(deadline);
        setReady(true);
      };

      disposeMap = () => {
        event.removeListener(map, 'tilesloaded', markReady);
        resizeObserver?.disconnect();
        clearRoute();
        for (const pin of pins) pin.setMap(null);
        target.replaceChildren();
      };
      event.addListener(map, 'tilesloaded', markReady);

      places.forEach((place, index) => {
        const visitId = place.visitId;
        const select = visitId && latest.current.onSelectVisit ? () => latest.current.onSelectVisit?.(visitId) : undefined;
        const node = createRouteStopMarker(numbers[index], place.name, select);
        stopNodes.push(node);
        if (visitId) {
          markerNodes.current.set(visitId, node);
          node.dataset.selected = String(latest.current.selectedVisitId === visitId);
        }
        const nearPrevious = index > 0 && distanceKm(places[index - 1], place) < 0.8;
        const nearNext = index < places.length - 1 && distanceKm(place, places[index + 1]) < 0.8;
        pins.push(new CustomOverlay({ map, position: points[index], content: node, clickable: Boolean(select),
          xAnchor: nearPrevious ? .16 : nearNext ? .84 : .5,
          yAnchor: nearPrevious ? .68 : nearNext ? .32 : .5, zIndex: 5 }));
      });

      let fittedSource: DayRoute['source'] | undefined;
      scene.current = {
        draw(nextRoute, nextMotion) {
          clearRoute();
          target.dataset.routeSource = nextRoute.source;
          const estimated = nextRoute.source === 'ESTIMATE';
          const path = nextRoute.coordinates.map(([lng, lat]) => new maps.LatLng(lat, lng));
          if (path.length > 1) {
            const strokeStyle = estimated ? 'shortdash' : 'solid';
            lines.push(new maps.Polyline({ map, path, strokeStyle, strokeColor: '#fff', strokeWeight: 7, strokeOpacity: .96, zIndex: 1 }));
            lines.push(new maps.Polyline({ map, path, strokeStyle, strokeColor: estimated ? '#787267' : '#ff4f35', strokeWeight: 4, strokeOpacity: 1, zIndex: 2 }));
          }
          if (!fittedSource || (!estimated && fittedSource === 'ESTIMATE')) {
            fittedSource = nextRoute.source;
            const start = places[0];
            const hasExtent = places.some(place => place.lat !== start.lat || place.lng !== start.lng)
              || nextRoute.coordinates.some(([lng, lat]) => lng !== start.lng || lat !== start.lat);
            if (hasExtent) {
              const bounds = new maps.LatLngBounds();
              [...points, ...path].forEach(point => bounds.extend(point));
              map.setBounds(bounds, 32, 36, 42, 36);
            }
          }
          if (!nextMotion) return;
          const traveler = document.createElement('div');
          traveler.className = 'route-traveler';
          traveler.setAttribute('aria-hidden', 'true');
          const arrow = document.createElement('span');
          arrow.textContent = '➜';
          traveler.append(arrow);
          const [startLng, startLat] = nextMotion.frameAt(0).coordinate;
          const overlay = new CustomOverlay({ map, position: new maps.LatLng(startLat, startLng),
            content: traveler, clickable: false, xAnchor: .5, yAnchor: .5, zIndex: 4 });
          travelerOverlay = overlay;
          play = playRouteMotion(nextMotion, ({ coordinate: [lng, lat], bearing, stopIndex }) => {
            overlay.setPosition(new maps.LatLng(lat, lng));
            arrow.style.transform = `rotate(${bearing}rad)`;
            traveler.hidden = stopIndex !== null;
            highlightStop(stopIndex);
          });
          play(latest.current.motionPlaying);
        },
        play(value) { play(value); },
      };
      scene.current.draw(latest.current.route, latest.current.motion);
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => { if (!disposed) map.relayout?.(); });
        resizeObserver.observe(target);
      }
    }).catch(fail);
    return cleanup;
  }, [sdkKey, places, numbers]);

  useEffect(() => { scene.current?.draw(route, motion); }, [route, motion]);
  useEffect(() => { scene.current?.play(motionPlaying); }, [motionPlaying]);
  useEffect(() => {
    markerNodes.current.forEach((node, id) => { node.dataset.selected = String(id === selectedVisitId); });
  }, [selectedVisitId]);

  return <div className="route-provider" data-kakao-map-state={ready ? 'ready' : 'loading'}>
    <div className="route-map" ref={container} role="group" aria-label={label}/>
    {!ready && <div className="route-provider-state" role="status"><p>{loadingLabel}</p></div>}
  </div>;
}
