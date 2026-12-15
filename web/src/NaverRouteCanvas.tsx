import { useEffect,useRef,useState } from 'react';
import type { Place } from './data';
import { loadNaverMap,watchNaverMapFailure } from './naverMap';
import { useLocale } from './locale';
import { playRouteMotion, type RouteCoordinate, type RouteMotion } from './routeMotion';
import { createRouteStopMarker } from './routeMapMarker';

type RouteScene = { coordinates: RouteCoordinate[]; estimated: boolean; motion?: RouteMotion | null };

export function NaverRouteCanvas({places,numbers,selectedVisitId,onSelectVisit,coordinates,clientId,onUnavailable,estimated=false,motion,motionPlaying=false}:{places:Place[];numbers?:number[];selectedVisitId?:string;onSelectVisit?:(id:string)=>void;coordinates:Array<[number,number]>;clientId:string;onUnavailable?:()=>void;estimated?:boolean;motion?:RouteMotion|null;motionPlaying?:boolean}) {
  const {locale}=useLocale(),en=locale==='en';
  const container=useRef<HTMLDivElement>(null);
  const nodes=useRef(new Map<string,HTMLElement>());
  const current=useRef({onSelectVisit,selectedVisitId});current.current={onSelectVisit,selectedVisitId};
  const latest=useRef({coordinates,estimated,motion,motionPlaying});latest.current={coordinates,estimated,motion,motionPlaying};
  const scene=useRef<{draw:(route:RouteScene)=>void;play:(value:boolean)=>void}|null>(null);
  const failureCallback=useRef(onUnavailable);failureCallback.current=onUnavailable;
  const [status,setStatus]=useState<'loading'|'ready'|'error'>('loading');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let disposed=false,cleanup=()=>{};setStatus('loading');nodes.current.clear();
    const unwatch=watchNaverMapFailure(()=>{if(!disposed){cleanup();cleanup=()=>{};setStatus('error');failureCallback.current?.();}});
    void loadNaverMap(clientId).then(maps=>{
      if(disposed||!container.current||!places.length)return;
      const target=container.current;
      const points=places.map(p=>new maps.LatLng(p.lat,p.lng));
      const map=new maps.Map(target,{center:points[0],zoom:12,scaleControl:true,logoControl:true,mapDataControl:true});
      const markers:Array<{setMap(map:null):void}>=[];
      let line:{setMap(map:null):void}|null=null,observer:ResizeObserver|null=null,cleaned=false;
      let play=(_value:boolean)=>{};
      let disposeMotion=()=>{};
      cleanup=()=>{if(cleaned)return;cleaned=true;scene.current=null;disposeMotion();observer?.disconnect();markers.forEach(m=>m.setMap(null));line?.setMap(null);map.destroy();};
      const stopNodes: HTMLElement[]=[];
      places.forEach((place,index)=>{
        const number=numbers?.[index]??index+1;
        const visitId=place.visitId;
        const node=createRouteStopMarker(number,place.name,visitId&&current.current.onSelectVisit?()=>current.current.onSelectVisit?.(visitId):undefined);
        stopNodes.push(node);
        node.dataset.selected=String(Boolean(visitId&&current.current.selectedVisitId===visitId));
        if(node instanceof HTMLButtonElement)node.setAttribute('aria-pressed',node.dataset.selected);
        if(visitId)nodes.current.set(visitId,node);
        markers.push(new maps.Marker({map,position:points[index],title:place.name,icon:{content:node,anchor:new maps.Point(22,22)},zIndex:5}));
      });
      scene.current = {
        play(value) { play(value); },
        draw(route) {
          disposeMotion();
          line?.setMap(null);
          target.dataset.routeSource=route.estimated?'ESTIMATE':'ROAD';
          line=route.coordinates.length>1?new maps.Polyline({map,path:route.coordinates.map(([lng,lat])=>new maps.LatLng(lat,lng)),strokeColor:route.estimated?'#787267':'#ff4f35',strokeWeight:4,strokeOpacity:0.9,strokeStyle:route.estimated?'shortdash':'solid'}):null;
          if(!route.motion)return;
          const traveler=document.createElement('div');traveler.className='route-traveler';traveler.setAttribute('aria-hidden','true');
          const arrow=document.createElement('span');arrow.textContent='➜';traveler.append(arrow);
          const [initialLng,initialLat]=route.motion.frameAt(0).coordinate;
          const marker=new maps.Marker({map,position:new maps.LatLng(initialLat,initialLng),icon:{content:traveler,anchor:new maps.Point(10,10)},clickable:false,zIndex:4});
          let activeStop:number|null=null;
          play=playRouteMotion(route.motion,({coordinate:[lng,lat],bearing,stopIndex})=>{
            marker.setPosition(new maps.LatLng(lat,lng));
            arrow.style.transform=`rotate(${bearing}rad)`;
            traveler.hidden=stopIndex!==null;
            if(activeStop===stopIndex)return;
            if(activeStop!==null)stopNodes[activeStop]?.removeAttribute('data-route-current');
            if(stopIndex!==null)stopNodes[stopIndex]?.setAttribute('data-route-current','true');
            activeStop=stopIndex;
          });
          disposeMotion=()=>{
            play(false);
            play=(_value:boolean)=>{};
            marker.setMap(null);
            if(activeStop!==null)stopNodes[activeStop]?.removeAttribute('data-route-current');
          };
          play(latest.current.motionPlaying);
        },
      };
      scene.current.draw(latest.current);
      if(points.length>1)map.fitBounds(points,{top:32,right:36,bottom:42,left:36,maxZoom:14});
      observer=new ResizeObserver(()=>map.autoResize());observer.observe(target);
      setStatus('ready');
    }).catch(()=>{if(!disposed){cleanup();cleanup=()=>{};setStatus('error');failureCallback.current?.();}});
    return()=>{disposed=true;unwatch();cleanup();};
  },[places,numbers,clientId,attempt]);
  useEffect(()=>{scene.current?.draw({coordinates,estimated,motion});},[coordinates,estimated,motion]);
  useEffect(()=>{scene.current?.play(motionPlaying);},[motionPlaying]);
  useEffect(()=>{nodes.current.forEach((node,id)=>{node.dataset.selected=String(id===selectedVisitId);if(node instanceof HTMLButtonElement)node.setAttribute('aria-pressed',node.dataset.selected);});},[selectedVisitId]);
  return <div className="route-provider"><div className="route-map" ref={container} aria-label={en?'Trip map':'여행 지도'}/>{status!=='ready'&&<div className="route-provider-state" role="status"><p>{status==='loading'?(en?'Loading map…':'지도를 불러오는 중…'):(en?'The map could not be loaded. Your place list is still available.':'지도를 불러오지 못했어요. 장소 목록은 계속 사용할 수 있어요.')}</p>{status==='error'&&<button className="outline" onClick={()=>setAttempt(n=>n+1)}>{en?'Try again':'다시 시도'}</button>}</div>}</div>;
}
