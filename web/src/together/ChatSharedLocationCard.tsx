import { ChevronRight, LocateFixed, MapPin, Navigation } from 'lucide-react';
import { DirectionsOptions } from '../GoogleDirectionsButton';
import { isNativeShell, openExternal } from '../nativeBridge';
import type { ChatSharedLocation } from './chatSharedLocation';
import ChatKakaoStaticMap from './ChatKakaoStaticMap';
import './chat-location-share.css';

export function ChatSharedLocationCard({ location, onOpen }: { location: ChatSharedLocation; onOpen: () => void }) {
  const Icon = location.kind === 'CURRENT' ? LocateFixed : MapPin;
  return <div className="tg-chat-location-card">
    <div data-swipe-reply-ignore onClick={event => { event.stopPropagation(); if (!(event.target instanceof Element && event.target.closest('a'))) onOpen(); }}><ChatKakaoStaticMap location={location}/></div>
    <button type="button" className="tg-chat-location-open" data-swipe-reply-ignore
      aria-label={`${location.name} 지도·길찾기 열기`} onClick={event => { event.stopPropagation(); onOpen(); }}>
      <span className="tg-chat-location-marker"><Icon size={23} aria-hidden="true"/></span>
      <span className="tg-chat-location-label"><small>{location.kind === 'CURRENT' ? '현재 위치 공유' : '장소 공유'}</small><strong>{location.name}</strong>{location.address && <small>{location.address}</small>}</span>
      <span className="tg-chat-location-action"><Navigation size={16} aria-hidden="true"/>지도·길찾기<ChevronRight size={16} aria-hidden="true"/></span>
    </button>
  </div>;
}

export function ChatSharedLocationDetail({ location }: { location: ChatSharedLocation }) {
  const mapUrl = `https://map.kakao.com/link/map/${encodeURIComponent(location.name)},${location.lat},${location.lng}`;
  return <div className="tg-chat-location-detail">
    {location.address && <p>{location.address}</p>}
    {location.kind === 'CURRENT' && <p className="tg-location-note">대화에서 공유한 위치예요. 보낸 사람의 위치가 변경되더라도 이 위치는 유지돼요.</p>}
    <a className="tg-location-map-link" href={mapUrl} target="_blank" rel="noopener noreferrer" onClick={event => { if (isNativeShell()) { event.preventDefault(); openExternal(mapUrl); } }}><MapPin size={18}/>카카오맵에서 위치 보기<ChevronRight size={17}/></a>
    <DirectionsOptions place={location}/>
  </div>;
}
