import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, RefreshCw, ShieldCheck } from 'lucide-react';
import { isRecord, requestJson, ServiceError } from '../serviceRequest';
import { formatCount, formatDate, invalidResponse, operationError, type Operator } from './admin-api';
import { Busy } from './admin-operations';
import './admin-workbench.css';

const base = '/api/admin/workbench';
const reportLabels: Record<string, string> = { MESSAGE:'대화', POST:'게시글', COMMENT:'댓글', MEDIA:'첨부' };
const reportStatus: Record<string, string> = { OPEN:'검토 대기', RESOLVED:'처리 완료', DISMISSED:'기각' };
const channelLabels: Record<string,string> = { SIGNUP:'회원 가입', MAIL:'인증 메일', PUSH_WEB:'웹 푸시',
  PUSH_ANDROID:'Android 푸시', AI:'AI 요청', MAP:'길찾기', BUSINESS:'업체 검색' };
const outcomeLabels: Record<string,string> = { SUCCESS:'성공', FAILED:'실패', BLOCKED:'차단', RETRY:'재시도 예약', EXPIRED:'만료·수신처 해제' };
const money = new Intl.NumberFormat('ko-KR', { style:'currency', currency:'KRW' });
type AccessCheck = (error: unknown) => boolean;
type View = 'reportGroups' | 'diagnostics' | 'settlement';
type ReportGroup = { groupId:string; groupName:string; kind:string; targetId:string; latestAt:string; total:number; pending:number; resolved:number; dismissed:number };
type ReportCase = { id:string; reason:string; status:string; createdAt:string };
type Quota = { used:number; accounts:number; globalUsed:number|null; dailyLimit:number|null; perAccount:number; configured:boolean|null };
type EventCount = { channel:string; outcome:string; count:number; at?:string };
type Diagnostics = { measuredFrom:string; from:string; asOf:string; quotas:{ai:Quota;map:Quota;business:Quota};
  push:{queued:number; retrying:number; webDevices:number; androidDevices:number; webConfigured:boolean|null; androidConfigured:boolean|null};
  signup:{available:boolean|null;mailConfigured:boolean|null}; activity:EventCount[]; events:EventCount[] };
type Settlement = { ticketId:string; linkedAt:string;
  scope:{groupName:string;appointmentName:string;appointmentDate:string|null};
  summary:{state:'OPEN'|'FINALIZED';closedAt:string|null;budget:number;deposits:number;spent:number;balance:number;
    expenses:number;participants:number;transfers:number;paidTransfers:number} };

function section(title:string,note:ReactNode,children:ReactNode) {
  return <section className="admin-panel operator-workbench-panel"><div className="admin-panel-heading"><h2>{title}</h2>{note}</div>{children}</section>;
}

function useWorkbench<T>(url: string, decode:(value:unknown)=>T, checkAccess: AccessCheck) {
  const [result,setResult]=useState<T|null>(null), [pending,setPending]=useState(Boolean(url));
  const [problem,setProblem]=useState(''), [revision,setRevision]=useState(0);
  useEffect(()=>{
    if(!url){setResult(null);setPending(false);setProblem('');return;}
    const request=new AbortController();
    setResult(null);setPending(true);setProblem('');
    void requestJson(url,{signal:request.signal}).then(value=>{
      const decoded=decode(value);
      if(!request.signal.aborted)setResult(decoded);
    }).catch(error=>{
      if(!request.signal.aborted&&!checkAccess(error))setProblem(error instanceof ServiceError && error.status===404
        ? '공유된 정산 내역을 찾을 수 없습니다. 회원의 공유 상태를 확인해 주세요.' : operationError(error,'기록을 불러오지 못했습니다.'));
    }).finally(()=>{if(!request.signal.aborted)setPending(false);});
    return()=>request.abort();
  },[url,decode,checkAccess,revision]);
  return { result,pending,problem,reload:()=>setRevision(value=>value+1) };
}

