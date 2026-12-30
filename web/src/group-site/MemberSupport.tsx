import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { ScreenHeader, ScreenTabs } from '../ScreenHeader';
import {
  createSupportTicket, loadSupport, loadSupportSettlement, loadSupportTicket, markSupportOutcomeRead, markSupportRead,
  shareSupportSettlement, supportErrorMessage,
  type SupportAction, type SupportDraft, type SupportOverview, type SupportReport, type SupportSettlementShare, type SupportTicket,
} from './memberSupportApi';
import './member-support.css';

const reportLabels = { MESSAGE: '대화 신고', POST: '게시글 신고', COMMENT: '댓글 신고', MEDIA: '첨부 신고' };
const actionLabels = { HIDE_CONTENT: '내 콘텐츠 숨김', HIDE_GROUP: '내 모임 공개 제한', RESTRICT_ACCOUNT: '내 계정 이용 제한' };
const ticketLabels = { INQUIRY: '문의', REPORT_APPEAL: '신고 결과 이의제기', ACTION_APPEAL: '이용 조치 이의제기' };
const reportStatus = { OPEN: '검토 대기', RESOLVED: '처리 완료', DISMISSED: '기각' };
const time = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' });
type Panel = 'tickets' | 'reports' | 'actions';
type Outcome = { kind: 'REPORT'; row: SupportReport } | { kind: 'ACTION'; row: SupportAction };
type View = { type: 'list' } | { type: 'ticket'; id: string } | { type: 'outcome'; outcome: Outcome }
  | { type: 'compose'; outcome?: Outcome };

function recordTitle(outcome: Outcome) {
  return outcome.kind === 'REPORT' ? reportLabels[outcome.row.kind] : actionLabels[outcome.row.kind];
}

function actionStatus(row: SupportAction) {
  return row.active ? '적용 중' : row.restoredAt ? '해제됨' : '만료됨';
}

function badge(label: string, done: boolean) {
  return <span className="member-support-badge" data-done={done}>{label}</span>;
}

function RecordTime({ value }: { value: string }) {
  return <time dateTime={value}>{time.format(new Date(value))}</time>;
}

function RecordRow({ title, meta, state, unread, onOpen }: {
  title: string; meta: ReactNode; state: ReactNode; unread: boolean; onOpen: () => void;
}) {
  return <li><button type="button" className="member-support-row" onClick={onOpen}>
    <span className="member-support-row__copy"><strong>{title}</strong><span className="member-support-meta">{meta}</span></span>
    <span className="member-support-row__state">{state}{unread && <small>새 소식</small>}</span>
    <ChevronRight size={16} aria-hidden="true" />
  </button></li>;
}

