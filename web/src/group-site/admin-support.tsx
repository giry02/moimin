import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, LifeBuoy, RefreshCw } from 'lucide-react';
import { requestJson, ServiceError } from '../serviceRequest';
import {
  adminPost, decodeSupportDetail, formatCount, formatDate, getSupportQueue, invalidResponse, operationError,
  supportKindLabel, supportReplyLimit, type Operator, type SupportKind, type SupportStatus, type SupportSummary, type SupportTicket,
} from './admin-api';
import { Busy } from './admin-operations';

type KindFilter = SupportKind | 'ALL';
type Queue = { items: SupportSummary[]; nextCursor: string | null; counts: Record<SupportStatus, number> | null };
const emptyQueue: Queue = { items: [], nextCursor: null, counts: null };
const states = ['OPEN', 'ANSWERED'] as const;
const kinds = ['ALL', 'INQUIRY', 'REPORT_APPEAL', 'ACTION_APPEAL'] as const;
const statusLabel: Record<SupportStatus, string> = { OPEN: '답변 대기', ANSWERED: '답변 완료' };
const supportPath = '/api/admin/support';

function startRequest(slot: { current: AbortController | null }) {
  slot.current?.abort();
  const request = new AbortController();
  slot.current = request;
  return request;
}

export function SupportInbox({ operator, checkAccess, onOpenReport, onOpenSettlement }: {
  operator: Operator; checkAccess: (error: unknown) => boolean; onOpenReport: (id: string) => void;
  onOpenSettlement?: (id:string) => void;
}) {
  const allowedKinds = kinds.filter(kind => operator.role === 'OWNER'
    || (operator.role === 'SUPPORT' ? kind === 'INQUIRY' : kind !== 'INQUIRY'));
  const [kind, setKind] = useState<KindFilter>(allowedKinds[0]);
  const [status, setStatus] = useState<SupportStatus>('OPEN');
  const [queue, setQueue] = useState(emptyQueue);
  const [listBusy, setListBusy] = useState(true);
  const [listError, setListError] = useState('');
  const [selected, setSelected] = useState<{ id: string; ticket?: SupportTicket; error?: string } | null>(null);
  const [reply, setReply] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const replyRequest = useRef<AbortController | null>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const details = useRef<HTMLElement>(null);

  const loadQueue = useCallback(async (cursor?: string) => {
    const request = startRequest(listRequest);
    setListBusy(true);
    setListError('');
    try {
      const result = await getSupportQueue(kind, status, cursor, request.signal);
      if (request.signal.aborted) return;
      setQueue(current => {
        if (!cursor) return result;
        const known = new Set(current.items.map(item => item.id));
        return { ...result, items: [...current.items, ...result.items.filter(item => !known.has(item.id))] };
      });
    } catch (error) {
      if (!request.signal.aborted && !checkAccess(error)) setListError(operationError(error, '문의 목록을 불러오지 못했습니다.'));
    } finally {
      if (listRequest.current === request) { listRequest.current = null; setListBusy(false); }
    }
  }, [checkAccess, kind, status]);

  const loadDetail = useCallback(async (id: string) => {
    const request = startRequest(detailRequest);
    setSelected({ id });
    try {
      const result = decodeSupportDetail(await requestJson(`${supportPath}/${encodeURIComponent(id)}`, { signal: request.signal }), id);
      if (request.signal.aborted) return;
      setSelected({ id, ticket: result });
      if (result.status === 'ANSWERED') setReply('');
    } catch (error) {
      if (!request.signal.aborted && !checkAccess(error)) setSelected({ id, error: operationError(error,
        error instanceof ServiceError && error.status === 404 ? '문의를 찾을 수 없습니다.' : '문의 상세를 불러오지 못했습니다.') });
    } finally {
      if (detailRequest.current === request) detailRequest.current = null;
    }
  }, [checkAccess]);

  useEffect(() => {
    void loadQueue();
    return () => { listRequest.current?.abort(); listRequest.current = null; };
  }, [loadQueue]);

  useEffect(() => {
    return () => {
      detailRequest.current?.abort(); detailRequest.current = null;
      replyRequest.current?.abort(); replyRequest.current = null;
    };
  }, []);

  function closeDetail() {
    detailRequest.current?.abort();
    detailRequest.current = null;
    setSelected(null); setReply(''); setNotice(null);
  }

  function select(next: SupportSummary) {
    if (replyRequest.current || selected?.id === next.id) return;
    closeDetail();
    void loadDetail(next.id);
    details.current?.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 760px)').matches) details.current?.scrollIntoView({ block: 'start' });
  }

  function changeKind(next: KindFilter) {
    if (next === kind || replyRequest.current || !allowedKinds.includes(next)) return;
    closeDetail(); setQueue(emptyQueue); setListBusy(true); setKind(next);
  }

  function changeStatus(next: SupportStatus) {
    if (next === status || replyRequest.current) return;
    closeDetail(); setQueue(current => ({ ...emptyQueue, counts: current.counts })); setListBusy(true); setStatus(next);
  }

  function refresh() {
    if (replyRequest.current) return;
    void loadQueue();
    if (selected) void loadDetail(selected.id);
  }

  async function submitReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = reply.trim();
    const id = selected?.id;
    if (replyRequest.current || !id || selected.ticket?.status !== 'OPEN' || selected.ticket.requester.id === operator.id
      || !response || response.length > supportReplyLimit) return;
    const request = startRequest(replyRequest);
    setSaving(true); setNotice(null);
    try {
      const result = decodeSupportDetail(await adminPost(`${supportPath}/${encodeURIComponent(id)}`, { reply: response }, request.signal), id);
      if (request.signal.aborted) return;
      if (result.status !== 'ANSWERED') return invalidResponse();
      setSelected({ id, ticket: result }); setReply('');
      setNotice({ text: '답변을 등록했습니다.', error: false });
      void loadQueue();
    } catch (error) {
      if (request.signal.aborted || checkAccess(error)) return;
      if (error instanceof ServiceError && error.status === 409) {
        setNotice({ text: '이미 답변이 등록되었습니다. 처리 내역을 확인해 주세요.', error: true });
        void loadQueue(); void loadDetail(id);
      } else setNotice({ text: operationError(error, '답변을 등록하지 못했습니다. 현재 상태를 확인하고 다시 시도해 주세요.'), error: true });
    } finally {
      if (replyRequest.current === request) { replyRequest.current = null; setSaving(false); }
    }
  }

  const ticket = selected?.ticket;
  return <>
    <div className="admin-support-filters">
      <nav className="admin-status-nav admin-support-status" aria-label="문의 상태">
        {states.map(item => <button key={item} type="button" className="admin-status-button" aria-pressed={status === item} disabled={saving} onClick={() => changeStatus(item)}>
          <span>{statusLabel[item]}</span>{queue.counts && <span className="admin-count">{formatCount.format(queue.counts[item])}</span>}
        </button>)}
      </nav>
      {allowedKinds.length > 1 && <label className="admin-support-category">유형 <select value={kind} disabled={saving} onChange={event => changeKind(event.target.value as KindFilter)}>
        {allowedKinds.map(item => <option key={item} value={item}>{item === 'ALL' ? '전체 유형' : supportKindLabel[item]}</option>)}
      </select></label>}
    </div>
    {/* Ticket list beside the case and reply, informed by Zammad · Landing page (2026-10-11)
        and Interfere · Website (2026-10-11), using the existing Moimin admin shell. */}
    <div className="admin-workspace">
      <section className="admin-queue" aria-labelledby="admin-support-queue-title" aria-busy={listBusy}>
        <div className="admin-queue-heading"><h2 id="admin-support-queue-title" ref={listTitle} tabIndex={-1}>{statusLabel[status]}</h2>
          <button className="admin-button admin-icon-button" type="button" aria-label="문의 목록 새로고침" disabled={listBusy || saving} onClick={refresh}><RefreshCw size={17} aria-hidden="true" /></button>
        </div>
        {listBusy && !queue.items.length && <div className="admin-queue-state"><Busy>문의 목록을 불러오는 중</Busy></div>}
        {listError && <div className="admin-queue-state"><p className="admin-error" role="alert">{listError}</p><button className="admin-button" type="button" onClick={() => void loadQueue()}>다시 불러오기</button></div>}
        {!listBusy && !listError && !queue.items.length && <p className="admin-queue-state admin-muted">{status === 'OPEN' ? '답변 대기 중인 문의가 없습니다.' : '답변 완료된 문의가 없습니다.'}</p>}
        {queue.items.length > 0 && <ul className="admin-report-list">
          {queue.items.map(item => <li key={item.id}><button className="admin-report-row" type="button" aria-current={selected?.id === item.id || undefined} disabled={saving} onClick={() => select(item)}>
            <span><span className="admin-row-meta"><span>{supportKindLabel[item.kind]}</span><time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time></span>
              <strong>{item.title}</strong><span className="admin-row-reason">{item.requester.displayName || '이름 없음'}</span></span>
            <ChevronRight size={17} aria-hidden="true" />
          </button></li>)}
        </ul>}
        {queue.nextCursor && !listError && <div className="admin-load-more"><button type="button" className="admin-button" disabled={listBusy || saving}
          onClick={() => void loadQueue(queue.nextCursor!)}>{listBusy ? '불러오는 중' : '더 보기'}</button></div>}
      </section>
      <section className="admin-detail admin-support-detail" ref={details} tabIndex={-1} aria-label="문의 상세" aria-busy={Boolean(selected && !selected.ticket && !selected.error) || saving}>
        {!selected ? <div className="admin-detail-empty"><LifeBuoy size={25} aria-hidden="true" /><h2>문의 상세</h2><p>목록에서 문의를 선택해 주세요.</p></div>
          : <div className="admin-detail-content">
            <button className="admin-back admin-button" type="button" disabled={saving} onClick={() => {
              closeDetail(); listTitle.current?.focus({ preventScroll: true }); listTitle.current?.scrollIntoView({ block: 'start' });
            }}><ArrowLeft size={16} aria-hidden="true" />목록으로</button>
            {selected.error && <><p className="admin-error" role="alert">{selected.error}</p><button className="admin-button" type="button" onClick={() => void loadDetail(selected.id)}>다시 불러오기</button></>}
            {!ticket && !selected.error && <Busy>문의 상세를 불러오는 중</Busy>}
            {ticket && <>
              <div className="admin-detail-heading"><h2>{ticket.title}</h2><span className="admin-state" data-status={ticket.status === 'OPEN' ? 'OPEN' : 'RESOLVED'}>{statusLabel[ticket.status]}</span></div>
              <dl className="admin-metadata">
                <div><dt>유형</dt><dd>{supportKindLabel[ticket.kind]}</dd></div>
                <div><dt>요청한 회원</dt><dd>{ticket.requester.displayName || '이름 없음'}</dd></div>
                <div><dt>접수 시각</dt><dd><time dateTime={ticket.createdAt}>{formatDate(ticket.createdAt)}</time></dd></div>
                <div><dt>문의 ID</dt><dd className="admin-id">{ticket.id}</dd></div>
                {ticket.reportId && <div><dt>연결된 신고 ID</dt><dd className="admin-id">{ticket.reportId}</dd></div>}
                {ticket.actionId && <div><dt>연결된 조치 ID</dt><dd className="admin-id">{ticket.actionId}</dd></div>}
              </dl>
              {ticket.reportId && operator.role !== 'SUPPORT' && <div className="admin-support-related"><button type="button" className="admin-button" disabled={saving}
                onClick={() => onOpenReport(ticket.reportId!)}>연결된 신고 보기 <ChevronRight size={16} aria-hidden="true" /></button></div>}
              {ticket.kind==='INQUIRY'&&ticket.requester.id!==operator.id&&onOpenSettlement&&<div className="admin-support-related">
                <button type="button" className="admin-button" disabled={saving} onClick={()=>onOpenSettlement(ticket.id)}>
                  정산 공유 확인 <ChevronRight size={16} aria-hidden="true" />
                </button>
              </div>}
              <section className="admin-detail-section"><h3>접수 내용</h3><div className="admin-preview"><p className="admin-prewrap">{ticket.body}</p></div></section>
              {notice && <p className="admin-feedback admin-support-feedback" data-error={notice.error} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
              {ticket.status === 'OPEN' && ticket.requester.id === operator.id && <section className="admin-detail-section">
                <h3>직접 접수한 문의</h3><p className="admin-muted">다른 운영자가 답변할 수 있습니다.</p>
              </section>}
              {ticket.status === 'OPEN' && ticket.requester.id !== operator.id && <form className="admin-review admin-detail-section" aria-label="문의 답변 등록" onSubmit={event => void submitReply(event)}>
                <h3>답변 등록</h3><p className="admin-muted" id="admin-support-reply-help">답변은 요청한 회원의 문의함에 표시됩니다.</p>
                <label htmlFor="admin-support-reply">회원에게 보낼 답변</label>
                <textarea id="admin-support-reply" value={reply} required maxLength={supportReplyLimit} rows={5} onChange={event => setReply(event.target.value)} disabled={saving}
                  aria-describedby="admin-support-reply-help admin-support-reply-count" />
                <p className="admin-note-count" id="admin-support-reply-count">{formatCount.format(reply.length)} / {formatCount.format(supportReplyLimit)}자</p>
                <div className="admin-review-actions"><button type="submit" className="admin-button admin-primary" disabled={saving || !reply.trim()}>{saving ? '등록 중' : '답변 등록'}</button></div>
              </form>}
              {ticket.status === 'ANSWERED' && <section className="admin-detail-section"><h3>등록한 답변</h3>
                {ticket.answeredAt && <p className="admin-muted"><time dateTime={ticket.answeredAt}>{formatDate(ticket.answeredAt)}</time></p>}
                <p className="admin-prewrap">{ticket.reply}</p>
              </section>}
            </>}
          </div>}
      </section>
    </div>
  </>;
}
