import { useEffect, useRef, useState } from 'react';
import { loadKakaoMaps } from '../KakaoDirectionsMap';
import type { ChatSharedLocation } from './chatSharedLocation';

const sdkKey = import.meta.env.VITE_KAKAO_MAP_JAVASCRIPT_KEY?.trim();

/** Kakao StaticMap renders one marker image. Load a preview only when it enters the viewport. */
export default function ChatKakaoStaticMap({ location, large = false }: { location: ChatSharedLocation; large?: boolean }) {
  const mapRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const { lat, lng } = location;

  useEffect(() => {
    const element = mapRef.current;
    if (!sdkKey || !element) return;
    let active = true, started = false;
    let observer: IntersectionObserver | undefined;
    let mutation: MutationObserver | undefined;
    let timeout: number | undefined;
    const clearDeadline = () => window.clearTimeout(timeout);
    const fail = () => { if (active) { clearDeadline(); setStatus('unavailable'); } };
    const ready = () => {
      if (!active) return;
      if (Array.from(element.querySelectorAll('img')).some(img => img.complete && img.naturalWidth > 0)) {
        clearDeadline(); setStatus('ready');
      }
    };
    const start = () => {
      if (started || !active) return;
      started = true;
      observer?.disconnect();
      timeout = window.setTimeout(fail, 12_000);
      void loadKakaoMaps(sdkKey).then(maps => {
        if (!active) return;
        if (!maps.StaticMap) { fail(); return; }
        const point = new maps.LatLng(lat, lng);
        element.addEventListener('load', ready, true);
        element.addEventListener('error', fail, true);
        mutation = new MutationObserver(ready);
        mutation.observe(element, { childList: true, subtree: true });
        new maps.StaticMap(element, { center: point, level: 4, marker: { position: point } });
        ready();
      }).catch(fail);
    };
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) start(); });
      observer.observe(element);
    } else start();
    return () => {
      active = false;
      clearDeadline(); observer?.disconnect(); mutation?.disconnect();
      element.removeEventListener('load', ready, true); element.removeEventListener('error', fail, true);
      element.replaceChildren();
    };
  }, [lat, lng]);

  if (!sdkKey) return null;
  return <div className={`tg-chat-static-map${large ? ' tg-chat-static-map--large' : ''}`} data-status={status} hidden={status === 'unavailable'}>
    <div ref={mapRef} className="tg-chat-static-map-canvas" aria-label={`${location.name} 카카오 지도`} />
    {status === 'loading' && <span className="tg-chat-static-map-loading" role="status">지도 불러오는 중…</span>}
  </div>;
}