const isCount=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const isText=(value:unknown):value is string=>typeof value==='string';
const isDate=(value:unknown):value is string=>isText(value)&&Number.isFinite(Date.parse(value));
const maybe=<T,>(value:unknown,validator:(value:unknown)=>value is T):value is T|null=>value===null||validator(value);
const isBoolean=(value:unknown):value is boolean=>typeof value==='boolean';
function decodeGroup(value:unknown): ReportGroup {
  if(!isRecord(value)||!isText(value.groupId)||!isText(value.groupName)||!isText(value.kind)||!Object.hasOwn(reportLabels,value.kind)
    ||!isText(value.targetId)||!isDate(value.latestAt)||!isCount(value.total)||!isCount(value.pending)
    ||!isCount(value.resolved)||!isCount(value.dismissed))return invalidResponse();
  return { groupId:value.groupId,groupName:value.groupName,kind:value.kind,targetId:value.targetId,latestAt:value.latestAt,
    total:value.total,pending:value.pending,resolved:value.resolved,dismissed:value.dismissed };
}
function decodeCase(value:unknown): ReportCase {
  if(!isRecord(value)||!isText(value.id)||!isText(value.reason)||!isText(value.status)||!Object.hasOwn(reportStatus,value.status)||!isDate(value.createdAt))return invalidResponse();
  return {id:value.id,reason:value.reason,status:value.status,createdAt:value.createdAt};
}
function decodePage<T>(decode:(value:unknown)=>T) {
  return (value:unknown)=>{
    if(!isRecord(value)||!Array.isArray(value.items)||value.items.length>25||!maybe(value.nextCursor,isText))return invalidResponse();
    return { items:value.items.map(decode),nextCursor:value.nextCursor };
  };
}
const decodeGroups=decodePage(decodeGroup), decodeCases=decodePage(decodeCase);
function decodeQuota(value:unknown): Quota {
  if(!isRecord(value)||!isCount(value.used)||!isCount(value.accounts)||!maybe(value.globalUsed,isCount)
    ||!maybe(value.dailyLimit,isCount)||!isCount(value.perAccount)||!maybe(value.configured,isBoolean))return invalidResponse();
  return {used:value.used,accounts:value.accounts,globalUsed:value.globalUsed,dailyLimit:value.dailyLimit,perAccount:value.perAccount,configured:value.configured};
}
function decodeEvent(value:unknown): EventCount {
  if(!isRecord(value)||!isText(value.channel)||!Object.hasOwn(channelLabels,value.channel)
    ||!isText(value.outcome)||!Object.hasOwn(outcomeLabels,value.outcome)||!isCount(value.count)
    ||value.at!==undefined&&!isDate(value.at))return invalidResponse();
  return {channel:value.channel,outcome:value.outcome,count:value.count,at:value.at};
}
function decodeDiagnostics(value:unknown): Diagnostics {
  if(!isRecord(value)||!isDate(value.measuredFrom)||!isDate(value.asOf)||!isDate(value.from)
    ||!isRecord(value.quotas)||!isRecord(value.push)||!isRecord(value.signup)||!Array.isArray(value.activity)||!Array.isArray(value.events))return invalidResponse();
  const {queued,retrying,webDevices,androidDevices,webConfigured,androidConfigured}=value.push;
  const {available,mailConfigured}=value.signup;
  if(!isCount(queued)||!isCount(retrying)||!isCount(webDevices)||!isCount(androidDevices)
    ||!maybe(webConfigured,isBoolean)||!maybe(androidConfigured,isBoolean)||!maybe(available,isBoolean)||!maybe(mailConfigured,isBoolean))return invalidResponse();
  return { measuredFrom:value.measuredFrom,from:value.from,asOf:value.asOf,quotas:{ai:decodeQuota(value.quotas.ai),map:decodeQuota(value.quotas.map),business:decodeQuota(value.quotas.business)},
    push:{queued,retrying,webDevices,androidDevices,webConfigured,androidConfigured}, signup:{available,mailConfigured},
    activity:value.activity.map(decodeEvent),events:value.events.map(decodeEvent) };
}
function decodeSettlement(value:unknown): Settlement {
  if(!isRecord(value)||!isText(value.ticketId)||!isDate(value.linkedAt)||!isRecord(value.scope)||!isRecord(value.summary))return invalidResponse();
  const {groupName,appointmentName,appointmentDate}=value.scope;
  const {state,closedAt,budget,deposits,spent,balance,expenses,participants,transfers,paidTransfers}=value.summary;
  if(!isText(groupName)||!isText(appointmentName)||!maybe(appointmentDate,isText)||!(state==='OPEN'||state==='FINALIZED')
    ||!maybe(closedAt,isDate)||!isCount(budget)||!isCount(deposits)||!isCount(spent)||typeof balance!=='number'||!Number.isSafeInteger(balance)
    ||!isCount(expenses)||!isCount(participants)||!isCount(transfers)||!isCount(paidTransfers))return invalidResponse();
  return {ticketId:value.ticketId,linkedAt:value.linkedAt,scope:{groupName,appointmentName,appointmentDate},
    summary:{state,closedAt,budget,deposits,spent,balance,expenses,participants,transfers,paidTransfers}};
}