function ErrorLine({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="member-support-error"><p role="alert">{message}</p>
    {retry && <button type="button" onClick={retry}>다시 시도</button>}
  </div>;
}

function SettlementShare({actorId,ticket}:{actorId:string;ticket:SupportTicket}) {
  const [open,setOpen]=useState(false),[loading,setLoading]=useState(false),[changing,setChanging]=useState(false);
  const [details,setDetails]=useState<SupportSettlementShare|null>(null),[choice,setChoice]=useState(''),[agreed,setAgreed]=useState(false);
  const [error,setError]=useState(''),[message,setMessage]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);

  function read() {
    setOpen(true);setLoading(true);setError('');
    request.current?.abort();
    const controller=new AbortController();request.current=controller;
    void loadSupportSettlement(actorId,ticket.id,controller.signal).then(value=>{
      if(!controller.signal.aborted)setDetails(value);
    }).catch(reason=>{if(!controller.signal.aborted)setError(supportErrorMessage(reason,'공유 가능한 정산을 불러오지 못했어요.'));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  }

  function save(event?:FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if(!details||changing||loading)return;
    const selected=choice ? details.items[Number(choice)-1] : undefined;
    const input=details.scope?{revoke:true as const}:selected&&agreed?{groupId:selected.groupId,appointmentId:selected.appointmentId}:null;
    if(!input)return;
    setError('');setMessage('');setChanging(true);
    request.current?.abort();
    const controller=new AbortController();request.current=controller;
    void shareSupportSettlement(actorId,ticket.id,input,controller.signal).then(value=>{
      if(!controller.signal.aborted){setDetails(value);setMessage('revoke' in input?'정산 공유를 해제했어요.':'정산 요약을 문의에 연결했어요.');}
    }).catch(reason=>{if(!controller.signal.aborted)setError(supportErrorMessage(reason,'정산 공유 상태를 변경하지 못했어요.'));})
      .finally(()=>{if(!controller.signal.aborted)setChanging(false);});
  }

  return <section className="member-support-answer member-support-settlement" aria-label="문의 정산 공유">
    <h3>문의에 연결한 정산</h3>
    {!open?<button type="button" className="member-support-more" onClick={read}>정산 공유 상태 보기</button>:
      loading?<p className="member-support-meta" role="status">정산 내역을 불러오는 중…</p>:null}
    {error&&<ErrorLine message={error} retry={read}/>}
    {message&&<p className="member-support-meta" role="status">{message}</p>}
    {details?.scope&&(details.scope.revokedAt?<p>공유를 해제했어요.</p>:<>
      <p>{details.scope.available ? [details.scope.groupName,details.scope.appointmentName || '모임 정산'].filter(Boolean).join(' · ') : '현재 열 수 없는 정산이에요.'}</p>
      <button type="button" className="member-support-more" disabled={changing} onClick={()=>save()}>{changing?'공유 상태 저장 중…':'정산 공유 해제'}</button>
    </>)}
    {details&&!details.scope&&(details.items.length?<form className="member-support-settlement-form" onSubmit={save}>
      <label>공유할 정산<select value={choice} onChange={event=>{setChoice(event.target.value);setAgreed(false);}} required disabled={changing}>
        <option value="">모임이나 약속을 선택해 주세요</option>
        {details.items.map((item,index)=><option key={`${item.groupId}:${item.appointmentId??''}`} value={String(index+1)}>{item.groupName} · {item.appointmentName || '모임 정산'}</option>)}
      </select></label>
      <label className="member-support-consent"><input type="checkbox" checked={agreed} onChange={event=>setAgreed(event.target.checked)} required disabled={changing}/>
        이 문의를 처리하는 운영팀과 정산 합계와 진행 상태를 공유할게요.</label>
      <button type="submit" className="member-support-primary" disabled={!agreed||!choice||changing}>{changing?'연결 중…':'정산 요약 연결'}</button>
    </form>:<p className="member-support-meta">{ticket.status==='OPEN'?'공유할 수 있는 정산 기록이 없어요.':'답변이 완료된 문의에는 새 정산을 연결할 수 없어요.'}</p>)}
  </section>;
}

function TicketDetail({ actorId, id, revision, onRead }: {
  actorId: string; id: string; revision: number; onRead: (id: string) => void;
}) {
  const [ticket, setTicket] = useState<SupportTicket | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setPending(true); setError('');
    void loadSupportTicket(actorId, id, request.signal).then(result => {
      if (request.signal.aborted) return;
      setTicket(result);
      if (result.status === 'ANSWERED' && !result.userReadAt) {
        void markSupportRead(actorId, id, request.signal).then(() => { if (!request.signal.aborted) onRead(id); })
          .catch(() => { /* The server keeps this reply unread if acknowledgement fails. */ });
      }
    }).catch(reason => {
      if (!request.signal.aborted) { setTicket(null); setError(supportErrorMessage(reason, '문의 내용을 불러오지 못했어요.')); }
    }).finally(() => { if (!request.signal.aborted) setPending(false); });
    return () => request.abort();
  }, [actorId, id, onRead, revision, retry]);

  if (error) return <ErrorLine message={error} retry={() => setRetry(value => value + 1)} />;
  if (!ticket) return <p className="member-support-loading" role="status">문의 내용을 불러오는 중…</p>;
  return <article className="member-support-detail" aria-busy={pending}>
    <div className="member-support-context"><span>{ticketLabels[ticket.kind]}</span>{badge(ticket.status === 'OPEN' ? '접수 완료' : '답변 완료', ticket.status === 'ANSWERED')}</div>
    <h2>{ticket.title}</h2>
    <div className="member-support-meta">접수 <RecordTime value={ticket.createdAt} /></div>
    <p className="member-support-text">{ticket.body}</p>
    <section className="member-support-answer" aria-labelledby="support-answer-title">
      <h3 id="support-answer-title">운영팀 답변</h3>
      {ticket.reply ? <><p className="member-support-text">{ticket.reply}</p>{ticket.answeredAt && <div className="member-support-meta"><RecordTime value={ticket.answeredAt} /></div>}</>
        : <p className="member-support-meta">아직 등록된 답변이 없어요.</p>}
    </section>
    {ticket.kind==='INQUIRY'&&<SettlementShare key={ticket.id} actorId={actorId} ticket={ticket}/>}
  </article>;
}

