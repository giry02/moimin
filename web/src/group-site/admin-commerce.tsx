import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, Plus, RefreshCw, Store } from 'lucide-react';
import { isRecord, requestJson, ServiceError } from '../serviceRequest';
import { adminPost, formatCount, formatDate, invalidResponse, operationError, type Operator } from './admin-api';
import { Busy } from './admin-operations';
import './admin-commerce.css';

const kinds = ['GROUP_PROMO','VENDOR','TOUR','AD'] as const;
const statuses = ['PENDING','APPROVED','REJECTED','PAUSED'] as const;
type Kind = typeof kinds[number];
type Status = typeof statuses[number];
type Decision = 'APPROVE' | 'REJECT' | 'PAUSE' | 'SCHEDULE';
const kindLabels:Record<Kind,string> = { GROUP_PROMO:'모임 홍보', VENDOR:'업체 제휴', TOUR:'가이드·투어', AD:'광고' };
const statusLabels:Record<Status,string> = { PENDING:'승인 대기', APPROVED:'승인', REJECTED:'반려', PAUSED:'일시 중지' };
const messages:Record<string,string> = {
  INVALID_COMMERCE_INPUT:'입력한 제목과 설명, 유형별 필수 항목을 확인해 주세요.',
  INVALID_COMMERCE_SOURCE:'연결할 모임 또는 카카오 장소 ID를 확인해 주세요.',
  COMMERCE_SOURCE_UNAVAILABLE:'모임 또는 업체가 공개할 수 있는 상태인지 확인해 주세요.',
  COMMERCE_INVALID_DATES:'노출 시작·종료 시각과 투어 출발 시각을 확인해 주세요. 노출 기간은 최대 92일입니다.',
  COMMERCE_INVALID_SITE:'외부 주소는 HTTPS 웹 주소를 입력해 주세요.',
  COMMERCE_STATE_CHANGED:'현재 상태가 바뀌었습니다. 상세를 새로고침해 주세요.',
  COMMERCE_REQUEST_CHANGED:'같은 요청으로 접수된 등록 내용이 다릅니다. 목록에서 기존 접수를 확인해 주세요.',
  COMMERCE_NOT_FOUND:'등록을 찾지 못했습니다.',
};
const decisions:Record<Decision,string> = { APPROVE:'승인', REJECT:'반려', PAUSE:'공개 중지', SCHEDULE:'노출 기간 수정' };
const path = '/api/admin/commerce';
const hoursOffset = 9*3600*1000;
const day = 24*3600*1000;

type Listing = {
  id:string; kind:Kind; status:Status; title:string; description:string; region:string;
  groupId:string|null; placeId:string|null; partnerName:string|null; website:string|null;
  startsAt:string; endsAt:string; departAt:string|null; capacity:number|null; availableSeats:number|null;
  createdAt:string; live:boolean; reviewNote:string|null; reviewedAt:string|null;
  audience:{impressions:number; clicks:number; bookings:number; participants:number};
  ownerId?:string; ownerName?:string;
};
const optionalText = (value:unknown):value is string|null => value===null || typeof value==='string';
const count = (value:unknown):value is number => typeof value==='number' && Number.isSafeInteger(value) && value>=0;
function decodeListing(value:unknown):Listing {
  if(!isRecord(value) || typeof value.id!=='string' || !kinds.includes(value.kind as Kind) || !statuses.includes(value.status as Status)
    || typeof value.title!=='string' || typeof value.description!=='string' || typeof value.region!=='string'
    || ![value.groupId,value.placeId,value.partnerName,value.website,value.departAt,value.reviewNote,value.reviewedAt].every(optionalText)
    || ![value.startsAt,value.endsAt,value.createdAt].every(item=>typeof item==='string' && Number.isFinite(Date.parse(item)))
    || !(value.capacity===null || count(value.capacity)) || !(value.availableSeats===null || count(value.availableSeats))
    || typeof value.live!=='boolean' || !isRecord(value.audience)
    || ![value.audience.impressions,value.audience.clicks,value.audience.bookings,value.audience.participants].every(count)) return invalidResponse();
  return value as Listing;
}
function resultListing(result:unknown) {
  return isRecord(result) ? decodeListing(result.listing) : invalidResponse();
}
function errorMessage(reason:unknown, fallback:string) {
  if(reason instanceof ServiceError) {
    const message=messages[reason.code] || messages[reason.message];
    if(message)return message;
  }
  return operationError(reason,fallback);
}
function localDate(value:number|string) {
  const milliseconds=typeof value==='number'?value:Date.parse(value);
  return new Date(milliseconds+hoursOffset).toISOString().slice(0,16);
}
function isoDate(value:FormDataEntryValue|null) {
  return typeof value==='string' && Number.isFinite(Date.parse(value+'+09:00')) ? new Date(value+'+09:00').toISOString() : '';
}
function badge(listing:Listing) {
  let text=statusLabels[listing.status];
  if(listing.status==='APPROVED') {
    text=listing.live?'공개 중':Date.parse(listing.endsAt)<=Date.now()?'기간 종료':Date.parse(listing.startsAt)>Date.now()?'예약 게시':'연결 미공개';
  }
  return <span className="admin-state" data-status={listing.live?'RESOLVED':listing.status==='PENDING'?'OPEN':undefined}>{text}</span>;
}