function RequestState({pending,problem,reload,children}:{pending:boolean;problem:string;reload:()=>void;children?:ReactNode}) {
  if(pending)return <div className="admin-queue-state"><Busy>기록을 불러오는 중…</Busy></div>;
  if(problem)return <div className="admin-queue-state"><p className="admin-error" role="alert">{problem}</p>
    <button className="admin-button" type="button" onClick={reload}>다시 불러오기</button></div>;
  return <>{children}</>;
}

function ReportGroups({checkAccess,onOpenReport}:{checkAccess:AccessCheck;onOpenReport:(id:string)=>void}) {
  const [status,setStatus]=useState('OPEN'), [cursor,setCursor]=useState<string|null>(null);
  const [target,setTarget]=useState<ReportGroup|null>(null), [caseCursor,setCaseCursor]=useState<string|null>(null);
  const query=new URLSearchParams({status});
  if(cursor)query.set('cursor',cursor);
  const page=useWorkbench(`${base}/reports?${query}`,decodeGroups,checkAccess);
  const targetQuery=new URLSearchParams(target ? {groupId:target.groupId,kind:target.kind,targetId:target.targetId} : {});
  if(caseCursor)targetQuery.set('cursor',caseCursor);
  const cases=useWorkbench(target ? `${base}/report-cases?${targetQuery}` : '',decodeCases,checkAccess);
  return <div className="operator-workbench-stack">
    <nav className="admin-status-nav" aria-label="반복 신고 상태">{[['OPEN','검토 대기 포함'],['ALL','전체']].map(([value,label])=>
      <button key={value} type="button" className="admin-status-button" aria-pressed={status===value}
        onClick={()=>{setStatus(value);setCursor(null);setTarget(null);setCaseCursor(null);}}>{label}</button>)}</nav>
    <div className="admin-workspace">
      <section aria-label="반복 신고 대상" className="admin-queue">
        <div className="admin-panel-heading"><h2>같은 대상에 들어온 신고</h2><button type="button" className="admin-button admin-icon-button" aria-label="반복 신고 새로고침" onClick={page.reload}><RefreshCw size={17}/></button></div>
        <RequestState {...page}>{page.result?.items.length ? <ul className="admin-report-list">{page.result.items.map(row=>
          <li key={`${row.groupId}:${row.kind}:${row.targetId}`}><button type="button" className="admin-report-row" aria-current={
            target?.groupId===row.groupId&&target?.kind===row.kind&&target?.targetId===row.targetId || undefined}
            onClick={()=>{setTarget(row);setCaseCursor(null);}}><span>
            <span className="admin-row-meta"><span>{reportLabels[row.kind]} · {formatCount.format(row.total)}건</span><time dateTime={row.latestAt}>{formatDate(row.latestAt)}</time></span>
            <strong>{row.groupName || '이름 없는 모임'}</strong><span className="admin-row-reason">대기 {row.pending} · 완료 {row.resolved} · 기각 {row.dismissed}</span>
          </span><ChevronRight size={17} aria-hidden="true" /></button></li>)}</ul> : <p className="admin-queue-state admin-muted">이 상태에 반복 신고가 없습니다.</p>}
          {(cursor||page.result?.nextCursor)&&<div className="admin-inline operator-workbench-padding">
            {cursor&&<button type="button" className="admin-button" onClick={()=>setCursor(null)}>처음 목록</button>}
            {page.result?.nextCursor&&<button type="button" className="admin-button" onClick={()=>setCursor(page.result!.nextCursor)}>다음 항목</button>}
          </div>}</RequestState>
      </section>
      <section className="admin-detail" aria-label="원 신고 목록">
        <div className="admin-panel-heading"><h2>원 신고 목록</h2></div>
        {!target ? <p className="admin-queue-state admin-muted">묶인 대상을 선택해 원 신고를 확인하세요.</p> : <RequestState {...cases}>
          <ul className="admin-simple-list">{cases.result?.items.map(row=><li key={row.id}><div><strong>{row.reason || '신고 사유 없음'}</strong>
            <p className="admin-meta-line">{formatDate(row.createdAt)} · {reportStatus[row.status]}</p></div>
            <button type="button" className="admin-button" onClick={()=>onOpenReport(row.id)}>신고 열기</button></li>)}</ul>
          {(caseCursor||cases.result?.nextCursor)&&<div className="admin-inline operator-workbench-padding">
            {caseCursor&&<button type="button" className="admin-button" onClick={()=>setCaseCursor(null)}>처음 신고</button>}
            {cases.result?.nextCursor&&<button type="button" className="admin-button" onClick={()=>setCaseCursor(cases.result!.nextCursor)}>다음 신고</button>}
          </div>}
        </RequestState>}
      </section>
    </div>
  </div>;
}