function OutcomeDetail({ actorId, outcome, onRead, onAppeal, onTicket }: {
  actorId: string; outcome: Outcome; onRead: (kind: Outcome['kind'], id: string, revision: string) => void;
  onAppeal: () => void; onTicket: (id: string) => void;
}) {
  const { kind, row } = outcome;
  const { id: key, unread, revision } = row;
  useEffect(() => {
    if (!unread || !revision) return;
    const request = new AbortController();
    void markSupportOutcomeRead(actorId, kind, key, revision, request.signal).then(() => { if (!request.signal.aborted) onRead(kind, key, revision); })
      .catch(() => { /* The server keeps a result unread if acknowledgement fails. */ });
    return () => request.abort();
  }, [actorId, kind, key, revision, unread, onRead]);

  const isReport = kind === 'REPORT';
  const state = isReport ? reportStatus[row.status] : actionStatus(row);
  const canAppeal = isReport ? row.status !== 'OPEN' : row.active;
  return <article className="member-support-detail">
    <div className="member-support-context"><span>{row.groupName || (isReport ? '내가 보낸 신고' : '내 이용 조치')}</span>{badge(state, isReport ? row.status !== 'OPEN' : !row.active)}</div>
    <h2>{recordTitle(outcome)}</h2>
    <dl className="member-support-facts">
      {isReport && <div><dt>신고 사유</dt><dd>{row.reason}</dd></div>}
      <div><dt>{isReport ? '접수 시각' : '적용 시각'}</dt><dd><RecordTime value={row.createdAt} /></dd></div>
      {isReport && row.reviewedAt && <div><dt>처리 시각</dt><dd><RecordTime value={row.reviewedAt} /></dd></div>}
      {!isReport && row.expiresAt && <div><dt>만료 예정</dt><dd><RecordTime value={row.expiresAt} /></dd></div>}
      {!isReport && row.restoredAt && <div><dt>해제 시각</dt><dd><RecordTime value={row.restoredAt} /></dd></div>}
    </dl>
    {row.appealId ? <button type="button" className="member-support-primary" onClick={() => onTicket(row.appealId!)}>접수한 이의제기 보기</button>
      : canAppeal && <button type="button" className="member-support-primary" onClick={onAppeal}>이의제기하기</button>}
  </article>;
}

function Compose({ actorId, outcome, onSaved, onCancel }: {
  actorId: string; outcome?: Outcome; onSaved: (value: SupportTicket) => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef<AbortController | null>(null);
  const lastRequest = useRef<{ fingerprint: string; id: string } | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !title.trim() || !body.trim()) return;
    const kind = !outcome ? 'INQUIRY' : outcome.kind === 'REPORT' ? 'REPORT_APPEAL' : 'ACTION_APPEAL';
    const fields = { kind, title: title.trim(), body: body.trim(), ...(outcome?.kind === 'REPORT' ? { reportId: outcome.row.id }
      : outcome?.kind === 'ACTION' ? { actionId: outcome.row.id } : {}) } satisfies Omit<SupportDraft, 'requestId'>;
    const fingerprint = JSON.stringify(fields);
    if (lastRequest.current?.fingerprint !== fingerprint) lastRequest.current = { fingerprint, id: crypto.randomUUID() };
    const request = new AbortController();
    inFlight.current = request;
    setSending(true); setError('');
    try {
      const result = await createSupportTicket(actorId, { ...fields, requestId: lastRequest.current.id }, request.signal);
      if (!request.signal.aborted) onSaved(result);
    } catch (reason) {
      if (!request.signal.aborted) setError(supportErrorMessage(reason, '접수 결과를 확인하지 못했어요. 작성한 내용으로 다시 시도해 주세요.'));
    } finally {
      if (inFlight.current === request) inFlight.current = null;
      if (!request.signal.aborted) setSending(false);
    }
  }

  return <form className="member-support-form" aria-label={outcome ? '이의제기 작성' : '문의 작성'} onSubmit={event => void submit(event)}>
    {outcome && <div className="member-support-form-context"><strong>{recordTitle(outcome)}</strong><span>이 기록에 대한 재검토 요청을 보냅니다.</span></div>}
    <label>제목<input required type="text" value={title} onChange={event => setTitle(event.target.value)} maxLength={80} disabled={sending} placeholder="어떤 내용인지 짧게 적어 주세요" /></label>
    <label>{outcome ? '이의제기 사유' : '문의 내용'}<textarea required value={body} onChange={event => setBody(event.target.value)} maxLength={2000} rows={6}
      disabled={sending} placeholder={outcome ? '다시 검토했으면 하는 이유를 적어 주세요' : '언제 어떤 문제가 있었는지 적어 주세요'} /></label>
    <p className="member-support-meta">비밀번호나 인증번호는 입력하지 마세요.</p>
    {error && <ErrorLine message={error} />}
    <div className="member-support-form-actions"><button type="button" onClick={onCancel} disabled={sending}>취소</button>
      <button type="submit" className="member-support-primary" disabled={sending || !title.trim() || !body.trim()}>{sending ? '접수 중…' : '접수하기'}</button></div>
  </form>;
}