function Proposal({ busy, onCancel, onSubmit }: {
  busy:boolean; onCancel:()=>void; onSubmit:(body:Record<string,string|number>)=>void;
}) {
  const [kind,setKind]=useState<Kind>('TOUR');
  const [clock]=useState(()=>Date.now());
  const [requestId]=useState(()=>crypto.randomUUID());
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    onSubmit({kind,requestId,title:String(data.get('title')??''),description:String(data.get('description')??''),region:String(data.get('region')??''),
      startsAt:isoDate(data.get('startsAt')),endsAt:isoDate(data.get('endsAt')),website:String(data.get('website')??''),
      ...(kind==='GROUP_PROMO'?{groupId:String(data.get('groupId')??'').trim()}:{}),
      ...(kind==='VENDOR'?{placeId:String(data.get('placeId')??'').trim()}:{}),
      ...(['AD','TOUR'].includes(kind)?{partnerName:String(data.get('partnerName')??'')}:{}),
      ...(kind==='TOUR'?{departAt:isoDate(data.get('departAt')),capacity:Number(data.get('capacity'))}:{}),
    });
  }
  return <form className="admin-edit-form admin-commerce-form" aria-label="사업 등록" onSubmit={submit}>
    <label>유형<select value={kind} disabled={busy} onChange={event=>setKind(event.target.value as Kind)}>
      {kinds.map(value=><option key={value} value={value}>{kindLabels[value]}</option>)}
    </select></label>
    <div className="admin-commerce-fields"><label>제목<input name="title" required maxLength={100} disabled={busy}/></label>
      <label>지역<input name="region" required maxLength={60} disabled={busy}/></label></div>
    <label>공개 안내<textarea name="description" required maxLength={1200} rows={4} disabled={busy}/></label>
    {kind==='GROUP_PROMO' && <label>내 공개 모임 ID<input name="groupId" required maxLength={128} disabled={busy}/></label>}
    {kind==='VENDOR' && <label>내가 저장한 카카오 업체 ID<input name="placeId" placeholder="kakao-123" pattern="kakao-[0-9]{1,30}" required disabled={busy}/></label>}
    {['TOUR','AD'].includes(kind) && <label>{kind==='TOUR'?'가이드 또는 업체명':'광고주 이름'}<input name="partnerName" required maxLength={80} disabled={busy}/></label>}
    <label>안내 웹 주소 (선택)<input name="website" type="url" placeholder="https://" maxLength={420} disabled={busy}/></label>
    <div className="admin-commerce-fields">
      <label>노출 시작 (한국 시간)<input name="startsAt" type="datetime-local" required defaultValue={localDate(clock)} disabled={busy}/></label>
      <label>노출 종료 (한국 시간)<input name="endsAt" type="datetime-local" required defaultValue={localDate(clock+7*day)} disabled={busy}/></label>
    </div>
    {kind==='TOUR' && <div className="admin-commerce-fields">
      <label>투어 출발 (한국 시간)<input name="departAt" type="datetime-local" required defaultValue={localDate(clock+8*day)} disabled={busy}/></label>
      <label>참가 정원<input name="capacity" type="number" min={1} max={200} defaultValue={12} required disabled={busy}/></label>
    </div>}
    <div className="admin-inline admin-form-actions"><button type="button" className="admin-button" onClick={onCancel} disabled={busy}>취소</button>
      <button type="submit" className="admin-button admin-primary" disabled={busy}>{busy?'저장 중':'승인 요청'}</button></div>
  </form>;
}

