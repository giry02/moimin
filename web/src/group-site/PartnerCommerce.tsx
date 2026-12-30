import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, CalendarDays, ChevronRight, MapPin, Plus, Users } from 'lucide-react';
import { requestJson, safeExternalUrl, ServiceError } from '../serviceRequest';
import { ScreenHeader } from '../ScreenHeader';
import './partner-commerce.css';

const kinds={GROUP_PROMO:'모임 홍보',VENDOR:'업체',TOUR:'가이드·투어',AD:'광고'} as const;
const states: Record<string,string>={PENDING:'검토 대기',APPROVED:'승인',PAUSED:'노출 중단',REJECTED:'반려'};
type Kind=keyof typeof kinds;
type Booking={id:string;listingId:string;title?:string;seats:number;status:'CONFIRMED'|'CANCELLED';departAt?:string};
type Listing={id:string;kind:Kind;status:string;title:string;description:string;region:string;groupId:string|null;placeId:string|null;website:string|null;
  partnerName:string|null; departAt:string|null; availableSeats:number|null;live:boolean;myBooking?:Booking|null;reviewNote?:string|null;
  audience?:{impressions:number;clicks:number;bookings:number;participants:number}};
type Page={items:Listing[];nextCursor:string|null;bookings?:Booking[]};
type Option={id:string;name:string};
const base='/api/commerce';
const when=new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'});
const request=(path:string,data:Record<string,unknown>,signal?:AbortSignal)=>requestJson(path,{method:'POST',signal,
  headers:{'Content-Type':'application/json','X-Requested-With':'Spotlog'},body:JSON.stringify(data)});
const formDate=(date:Date)=>new Date(date.valueOf()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);

function explain(error: unknown, fallback: string) {
  if(!(error instanceof ServiceError))return fallback;
  if(error.code==='COMMERCE_CAPACITY_EXCEEDED')return '남은 자리가 바뀌었어요. 인원을 다시 확인해 주세요.';
  if(error.code==='COMMERCE_ALREADY_BOOKED')return '이미 예약한 투어예요. 내 신청에서 확인할 수 있어요.';
  if(error.status===400)return '필수 입력값과 노출 기간을 확인해 주세요.';
  if(error.status===429)return '요청이 많아요. 잠시 후 다시 시도해 주세요.';
  return fallback;
}

function CampaignCard({ listing, onLink, onTrack, onWebsite, onReserve, pending }: {
  listing:Listing;onLink:()=>void;onTrack:()=>void;onWebsite:()=>void;onReserve:(seats:number)=>void;pending:boolean;
}) {
  const card=useRef<HTMLElement>(null);
  const [seats,setSeats]=useState(1);
  useEffect(()=>{
    if(!card.current||typeof IntersectionObserver!=='function')return;
    const observer=new IntersectionObserver(items=>{if(items.some(item=>item.isIntersecting)){observer.disconnect();onTrack();}},{threshold:.25});
    observer.observe(card.current);return()=>observer.disconnect();
  },[listing.id,onTrack]);
  const website=safeExternalUrl(listing.website);
  return <article className="partner-card" ref={card}>
    <div className="partner-meta"><span className="partner-kind" data-ad={listing.kind==='AD'}>{kinds[listing.kind]}</span>{listing.region&&<span><MapPin size={14}/>{listing.region}</span>}</div>
    <h2>{listing.title}</h2>
    {listing.partnerName&&<small>{listing.partnerName}</small>}
    <p>{listing.description}</p>
    {listing.departAt&&<small className="partner-meta"><CalendarDays size={15}/>{when.format(new Date(listing.departAt))} 출발</small>}
    {listing.kind==='TOUR'&&<div className="partner-actions">
      {listing.myBooking?<span><Users size={16}/> {listing.myBooking.seats}명 예약 완료</span>:listing.availableSeats&&listing.availableSeats>0?<>
        <label>예약 인원<select aria-label={`${listing.title} 예약 인원`} value={Math.min(seats,listing.availableSeats)} onChange={event=>setSeats(Number(event.target.value))}>
          {Array.from({length:Math.min(8,listing.availableSeats)},(_,i)=><option value={i+1} key={i+1}>{i+1}명</option>)}</select></label>
        <button type="button" className="tg-primary" disabled={pending} onClick={()=>onReserve(Math.min(seats,listing.availableSeats!))}>예약하기</button>
      </>:<span>예약 마감</span>}
    </div>}
    {(listing.groupId||listing.placeId)&&<button type="button" className="partner-text" onClick={onLink}>{listing.groupId?'모임 소개 열기':'업체 장소 보기'}<ChevronRight size={17}/></button>}
    {website&&<a href={website} target="_blank" rel="noreferrer" className="partner-text" onClick={onWebsite}>업체 웹사이트<ArrowUpRight size={16}/></a>}
  </article>;
}