export default function MemberSupport({ actorId, available, onBack, onLogin }: {
  actorId: string; available: boolean; onBack: () => void; onLogin: () => void;
}) {
  const [panel, setPanel] = useState<Panel>('tickets');
  const [view, setView] = useState<View>({ type: 'list' });
  const [overview, setOverview] = useState<SupportOverview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  const reading = useCallback(() => setRevision(current => current + 1), []);

  const refresh = useCallback(async (cursor?: string) => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setPending(true); setError('');
    try {
      const next = await loadSupport(actorId, current.signal, cursor);
      if (current.signal.aborted) return;
      setOverview(previous => cursor && previous ? {
        ...previous, ...next, tickets: [...new Map([...previous.tickets, ...next.tickets].map(ticket => [ticket.id, ticket])).values()],
      } : next);
    } catch (reason) {
      if (!current.signal.aborted) setError(supportErrorMessage(reason, '고객지원 기록을 불러오지 못했어요.'));
    } finally {
      if (request.current === current) request.current = null;
      if (!current.signal.aborted) setPending(false);
    }
  }, [actorId]);

  useEffect(() => {
    if (!actorId || !available) return;
    void refresh();
    return () => request.current?.abort();
  }, [actorId, available, refresh, revision]);
  useEffect(() => {
    if (!actorId || !available) return;
    const onVisible = () => { if (document.visibilityState === 'visible') reading(); };
    window.addEventListener('moimin-support-updated', reading);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.removeEventListener('moimin-support-updated', reading); document.removeEventListener('visibilitychange', onVisible); };
  }, [actorId, available, reading]);

  const updateReadTicket = useCallback((id: string) => setOverview(previous => {
    if (!previous?.tickets.some(row => row.id === id && row.status === 'ANSWERED' && !row.userReadAt)) return previous;
    return { ...previous, unreadCount: Math.max(0, previous.unreadCount - 1), tickets: previous.tickets.map(row => row.id === id ? { ...row, userReadAt: new Date().toISOString() } : row) };
  }), []);
  const updateReadOutcome = useCallback((kind: Outcome['kind'], id: string, revision: string) => {
    setOverview(previous => {
      if (!previous || !(kind === 'REPORT' ? previous.reports : previous.actions).some(row => row.id === id && row.revision === revision && row.unread)) return previous;
      return { ...previous, unreadCount: Math.max(0, previous.unreadCount - 1), ...(kind === 'REPORT'
        ? { reports: previous.reports.map(row => row.id === id && row.revision === revision ? { ...row, unread: false } : row) }
        : { actions: previous.actions.map(row => row.id === id && row.revision === revision ? { ...row, unread: false } : row) }) };
    });
    setView(previous => {
      if (previous.type !== 'outcome' || previous.outcome.kind !== kind || previous.outcome.row.id !== id || previous.outcome.row.revision !== revision) return previous;
      const current = previous.outcome;
      return { type: 'outcome', outcome: current.kind === 'REPORT' ? { kind: 'REPORT', row: { ...current.row, unread: false } }
        : { kind: 'ACTION', row: { ...current.row, unread: false } } };
    });
  }, []);

  const openTicket = (id: string) => setView({ type: 'ticket', id });
  const back = () => {
    if (view.type === 'list') onBack();
    else if (view.type === 'compose' && view.outcome) setView({ type: 'outcome', outcome: view.outcome });
    else setView({ type: 'list' });
  };
  const title = view.type === 'list' ? '고객지원' : view.type === 'ticket' ? '접수 내역' : view.type === 'outcome' ? '처리 내역' : view.outcome ? '이의제기' : '문의하기';
  const shownOutcome = view.type === 'outcome' ? view.outcome : null;
  const currentOutcome: Outcome | null = !shownOutcome ? null : shownOutcome.kind === 'REPORT'
    ? { kind: 'REPORT', row: overview?.reports.find(row => row.id === shownOutcome.row.id) || shownOutcome.row }
    : { kind: 'ACTION', row: overview?.actions.find(row => row.id === shownOutcome.row.id) || shownOutcome.row };
  const tabs = [
    { id: 'tickets', label: '문의·이의제기' }, { id: 'reports', label: '신고 결과' }, { id: 'actions', label: '이용 조치' },
  ].map(item => ({ ...item, panelId: 'member-support-records' }));

  return <>
    <ScreenHeader title={title} variant="detail" leading={<button type="button" aria-label="뒤로" onClick={back}><ArrowLeft size={20} /></button>}
      actions={actorId && available && view.type === 'list' ? <button type="button" aria-label="고객지원 새로고침" onClick={reading} disabled={pending}><RefreshCw size={18} /></button> : undefined} />
    {!available ? <div className="group-site-guest"><h2>현재 연결에서 고객지원을 열 수 없어요.</h2></div>
      : !actorId ? <div className="group-site-guest"><h2>로그인 후 고객지원을 이용해 주세요.</h2><button type="button" className="tg-primary" onClick={onLogin}>로그인</button></div>
      : <div className="member-support">
        {view.type === 'ticket' && <TicketDetail key={view.id} actorId={actorId} id={view.id} revision={revision} onRead={updateReadTicket} />}
        {currentOutcome && <OutcomeDetail actorId={actorId} outcome={currentOutcome} onRead={updateReadOutcome}
          onAppeal={() => setView({ type: 'compose', outcome: currentOutcome })} onTicket={openTicket} />}
        {view.type === 'compose' && <Compose actorId={actorId} outcome={view.outcome} onCancel={back} onSaved={ticket => { setPanel('tickets'); openTicket(ticket.id); reading(); }} />}
        {view.type === 'list' && <>
          <ScreenTabs label="고객지원 내역" items={tabs} value={panel} idPrefix="support-tab" onChange={next => setPanel(next as Panel)} className="member-support-tabs" />
          <section id="member-support-records" role="tabpanel" aria-labelledby={'support-tab-' + panel} aria-busy={pending}>
            {panel === 'tickets' && <button type="button" className="member-support-primary member-support-new" onClick={() => setView({ type: 'compose' })}><Plus size={17} />문의하기</button>}
            {overview && overview.unreadCount > 0 && <p className="member-support-notice" role="status">새 소식 {overview.unreadCount}건</p>}
            {error && <ErrorLine message={error} retry={reading} />}
            {pending && !overview && <p className="member-support-loading" role="status">고객지원 기록을 불러오는 중…</p>}
            {overview && panel === 'tickets' && (overview.tickets.length > 0 ? <ul className="member-support-list">{overview.tickets.map(row =>
              <RecordRow key={row.id} title={row.title} meta={<><span>{ticketLabels[row.kind]}</span><RecordTime value={row.createdAt} /></>}
                state={badge(row.status === 'OPEN' ? '접수 완료' : '답변 완료', row.status === 'ANSWERED')} unread={row.status === 'ANSWERED' && !row.userReadAt} onOpen={() => openTicket(row.id)} />)}</ul>
              : <p className="member-support-empty">접수한 문의나 이의제기가 없어요.</p>)}
            {overview && panel === 'reports' && (overview.reports.length > 0 ? <ul className="member-support-list">{overview.reports.map(row =>
              <RecordRow key={row.id} title={reportLabels[row.kind]} meta={<><span>{row.groupName || row.reason}</span><RecordTime value={row.createdAt} /></>}
                state={badge(reportStatus[row.status], row.status !== 'OPEN')} unread={row.unread} onOpen={() => setView({ type: 'outcome', outcome: { kind: 'REPORT', row } })} />)}</ul>
              : <p className="member-support-empty">접수한 신고가 없어요.</p>)}
            {overview && panel === 'actions' && (overview.actions.length > 0 ? <ul className="member-support-list">{overview.actions.map(row =>
              <RecordRow key={row.id} title={actionLabels[row.kind]} meta={<>{row.groupName && <span>{row.groupName}</span>}<RecordTime value={row.createdAt} /></>}
                state={badge(actionStatus(row), !row.active)} unread={row.unread} onOpen={() => setView({ type: 'outcome', outcome: { kind: 'ACTION', row } })} />)}</ul>
              : <p className="member-support-empty">내 계정·콘텐츠·모임에 적용된 운영 조치가 없어요.</p>)}
            {overview?.nextCursor && panel === 'tickets' && <button type="button" className="member-support-more" disabled={pending}
              onClick={() => void refresh(overview.nextCursor!)}>{pending ? '불러오는 중…' : '이전 내역 더 보기'}</button>}
          </section>
        </>}
      </div>}
  </>;
}