function DecisionForm({ value, listing, busy, onCancel, onSubmit }: {
  value:Decision; listing:Listing; busy:boolean; onCancel:()=>void; onSubmit:(body:Record<string,string>)=>void;
}) {
  const [note,setNote]=useState('');
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    onSubmit({decision:value,note,...(value==='SCHEDULE'?{startsAt:isoDate(data.get('startsAt')),endsAt:isoDate(data.get('endsAt'))}:{})});
  }
  return <form className="admin-edit-form admin-commerce-form" aria-label={decisions[value]} onSubmit={submit}>
    <h4>{decisions[value]}</h4>
    {value==='APPROVE' && <p className="admin-muted">설정한 기간에 공개됩니다. 광고는 공개 화면에 광고로 표시합니다.</p>}
    {value==='PAUSE' && <p className="admin-muted">공개 목록과 신규 예약 접수를 중지합니다. 접수된 예약은 유지됩니다.</p>}
    {value==='SCHEDULE' && <div className="admin-commerce-fields">
      <label>노출 시작 (한국 시간)<input type="datetime-local" name="startsAt" defaultValue={localDate(listing.startsAt)} disabled={busy} required/></label>
      <label>노출 종료 (한국 시간)<input type="datetime-local" name="endsAt" defaultValue={localDate(listing.endsAt)} disabled={busy} required/></label>
    </div>}
    <label>처리 사유<textarea required maxLength={1000} value={note} rows={3} disabled={busy} onChange={event=>setNote(event.target.value)}/></label>
    <div className="admin-inline admin-form-actions"><button type="button" className="admin-button" onClick={onCancel} disabled={busy}>취소</button>
      <button type="submit" className="admin-button admin-primary" disabled={busy || note.trim().length<2}>{busy?'저장 중':'확인'}</button></div>
  </form>;
}