const connection=(configured:boolean|null)=>configured===null?'확인 불가':configured?'연결 설정됨':'연결 안 됨';
const count=(value:number)=>formatCount.format(value);

function Monitoring({checkAccess}:{checkAccess:AccessCheck}) {
  const [days,setDays]=useState(1), [channel,setChannel]=useState('');
  const query=new URLSearchParams({days:String(days),...(channel?{channel}:{})});
  const data=useWorkbench(`${base}/diagnostics?${query}`,decodeDiagnostics,checkAccess);
  const result=data.result;
  const q=result?.quotas;
  const list=q?([['AI 요청',q.ai],['길찾기',q.map],['업체 검색',q.business]] as const):[];
  return <RequestState {...data}>{result&&<div className="operator-workbench-stack">
    {section('오늘 사용량',<button type="button" className="admin-button admin-icon-button" aria-label="운영 상태 새로고침" onClick={data.reload}><RefreshCw size={17}/></button>,
      <><div className="operator-workbench-quota">{list.map(([label,row])=><article key={label}>
        <h3>{label}</h3><strong>{count(row.globalUsed ?? row.used)}{row.dailyLimit!==null&&<small> / {count(row.dailyLimit)}</small>}</strong>
        <p className="admin-meta-line">{connection(row.configured)} · 계정당 {count(row.perAccount)}건</p>
        <p className="admin-meta-line">사용 계정 {count(row.accounts)}개</p>
      </article>)}</div><p className="admin-muted operator-workbench-padding">국내 자정 기준으로 이 서버에서 적용한 한도를 집계합니다.</p></>)}
    {section('가입·인증 메일·푸시',null,<ul className="admin-simple-list">
      <li><div><strong>이메일 가입</strong><p className="admin-meta-line">{result.signup.available?'가입 가능':result.signup.available===null?'설정 확인 불가':'가입 제한 상태'} · 메일 {connection(result.signup.mailConfigured)}</p></div></li>
      <li><div><strong>푸시 대기 {count(result.push.queued)}건</strong><p className="admin-meta-line">재시도 중 {count(result.push.retrying)}건</p></div></li>
      <li><div><strong>웹 푸시 {count(result.push.webDevices)}기기</strong><p className="admin-meta-line">{connection(result.push.webConfigured)}</p></div>
        <div><strong>Android 푸시 {count(result.push.androidDevices)}기기</strong><p className="admin-meta-line">{connection(result.push.androidConfigured)}</p></div></li>
    </ul>)}
    {section('처리 결과 이력',<div className="operator-workbench-filters"><label>기간 <select value={days} onChange={event=>setDays(Number(event.target.value))}>
      <option value="1">오늘</option><option value="7">최근 7일</option><option value="30">최근 30일</option></select></label>
      <label>유형 <select value={channel} onChange={event=>setChannel(event.target.value)}><option value="">전체</option>
        {Object.entries(channelLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label></div>,
      <><p className="admin-muted operator-workbench-padding">{formatDate(result.measuredFrom)}부터 기록된 처리 결과입니다.</p>
        {result.activity.some(item=>!channel||item.channel===channel)&&<dl className="operator-workbench-counts">
          {result.activity.filter(item=>!channel||item.channel===channel).map(item=><div key={`${item.channel}:${item.outcome}`}>
            <dt>{channelLabels[item.channel]} · {outcomeLabels[item.outcome]}</dt><dd>{count(item.count)}건</dd></div>)}
        </dl>}
        {result.events.length?<ul className="admin-simple-list">{result.events.map((item,index)=><li key={`${item.at}:${item.channel}:${item.outcome}:${index}`}>
          <div><strong>{channelLabels[item.channel]} · {outcomeLabels[item.outcome]}</strong><p className="admin-meta-line">{item.at&&formatDate(item.at)}</p></div><span className="admin-state">{count(item.count)}건</span>
        </li>)}</ul>:<p className="admin-queue-state admin-muted">선택한 유형의 이력이 아직 없습니다.</p>}</>)}
  </div>}</RequestState>;
}

function SettlementLookup({checkAccess,initialTicketId=''}:{checkAccess:AccessCheck;initialTicketId?:string}) {
  const [input,setInput]=useState(initialTicketId), [ticketId,setTicketId]=useState(initialTicketId);
  const ticket=useWorkbench(ticketId?`${base}/settlement?ticketId=${encodeURIComponent(ticketId)}`:'',decodeSettlement,checkAccess);
  function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();const id=input.trim();
    if(ticketId===id)ticket.reload();else setTicketId(id);
  }
  const result=ticket.result, summary=result?.summary;
  return <div className="operator-workbench-stack">
    {section('정산 문의 조회',null,<form className="operator-workbench-search operator-workbench-padding" onSubmit={search}>
      <label htmlFor="settlement-support-ticket">문의 ID</label><div className="admin-inline">
        <input id="settlement-support-ticket" value={input} onChange={event=>setInput(event.target.value)} required maxLength={36}
          placeholder="회원이 정산을 공유한 문의 ID" spellCheck={false}/><button className="admin-button admin-primary" type="submit" disabled={!input.trim()||ticket.pending}>정산 조회</button>
      </div><p className="admin-muted">회원이 문의에 직접 연결한 정산 요약만 열 수 있습니다.</p>
    </form>)}
    <RequestState {...ticket}>{result&&summary&& section(result.scope.appointmentName || result.scope.groupName || '정산 요약',
      <span className="admin-state" data-status={summary.state==='FINALIZED'?'RESOLVED':'OPEN'}>{summary.state==='FINALIZED'?'확정':'진행 중'}</span>,
      <><div className="operator-workbench-padding"><p><ShieldCheck size={17} aria-hidden="true"/> {result.scope.groupName}{result.scope.appointmentDate?` · ${result.scope.appointmentDate}`:''}</p>
        <p className="admin-meta-line">회원 공유 {formatDate(result.linkedAt)}{summary.closedAt?` · 정산 확정 ${formatDate(summary.closedAt)}`:''}</p></div>
        <dl className="operator-workbench-counts">{[
          ['예산',money.format(summary.budget)],['모은 금액',money.format(summary.deposits)],['총 지출',money.format(summary.spent)],
          ['공동 자금 잔액',money.format(summary.balance)],['참여 인원', `${count(summary.participants)}명`],['지출 기록', `${count(summary.expenses)}건`],
          ['이체 확인', `${count(summary.paidTransfers)} / ${count(summary.transfers)}건`],
        ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></>)}
    </RequestState>
  </div>;
}

export function OperatorWorkbench({ view,operator,checkAccess,onOpenReport,initialTicketId }:{
  view:View;operator:Operator;checkAccess:AccessCheck;onOpenReport:(id:string)=>void;initialTicketId?:string;
}) {
  if(view==='reportGroups'&&operator.role!=='SUPPORT')return <ReportGroups checkAccess={checkAccess} onOpenReport={onOpenReport}/>;
  if(view==='diagnostics'&&operator.role==='OWNER')return <Monitoring checkAccess={checkAccess}/>;
  if(view==='settlement'&&operator.role!=='MODERATOR')return <SettlementLookup checkAccess={checkAccess} initialTicketId={initialTicketId}/>;
  return null;
}