export default function PartnerCommerce({ uid, available, groups, places, onBack, onLogin, openGroup, openPlace }: {
  uid:string;available:boolean;groups:Option[];places:Option[];onBack:()=>void;onLogin:()=>void;openGroup:(id:string)=>void;openPlace:(id:string)=>void;
}) {
  const [view,setView]=useState<'discover'|'mine'|'compose'>('discover');
  const [kind,setKind]=useState<Kind|''>('');
  const [formKind,setFormKind]=useState<Kind>('TOUR');
  const [page,setPage]=useState<Page>({items:[],nextCursor:null});
  const [loading,setLoading]=useState(false);
  const [pending,setPending]=useState(false);
  const [feedback,setFeedback]=useState('');
  const [error,setError]=useState('');
  const seen=useRef(new Set<string>());
  const loads=useRef<AbortController|null>(null);
  const writes=useRef<AbortController|null>(null);
  const requestIds=useRef(new Map<string,string>());
  const today=Date.now();

  function load(cursor?:string) {
    if(!available||view==='compose')return;
    loads.current?.abort();const controller=new AbortController();loads.current=controller;
    const params=new URLSearchParams();if(view==='discover'&&kind)params.set('kind',kind);if(cursor)params.set('cursor',cursor);
    setLoading(true);setError('');
    void requestJson(`${base}${view==='mine'?'/mine':''}?${params}`,{signal:controller.signal}).then(value=>{
      if(controller.signal.aborted)return;
      const result=value as Page;if(!Array.isArray(result?.items))throw new Error();
      setPage(current=>({ ...result,items:cursor?[...current.items,...result.items]:result.items }));
    }).catch(reason=>{if(!controller.signal.aborted)setError(explain(reason,'목록을 불러오지 못했어요.'));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  }
  useEffect(()=>{setPage({items:[],nextCursor:null});load();return()=>loads.current?.abort();},[view,kind,uid,available]);
  useEffect(()=>()=>writes.current?.abort(),[]);

  function track(id:string,event:'CLICK'|'IMPRESSION') {
    const key=`${id}:${event}`;if(seen.current.has(key))return;seen.current.add(key);
    void request(`${base}/${id}/track`,{event}).catch(()=>seen.current.delete(key));
  }
  async function mutate(path:string,data:Record<string,unknown>,message:string,onSuccess?:()=>void) {
    if(!uid){onLogin();return;}
    if(writes.current)return;
    const controller=new AbortController();writes.current=controller;setPending(true);setError('');setFeedback('');
    try {await request(path,data,controller.signal);if(!controller.signal.aborted){setFeedback(message);if(onSuccess)onSuccess();else load();}}
    catch(reason){if(!controller.signal.aborted)setError(explain(reason,'요청을 처리하지 못했어요. 다시 확인해 주세요.'));}
    finally{if(writes.current===controller){writes.current=null;setPending(false);}}
  }
  function reserve(id:string,seats:number) {
    const key=`${id}:${seats}`;
    const requestId=requestIds.current.get(key)??crypto.randomUUID();requestIds.current.set(key,requestId);
    void mutate(`${base}/${id}/reserve`,{seats,requestId},`${seats}명 예약이 등록됐어요.`,()=>{requestIds.current.delete(key);load();});
  }
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();const data=new FormData(event.currentTarget);
    const value=(key:string)=>String(data.get(key)??'').trim();
    const dates=(key:string)=>new Date(value(key));
    const starts=dates('startsAt'),ends=dates('endsAt'),depart=dates('departAt');
    if(!Number.isFinite(starts.valueOf())||!Number.isFinite(ends.valueOf())||formKind==='TOUR'&&!Number.isFinite(depart.valueOf())){setError('날짜와 시간을 확인해 주세요.');return;}
    const body:Record<string,unknown>={kind:formKind,title:value('title'),description:value('description'),region:value('region'),startsAt:starts.toISOString(),endsAt:ends.toISOString()};
    if(formKind==='TOUR')Object.assign(body,{departAt:depart.toISOString(),capacity:Number(value('capacity'))});
    for(const key of ['groupId','placeId','partnerName','website'])if(value(key))body[key]=value(key);
    const key=JSON.stringify(body);
    const requestId=requestIds.current.get(key)??crypto.randomUUID();requestIds.current.set(key,requestId);
    void mutate(base,{...body,requestId},'홍보 신청을 접수했어요. 승인 후 설정한 기간에 노출돼요.',()=>{requestIds.current.delete(key);setView('mine');});
  }
  const goMine=()=>uid?setView('mine'):onLogin();
  return <>
    <ScreenHeader title="홍보·가이드 투어" variant="detail" leading={<button type="button" aria-label="뒤로" onClick={view==='discover'?onBack:()=>setView('discover')}><ArrowLeft size={20}/></button>}/>
    <div className="partner-commerce">
      {!available?<p>이 환경에서는 홍보 정보를 확인할 수 없어요.</p>:<>
        <nav className="partner-nav" aria-label="홍보 메뉴"><button type="button" aria-pressed={view==='discover'} onClick={()=>setView('discover')}>둘러보기</button>
          <button type="button" aria-pressed={view==='mine'} onClick={goMine}>내 홍보·예약</button>
          <button type="button" aria-pressed={view==='compose'} onClick={()=>uid?setView('compose'):onLogin()}><Plus size={16}/>홍보 신청</button></nav>
        {error&&<p role="alert" className="partner-error">{error}</p>}{feedback&&<p role="status" className="partner-notice">{feedback}</p>}
        {view==='discover'&&<><label className="partner-filter">종류<select value={kind} onChange={event=>setKind(event.target.value as Kind|'')}><option value="">전체</option>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
          {page.items.map(item=><CampaignCard key={item.id} listing={item} pending={pending} onReserve={seats=>reserve(item.id,seats)}
            onTrack={()=>track(item.id,'IMPRESSION')} onWebsite={()=>track(item.id,'CLICK')}
            onLink={()=>{track(item.id,'CLICK');if(item.groupId)openGroup(item.groupId);else if(item.placeId)openPlace(item.placeId);}}/>)}</>}
        {view==='mine'&&<>
          <h2>내 예약</h2>{page.bookings?.map(item=><article key={item.id} className="partner-card"><h3>{item.title}</h3><small>{item.seats}명 · {item.status==='CONFIRMED'?'예약 완료':'예약 취소'}</small>
            {item.status==='CONFIRMED'&&<button type="button" className="partner-text" disabled={pending} onClick={()=>void mutate(`${base}/${item.id}/cancel`,{},'예약을 취소했어요.')}>예약 취소</button>}</article>)}
          {!loading&&!page.bookings?.length&&<p>예약 내역이 없어요.</p>}
          <h2>내 홍보 신청</h2>{page.items.map(item=><article key={item.id} className="partner-card"><div className="partner-meta"><span>{kinds[item.kind]}</span><span>{item.live?'노출 중':states[item.status]}</span></div><h3>{item.title}</h3>
            {item.reviewNote&&<p>{item.reviewNote}</p>}{item.audience&&<small>노출 {item.audience.impressions} · 클릭 {item.audience.clicks} · 예약 {item.audience.bookings}건 · 참가 {item.audience.participants}명</small>}</article>)}
          {!loading&&!page.items.length&&<p>신청한 홍보가 없어요.</p>}
        </>}
        {view==='compose'&&<form className="partner-compose" onSubmit={submit}>
          <label>홍보 종류<select value={formKind} onChange={event=>setFormKind(event.target.value as Kind)}>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
          <label>제목<input required name="title" maxLength={80}/></label><label>소개<textarea required name="description" maxLength={1000} rows={4}/></label>
          <label>지역<input required name="region" maxLength={60}/></label>
          {formKind==='GROUP_PROMO'&&<label>내 공개 모임<select name="groupId" required><option value="">선택</option>{groups.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
          {formKind==='VENDOR'&&<label>등록한 업체<select name="placeId" required><option value="">선택</option>{places.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
          {(formKind==='TOUR'||formKind==='AD')&&<label>가이드·업체명<input required name="partnerName" maxLength={80}/></label>}
          <label>웹사이트<input type="url" name="website" placeholder="https://" maxLength={420}/></label>
          <label>노출 시작<input name="startsAt" type="datetime-local" required defaultValue={formDate(new Date(today+3600000))}/></label>
          <label>노출 종료<input name="endsAt" type="datetime-local" required defaultValue={formDate(new Date(today+7*86400000))}/></label>
          {formKind==='TOUR'&&<><label>출발 일시<input name="departAt" type="datetime-local" required defaultValue={formDate(new Date(today+8*86400000))}/></label><label>정원<input name="capacity" type="number" min={1} max={200} required defaultValue={8}/></label></>}
          <button className="tg-primary" type="submit" disabled={pending}>{pending?'접수 중…':'홍보 신청하기'}</button>
        </form>}
        {loading&&<p role="status">내역을 불러오는 중이에요.</p>}
        {!loading&&view==='discover'&&!page.items.length&&<p>현재 노출 중인 항목이 없어요.</p>}
        {page.nextCursor&&view!=='compose'&&<button type="button" className="partner-text" disabled={loading} onClick={()=>load(page.nextCursor!)}>더 보기 <ChevronRight size={16}/></button>}
      </>}
    </div>
  </>;
}