export function CommerceDesk({ operator, checkAccess }: { operator:Operator; checkAccess:(error:unknown)=>boolean }) {
  const [kind,setKind]=useState<Kind|''>('');
  const [status,setStatus]=useState<Status|''>('');
  const [items,setItems]=useState<Listing[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [isLoading,setLoading]=useState(true);
  const [selected,setSelected]=useState<{id:string; listing?:Listing; error?:string}|null>(null);
  const [notice,setNotice]=useState<{text:string; error?:boolean}|null>(null);
  const [listError,setListError]=useState('');
  const [form,setForm]=useState<'CREATE'|Decision|null>(null);
  const [busy,setBusy]=useState(false);
  const queueRequest=useRef<AbortController|null>(null);
  const detailRequest=useRef<AbortController|null>(null);
  const mutation=useRef<AbortController|null>(null);
  const detail=useRef<HTMLElement>(null);
  const queueTitle=useRef<HTMLHeadingElement>(null);

  const load = useCallback(async (nextCursor?:string) => {
    queueRequest.current?.abort();
    const request=new AbortController();queueRequest.current=request;
    setLoading(true);setListError('');
    if(!nextCursor){setItems([]);setCursor(null);}
    const params=new URLSearchParams();
    if(kind)params.set('kind',kind);
    if(status)params.set('status',status);
    if(nextCursor)params.set('cursor',nextCursor);
    try {
      const data=await requestJson(path+'?'+params,{signal:request.signal});
      if(!isRecord(data) || !Array.isArray(data.items) || !optionalText(data.nextCursor)) return invalidResponse();
      const incoming=data.items.map(decodeListing);
      if(request.signal.aborted)return;
      const following=data.nextCursor;
      setItems(previous=>nextCursor?[...previous,...incoming.filter(item=>!previous.some(old=>item.id===old.id))]:incoming);
      setCursor(following);
    } catch(error) {
      if(!request.signal.aborted && !checkAccess(error)) setListError(errorMessage(error,'등록 목록을 불러오지 못했습니다.'));
    } finally {if(queueRequest.current===request){queueRequest.current=null;setLoading(false);}}
  },[checkAccess,kind,status]);

  useEffect(()=>{void load();return()=>queueRequest.current?.abort();},[load]);
  useEffect(()=>()=>{detailRequest.current?.abort();mutation.current?.abort();},[]);

  function moveToDetail() {
    requestAnimationFrame(()=>{
      detail.current?.focus({preventScroll:true});
      if(window.matchMedia('(max-width: 760px)').matches)detail.current?.scrollIntoView({block:'start'});
    });
  }

  async function select(id:string) {
    detailRequest.current?.abort();
    const request=new AbortController();detailRequest.current=request;
    setSelected({id});setForm(null);setNotice(null);moveToDetail();
    try {
      const listing=resultListing(await requestJson(`${path}/${encodeURIComponent(id)}`,{signal:request.signal}));
      if(listing.id!==id)return invalidResponse();
      if(!request.signal.aborted)setSelected({id,listing});
    } catch(error) {
      if(!request.signal.aborted && !checkAccess(error))setSelected({id,error:errorMessage(error,'등록 상세를 불러오지 못했습니다.')});
    } finally {if(detailRequest.current===request)detailRequest.current=null;}
  }

  async function submit(body:Record<string,string|number>) {
    if(mutation.current || (form!=='CREATE' && !selected?.listing))return;
    const request=new AbortController();mutation.current=request;
    setBusy(true);setNotice(null);
    const isCreate=form==='CREATE';
    try {
      const listing=resultListing(await adminPost(isCreate?path:`${path}/${encodeURIComponent(selected!.id)}`,body,request.signal));
      if(!isCreate && listing.id!==selected?.id) return invalidResponse();
      if(request.signal.aborted)return;
      setSelected({id:listing.id,listing});setForm(null);
      setNotice({text:isCreate?'등록 요청을 접수했습니다.':'변경 사항을 저장했습니다.'});void load();
    } catch(error) {
      if(!request.signal.aborted && !checkAccess(error)) setNotice({text:errorMessage(error,'등록 상태를 변경하지 못했습니다.'),error:true});
    } finally {if(mutation.current===request){mutation.current=null;setBusy(false);}}
  }

  const listing=selected?.listing;
  const options:Decision[]=listing?.status==='PENDING'?['APPROVE','REJECT','SCHEDULE']
    :listing?.status==='APPROVED'?['PAUSE','SCHEDULE']:listing?.status==='PAUSED'?['APPROVE','SCHEDULE']:[];
  if(operator.role!=='OWNER')return null;
  return <section className="admin-commerce" aria-label="사업 운영">
    <div className="admin-commerce-filter">
      <label>상태 <select aria-label="등록 상태" value={status} disabled={busy} onChange={event=>setStatus(event.target.value as Status|'')}>
        <option value="">전체 상태</option>{statuses.map(value=><option key={value} value={value}>{statusLabels[value]}</option>)}
      </select></label>
      <label>유형 <select aria-label="등록 유형" value={kind} disabled={busy} onChange={event=>setKind(event.target.value as Kind|'')}>
        <option value="">전체 유형</option>{kinds.map(value=><option key={value} value={value}>{kindLabels[value]}</option>)}
      </select></label>
      <button className="admin-button admin-primary" type="button" disabled={busy} onClick={()=>{
        detailRequest.current?.abort();setSelected(null);setNotice(null);setForm('CREATE');moveToDetail();
      }}><Plus size={17} aria-hidden="true"/>새 등록</button>
    </div>
    {/* Vercel · Web Analytics (2024-11-13) uses a quiet filter rail above a single metrics panel.
        Here the selected listing's lifetime metrics and review controls stay in that panel. */}
    <div className="admin-workspace">
      <section className="admin-queue" aria-labelledby="commerce-queue-title" aria-busy={isLoading}>
        <div className="admin-queue-heading"><h2 ref={queueTitle} id="commerce-queue-title" tabIndex={-1}>사업 등록 목록</h2>
          <button className="admin-button admin-icon-button" aria-label="등록 목록 새로고침" type="button" disabled={isLoading || busy} onClick={()=>void load()}><RefreshCw size={17}/></button>
        </div>
        {isLoading && items.length===0 && <div className="admin-queue-state"><Busy>등록을 확인하는 중</Busy></div>}
        {listError && <div className="admin-queue-state"><p className="admin-error" role="alert">{listError}</p><button type="button" className="admin-button" onClick={()=>void load()}>다시 불러오기</button></div>}
        {!isLoading && !listError && !items.length && <p className="admin-queue-state admin-muted">선택한 조건의 등록이 없습니다.</p>}
        {items.length>0 && <ul className="admin-report-list">{items.map(item=><li key={item.id}>
          <button type="button" className="admin-report-row" aria-current={selected?.id===item.id || undefined} disabled={busy} onClick={()=>void select(item.id)}>
            <span><span className="admin-row-meta"><span>{kindLabels[item.kind]}</span><time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time></span>
              <strong>{item.title}</strong><span className="admin-row-reason">{item.region}</span>{badge(item)}</span><ChevronRight size={17}/>
          </button>
        </li>)}</ul>}
        {cursor && !listError && <div className="admin-load-more"><button className="admin-button" type="button" disabled={isLoading} onClick={()=>void load(cursor)}>{isLoading?'불러오는 중':'더 보기'}</button></div>}
      </section>
      <section className="admin-detail admin-commerce-detail" ref={detail} tabIndex={-1} aria-label="사업 등록 상세" aria-busy={busy}>
        {!selected && form!=='CREATE'?<div className="admin-detail-empty"><Store size={25}/><h2>사업 등록 상세</h2><p>목록에서 사업 등록을 선택해 주세요.</p></div>:
          <div className="admin-detail-content">
            <button type="button" className="admin-button admin-back" onClick={()=>{queueTitle.current?.focus();queueTitle.current?.scrollIntoView({block:'start'});}}><ArrowLeft size={16} aria-hidden="true"/>목록으로</button>
            {notice && <p className={notice.error?'admin-error':'admin-feedback'} role={notice.error?'alert':'status'}>{notice.text}</p>}
            {form==='CREATE' && <><h2>사업 등록</h2><Proposal busy={busy} onCancel={()=>setForm(null)} onSubmit={body=>void submit(body)}/></>}
            {selected?.error && <><p className="admin-error" role="alert">{selected.error}</p><button className="admin-button" type="button" onClick={()=>void select(selected.id)}>다시 불러오기</button></>}
            {selected && !listing && !selected.error && <Busy>상세를 확인하는 중</Busy>}
            {listing && <>
              <div className="admin-detail-heading"><h2>{listing.title}</h2>{badge(listing)}</div>
              <dl className="admin-metadata">
                <div><dt>유형</dt><dd>{kindLabels[listing.kind]}</dd></div><div><dt>지역</dt><dd>{listing.region}</dd></div>
                <div><dt>노출 시작</dt><dd>{formatDate(listing.startsAt)}</dd></div><div><dt>노출 종료</dt><dd>{formatDate(listing.endsAt)}</dd></div>
                {(listing.partnerName || listing.ownerName) && <div><dt>등록 주체</dt><dd>{listing.partnerName || listing.ownerName}</dd></div>}
                {(listing.groupId || listing.placeId) && <div><dt>연결 ID</dt><dd>{listing.groupId || listing.placeId}</dd></div>}
                {listing.departAt && <div><dt>투어 출발</dt><dd>{formatDate(listing.departAt)}</dd></div>}
                {listing.capacity!==null && <div><dt>정원</dt><dd>{formatCount.format(listing.capacity)}명</dd></div>}
              </dl>
              <section className="admin-detail-section"><h3>공개 안내</h3><p className="admin-prewrap">{listing.description}</p>
                {listing.website && <p className="admin-muted admin-prewrap">연결 웹 주소 {listing.website}</p>}
              </section>
              <section className="admin-detail-section"><h3>누적 성과</h3>
                <dl className="admin-metadata admin-commerce-metrics">
                  <div><dt>노출</dt><dd>{formatCount.format(listing.audience.impressions)}회</dd></div>
                  <div><dt>상세 열기</dt><dd>{formatCount.format(listing.audience.clicks)}회</dd></div>
                  {listing.kind==='TOUR' && <><div><dt>유효 예약</dt><dd>{formatCount.format(listing.audience.bookings)}건</dd></div>
                    <div><dt>예약 인원</dt><dd>{formatCount.format(listing.audience.participants)}명</dd></div></>}
                </dl>
                <p className="admin-muted">노출과 상세 열기는 같은 날 같은 이용자의 반복을 제외한 수입니다.</p>
              </section>
              {listing.reviewedAt && <section className="admin-detail-section"><h3>최근 처리 기록</h3><p className="admin-prewrap">{listing.reviewNote}</p><time className="admin-muted" dateTime={listing.reviewedAt}>{formatDate(listing.reviewedAt)}</time></section>}
              {options.length>0 && <section className="admin-detail-section" aria-label="운영 결정"><h3>운영 결정</h3>
                {form && form!=='CREATE'?<DecisionForm key={`${listing.id}:${form}`} value={form} listing={listing} busy={busy} onCancel={()=>setForm(null)} onSubmit={body=>void submit(body)}/>
                  :<div className="admin-inline">{options.map(item=><button className="admin-button" type="button" disabled={busy} key={item} onClick={()=>{setForm(item);setNotice(null);}}>{decisions[item]}</button>)}</div>}
              </section>}
            </>}
          </div>}
      </section>
    </div>
  </section>;
}
