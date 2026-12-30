import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowLeft, ChevronRight, Flag, History, KeyRound, LayoutDashboard, LifeBuoy, LogOut, MapPin, RefreshCw, Shield, Store, UserRound, Users } from 'lucide-react';
import { isRecord, requestJson, ServiceError } from '../serviceRequest';
import { adminPost as post, decodeAction, decodeAssignee, formatCount, formatDate, getOperator, invalidResponse, noteLimit, operationError, roleLabel, type Assignee, type CaseAction, type Operator, type View } from './admin-api';
import { ActionPanel, AuditLog, Busy, Directory, OperationsHome, Operators, ReportAssignment } from './admin-operations';
import { SupportInbox } from './admin-support';
import { AdminSecurity } from './admin-security';
import { CatalogDesk } from './admin-catalog';
import { CommerceDesk } from './admin-commerce';
import { OperatorWorkbench } from './admin-workbench';
import { ChatAlertBanner, ChatContext, chatRiskLabel, decodeChatContext, isChatRisk, useChatAlerts, type ChatContextData, type ChatRisk } from './admin-chat-moderation';
import { reportIdFromHash } from './admin-report-link';
import './admin.css';

const statuses = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;
type Status = typeof statuses[number];
type Decision = Exclude<Status, 'OPEN'>;
type Counts = Record<Status, number>;
type Gate = 'checking' | 'signedOut' | 'denied' | 'ready' | 'error' | 'security';
type Desk = 'reportGroups' | 'diagnostics' | 'settlement';
type ReportSource = '' | 'AUTOMATIC_CHAT';
type Report = {
  id: string; groupId: string; groupName: string; kind: string; targetId: string;
  reason: string; createdAt: string; status: Status; reviewedAt: string | null;
  riskLevel: ChatRisk | null; relatedCount: number;
};
type ReportDetail = {
  report: Report;
  chatContext: ChatContextData | null;
  target: { available: boolean; title: string; body: string; account: { id: string; displayName: string } | null };
  review: { note: string; reviewedAt: string } | null;
  actions: CaseAction[];
  assignee: Assignee | null;
  assignees: Assignee[];
};
type Queue = {
  items: Report[]; counts: Counts | null; nextCursor: string | null;
  loading: boolean; appending: boolean; error: string;
};
type Selection = { id: string; data: ReportDetail | null; loading: boolean; error: string };
const emptyQueue: Queue = { items: [], counts: null, nextCursor: null, loading: false, appending: false, error: '' };
const statusLabel: Record<Status, string> = { OPEN: '검토 대기', RESOLVED: '처리 완료', DISMISSED: '기각' };
const kindLabel: Record<string, string> = { MESSAGE: '대화', POST: '게시글', COMMENT: '댓글', MEDIA: '첨부 자료' };
const reportPath = '/api/admin/reports';
const homePath = import.meta.env.BASE_URL;
const views = [
  { id: 'overview', title: '운영 홈', Icon: LayoutDashboard },
  { id: 'reports', title: '신고 관리', Icon: Flag },
  { id: 'support', title: '문의·이의제기', Icon: LifeBuoy },
  { id: 'members', title: '회원 관리', Icon: UserRound },
  { id: 'groups', title: '모임 관리', Icon: Users },
  { id: 'catalog', title: '장소·후기', Icon: MapPin },
  { id: 'workbench', title: '운영 점검', Icon: Activity },
  { id: 'commerce', title: '사업 운영', Icon: Store },
  { id: 'operators', title: '운영자 권한', Icon: Shield },
  { id: 'audit', title: '감사 기록', Icon: History },
  { id: 'security', title: '보안 설정', Icon: KeyRound },
] as const;

function decodeReport(value: unknown): Report {
  if (!isRecord(value)) return invalidResponse();
  const { id, groupId, groupName, kind, targetId, reason, createdAt, status, reviewedAt, source, riskLevel, relatedCount } = value;
  if (typeof id !== 'string' || !id || typeof groupId !== 'string' || typeof groupName !== 'string'
    || typeof kind !== 'string' || typeof targetId !== 'string' || typeof reason !== 'string'
    || typeof createdAt !== 'string' || !statuses.includes(status as Status)
    || !(reviewedAt === null || typeof reviewedAt === 'string')) return invalidResponse();
  if (source === 'AUTOMATIC_CHAT' && !isChatRisk(riskLevel)) return invalidResponse();
  return { id, groupId, groupName, kind, targetId, reason, createdAt, status: status as Status, reviewedAt,
    riskLevel: source === 'AUTOMATIC_CHAT' && isChatRisk(riskLevel) ? riskLevel : null,
    relatedCount: typeof relatedCount === 'number' && Number.isSafeInteger(relatedCount) && relatedCount > 0 ? relatedCount : 0 };
}

function decodeQueue(value: unknown, status: Status) {
  if (!isRecord(value) || !isRecord(value.operator) || typeof value.operator.displayName !== 'string'
    || !isRecord(value.counts) || !Array.isArray(value.items) || !(value.nextCursor === null || typeof value.nextCursor === 'string')) {
    return invalidResponse();
  }
  const counts = {} as Counts;
  for (const key of statuses) {
    const count = value.counts[key];
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return invalidResponse();
    counts[key] = count;
  }
  const items = value.items.map(decodeReport);
  if (items.some(item => item.status !== status)) return invalidResponse();
  return { counts, items, nextCursor: value.nextCursor };
}

function decodeDetail(value: unknown, id: string): ReportDetail {
  if (!isRecord(value) || !isRecord(value.target) || !isRecord(value.report)) return invalidResponse();
  const report = decodeReport(value.report);
  const { available, title, body, account } = value.target;
  if (report.id !== id || typeof available !== 'boolean' || typeof title !== 'string' || typeof body !== 'string') {
    return invalidResponse();
  }
  if (!(account === null || account === undefined || (isRecord(account) && typeof account.id === 'string' && typeof account.displayName === 'string'))) return invalidResponse();
  let review: ReportDetail['review'] = null;
  if (value.review !== null) {
    if (!isRecord(value.review) || typeof value.review.note !== 'string' || typeof value.review.reviewedAt !== 'string') {
      return invalidResponse();
    }
    review = { note: value.review.note, reviewedAt: value.review.reviewedAt };
  }
  if (!Array.isArray(value.actions)) return invalidResponse();
  const assignee = value.assignee == null ? null : decodeAssignee(value.assignee);
  const assignees = Array.isArray(value.assignees) ? value.assignees.map(decodeAssignee) : [];
  return { report, chatContext: decodeChatContext(value.report.chatContext),
    target: { available, title, body, account: account ? { id: String(account.id), displayName: String(account.displayName) } : null },
    review, actions: value.actions.map(decodeAction), assignee, assignees };
}

function replaceRequest(ref: { current: AbortController | null }) {
  ref.current?.abort();
  const request = new AbortController();
  ref.current = request;
  return request;
}

function Brand() {
  return <div className="admin-brand"><span className="admin-brand-icon"><Flag aria-hidden="true" size={18} /></span><span>스팟인모임 <small>관리자</small></span></div>;
}

function AccessScreen({ gate, busy, error, login, retry }: {
  gate: Gate; busy: boolean; error: string; login: (email: string, password: string) => void; retry: () => void;
}) {
  const [changeAccount, setChangeAccount] = useState(false);
  const showForm = gate === 'signedOut' || (gate === 'denied' && changeAccount);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    const email = String(body.get('email') ?? '').trim();
    const password = String(body.get('password') ?? '');
    const passwordInput = form.elements.namedItem('password');
    if (passwordInput instanceof HTMLInputElement) passwordInput.value = '';
    if (email && password) login(email, password);
  }
  return <main className="admin-gate" aria-labelledby="admin-gate-title">
    <div className="admin-gate-panel">
      <Brand />
      <h1 id="admin-gate-title">{gate === 'denied' ? '관리자 권한이 필요합니다' : '운영 관리자'}</h1>
      {gate === 'checking' && <Busy>관리자 권한을 확인하는 중</Busy>}
      {gate === 'error' && <><p>관리자 권한을 확인하지 못했습니다.</p><button type="button" className="admin-button admin-primary" onClick={retry}>다시 확인</button></>}
      {gate === 'denied' && <p>운영 권한이 부여된 계정으로 접속해 주세요.</p>}
      {gate === 'denied' && !showForm && <button type="button" className="admin-button admin-primary" onClick={() => setChangeAccount(true)}>다른 계정으로 로그인</button>}
      {showForm && <form className="admin-login" onSubmit={submit}>
        {gate === 'signedOut' && <p>관리자 계정으로 로그인해 주세요.</p>}
        <label>이메일<input name="email" type="email" autoComplete="username" autoCapitalize="none" required disabled={busy} /></label>
        <label>비밀번호<input name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>
        {error && <p className="admin-error" role="alert">{error}</p>}
        <button className="admin-button admin-primary" type="submit" disabled={busy}>{busy ? '로그인 확인 중' : '로그인'}</button>
      </form>}
      <a className="admin-return" href={homePath}><ArrowLeft size={15} aria-hidden="true" />모임으로 돌아가기</a>
    </div>
  </main>;
}

function ReportDetails({ selection, note, setNote, submitting, onReview, onRetry, onBack, checkAccess, onAction, operator }: {
  selection: Selection | null; note: string; setNote: (value: string) => void; submitting: Decision | null;
  onReview: (decision: Decision) => void; onRetry: () => void; onBack: () => void;
  checkAccess: (error: unknown) => boolean; onAction: () => void; operator: Operator;
}) {
  if (!selection) return <div className="admin-detail-empty"><Flag size={25} aria-hidden="true" /><h2>신고 상세</h2><p>목록에서 신고를 선택해 주세요.</p></div>;
  const back = <button type="button" className="admin-back admin-button" onClick={onBack} disabled={!!submitting}><ArrowLeft size={16} aria-hidden="true" />목록으로</button>;
  if (selection.loading) return <div className="admin-detail-content">{back}<Busy>신고 상세를 불러오는 중</Busy></div>;
  if (selection.error || !selection.data) return <div className="admin-detail-content">
    {back}
    <h2>신고 상세</h2><p className="admin-error" role="alert">{selection.error || '신고 상세를 불러오지 못했습니다.'}</p>
    <button type="button" className="admin-button" onClick={onRetry}>다시 불러오기</button>
  </div>;
  const { report, chatContext, target, review, actions, assignee, assignees } = selection.data;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const button = (event.nativeEvent as SubmitEvent).submitter;
    if (button instanceof HTMLButtonElement && (button.value === 'RESOLVED' || button.value === 'DISMISSED')) onReview(button.value);
  }
  return <div className="admin-detail-content">
    {back}
    <div className="admin-detail-heading"><h2>신고 상세</h2><span className="admin-state" data-status={report.status}>{statusLabel[report.status]}</span></div>
    <dl className="admin-metadata">
      <div><dt>모임</dt><dd>{report.groupName || '모임 정보 없음'}</dd></div>
      <div><dt>대상 유형</dt><dd>{kindLabel[report.kind] || '기타'}</dd></div>
      <div><dt>접수 시각</dt><dd><time dateTime={report.createdAt}>{formatDate(report.createdAt)}</time></dd></div>
      <div><dt>신고 ID</dt><dd className="admin-id">{report.id}</dd></div>
      {report.riskLevel && <div><dt>접수 유형</dt><dd>자동 감지 · <span className="admin-chat-risk" data-risk={report.riskLevel}>{chatRiskLabel[report.riskLevel]}</span></dd></div>}
    </dl>
    <section className="admin-detail-section" aria-labelledby="admin-reason-title">
      <h3 id="admin-reason-title">{report.riskLevel ? '감지 사유' : '신고 사유'}</h3>
      <p className="admin-prewrap">{report.reason || '등록된 사유 없음'}</p>
      {report.relatedCount > 1 && <p className="admin-chat-room">같은 방의 검토 대기 {formatCount.format(report.relatedCount)}건</p>}
    </section>
    {chatContext && <ChatContext data={chatContext} automatic={!!report.riskLevel} />}
    {!chatContext?.messages.some(message => message.isTarget) && <section className="admin-detail-section" aria-labelledby="admin-target-title">
      <h3 id="admin-target-title">대상 미리보기</h3>
      <div className="admin-preview">
        {target.available ? <>
          {target.title && <strong>{target.title}</strong>}
          {target.body ? <p className="admin-prewrap">{target.body}</p> : <p className="admin-muted">{report.kind === 'MEDIA' ? '첨부 자료의 존재만 확인할 수 있습니다.' : '표시할 텍스트가 없습니다.'}</p>}
        </> : <p className="admin-muted">신고 대상을 현재 확인할 수 없습니다.</p>}
      </div>
    </section>}
    <ReportAssignment reportId={report.id} assignee={assignee} assignees={assignees} editable={report.status === 'OPEN' && !submitting} checkAccess={checkAccess} onChanged={onAction} />
    <ActionPanel actions={actions} options={report.status === 'DISMISSED' ? [] : [
      ...(target.available ? [{ kind: 'HIDE_CONTENT' as const, reportId: report.id }] : []),
      ...(target.account && target.account.id !== operator.id ? [{ kind: 'RESTRICT_ACCOUNT' as const, reportId: report.id, targetId: target.account.id, targetLabel: target.account.displayName }] : []),
    ]} checkAccess={checkAccess} onChanged={onAction} disabled={!!submitting} />
    {report.status === 'OPEN' ? <form className="admin-review admin-detail-section" onSubmit={submit}>
      <h3>신고 처리</h3>
      <p id="admin-review-help" className="admin-muted">판단만 기록할 때 처리 완료 또는 기각을 선택합니다.</p>
      <label htmlFor="admin-review-note">처리 사유</label>
      <textarea id="admin-review-note" rows={4} value={note} onChange={event => setNote(event.target.value)} maxLength={noteLimit}
        required placeholder="처리 또는 기각 판단의 근거를 남겨 주세요." aria-describedby="admin-review-help admin-note-count" disabled={!!submitting} />
      <div className="admin-note-count" id="admin-note-count">{formatCount.format(note.length)} / {formatCount.format(noteLimit)}자</div>
      <div className="admin-review-actions">
        <button type="submit" value="DISMISSED" className="admin-button" disabled={!!submitting || !note.trim()}>{submitting === 'DISMISSED' ? '기각 중' : '기각'}</button>
        <button type="submit" value="RESOLVED" className="admin-button admin-primary" disabled={!!submitting || !note.trim()}>{submitting === 'RESOLVED' ? '기록 중' : '처리 완료'}</button>
      </div>
    </form> : <section className="admin-detail-section" aria-labelledby="admin-review-title">
      <h3 id="admin-review-title">처리 기록</h3>
      {(review?.reviewedAt || report.reviewedAt) && <p className="admin-muted">{formatDate((review?.reviewedAt || report.reviewedAt)!)}</p>}
      <p className="admin-prewrap">{review?.note || '저장된 처리 사유가 없습니다.'}</p>
    </section>}
  </div>;
}

function AdminReports() {
  const [gate, setGate] = useState<Gate>('checking');
  const [status, setStatus] = useState<Status>('OPEN');
  const [source, setSource] = useState<ReportSource>('');
  const [operator, setOperator] = useState<Operator | null>(null);
  const [view, setView] = useState<View>('overview');
  const [desk,setDesk]=useState<Desk>('reportGroups');
  const [settlementTicket,setSettlementTicket]=useState('');
  const [directoryInitial, setDirectoryInitial] = useState({ id: '', query: '' });
  const [queue, setQueue] = useState<Queue>(emptyQueue);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [note, setNote] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [submitting, setSubmitting] = useState<Decision | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const writeRequest = useRef<AbortController | null>(null);
  const authRequest = useRef<AbortController | null>(null);
  const accessRequest = useRef<AbortController | null>(null);
  const openedReportLink = useRef<string | null>(null);
  const details = useRef<HTMLElement>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const pageTitle = useRef<HTMLHeadingElement>(null);
  const directReportId = selection?.id === openedReportLink.current ? selection?.id : undefined;
  const reportLoading = selection?.loading;

  const cancelRequests = useCallback(() => {
    for (const ref of [listRequest, detailRequest, writeRequest, authRequest, accessRequest]) {
      ref.current?.abort();
      ref.current = null;
    }
  }, []);

  const clearSensitive = useCallback(() => {
    cancelRequests();
    openedReportLink.current = null;
    setQueue(emptyQueue); setSelection(null); setNote(''); setOperator(null); setDirectoryInitial({ id: '', query: '' });
    setSubmitting(null); setFeedback(null); setAuthError(''); setAuthBusy(false);
  }, [cancelRequests]);

  const checkAccessError = useCallback((error: unknown) => {
    if (!(error instanceof ServiceError)) return false;
    const protectedByMfa=['OPERATOR_MFA_REQUIRED','OPERATOR_MFA_SETUP_REQUIRED','OPERATOR_MFA_NOT_CONFIGURED'].includes(error.code);
    if(!protectedByMfa&&error.status!==401&&error.status!==403)return false;
    clearSensitive();
    setGate(protectedByMfa?'security':error.status===401?'signedOut':'denied');
    return true;
  }, [clearSensitive]);

  const { alerts, refreshAlerts } = useChatAlerts(gate === 'ready' && !!operator && operator.role !== 'SUPPORT', checkAccessError);

  const loadQueue = useCallback(async (filter: Status, reportSource: ReportSource, cursor?: string) => {
    const request = replaceRequest(listRequest);
    setQueue(current => cursor ? { ...current, appending: true, error: '' }
      : { ...emptyQueue, counts: current.counts, loading: true });
    const params = new URLSearchParams({ status: filter });
    if (reportSource) params.set('source', reportSource);
    if (cursor) params.set('cursor', cursor);
    try {
      const result = decodeQueue(await requestJson(`${reportPath}?${params}`, { signal: request.signal }), filter);
      if (request.signal.aborted) return;
      setQueue(current => {
        const previous = cursor ? current.items : [];
        const ids = new Set(previous.map(item => item.id));
        return { ...emptyQueue, counts: result.counts, items: [...previous, ...result.items.filter(item => !ids.has(item.id))], nextCursor: result.nextCursor };
      });
    } catch (error) {
      if (request.signal.aborted || checkAccessError(error)) return;
      setQueue(current => ({ ...current, loading: false, appending: false, error: operationError(error, '신고 목록을 불러오지 못했습니다.') }));
    } finally {
      if (listRequest.current === request) listRequest.current = null;
    }
  }, [checkAccessError]);

  const loadDetail = useCallback(async (id: string, keep = false) => {
    const request = replaceRequest(detailRequest);
    if (!keep) setNote('');
    setSelection(current => keep && current?.id === id && current.data ? current : { id, data: null, loading: true, error: '' });
    try {
      const data = decodeDetail(await requestJson(`${reportPath}/${encodeURIComponent(id)}`, { signal: request.signal }), id);
      if (!request.signal.aborted) {
        setSelection({ id, data, loading: false, error: '' });
        return data;
      }
    } catch (error) {
      if (request.signal.aborted || checkAccessError(error)) return;
      setSelection({ id, data: null, loading: false, error: operationError(error,
        error instanceof ServiceError && error.status === 404 ? '신고를 찾을 수 없습니다.' : '신고 상세를 불러오지 못했습니다.') });
    } finally {
      if (detailRequest.current === request) detailRequest.current = null;
    }
  }, [checkAccessError]);

  const initialize = useCallback(() => {
    clearSensitive();
    setStatus('OPEN'); setSource(''); setView(reportIdFromHash(window.location.hash) ? 'reports' : 'overview'); setGate('checking');
    const request = replaceRequest(accessRequest);
    void getOperator(request.signal).then(next => {
      if (request.signal.aborted) return;
      setOperator(next); setGate('ready');
    }).catch((error: unknown) => {
      if (!request.signal.aborted && !checkAccessError(error)) setGate('error');
    }).finally(() => { if (accessRequest.current === request) accessRequest.current = null; });
  }, [checkAccessError, clearSensitive]);

  useEffect(() => {
    initialize();
    const hide = () => { document.documentElement.dataset.adminHidden = 'true'; cancelRequests(); };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) flushSync(initialize);
      delete document.documentElement.dataset.adminHidden;
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      cancelRequests();
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      delete document.documentElement.dataset.adminHidden;
    };
  }, [initialize, cancelRequests]);

  useEffect(() => {
    if (gate !== 'ready' || !operator) return;
    const currentOperator = operator;
    async function verifyAccess() {
      if (document.visibilityState !== 'visible' || accessRequest.current || authRequest.current) return;
      const request = replaceRequest(accessRequest);
      try {
        const result = await getOperator(request.signal);
        if (!request.signal.aborted && (result.id !== currentOperator.id || result.role !== currentOperator.role || result.displayName !== currentOperator.displayName)) initialize();
      } catch (error) {
        if (!request.signal.aborted) checkAccessError(error);
      } finally {
        if (accessRequest.current === request) accessRequest.current = null;
      }
    }
    window.addEventListener('focus', verifyAccess);
    document.addEventListener('visibilitychange', verifyAccess);
    return () => {
      window.removeEventListener('focus', verifyAccess);
      document.removeEventListener('visibilitychange', verifyAccess);
      accessRequest.current?.abort();
      accessRequest.current = null;
    };
  }, [gate, operator, checkAccessError, initialize]);

  async function login(email: string, password: string) {
    if (authRequest.current) return;
    const request = replaceRequest(authRequest);
    setAuthBusy(true); setAuthError('');
    try {
      await post('/api/account/email/sign-in', { email, password }, request.signal);
      if (!request.signal.aborted) initialize();
    } catch (error) {
      if (request.signal.aborted) return;
      setAuthError(operationError(error, error instanceof ServiceError && error.status === 401
        ? '이메일과 비밀번호를 확인해 주세요.' : '로그인하지 못했습니다. 다시 시도해 주세요.'));
    } finally {
      if (authRequest.current === request) { authRequest.current = null; setAuthBusy(false); }
    }
  }

  async function logout() {
    clearSensitive();
    setGate('checking');
    const request = replaceRequest(authRequest);
    try {
      await post('/api/account/sign-out', {}, request.signal);
      if (!request.signal.aborted) setGate('signedOut');
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof ServiceError && error.status === 401) setGate('signedOut');
      else setGate('error');
    } finally {
      if (authRequest.current === request) authRequest.current = null;
    }
  }

  const closeDetail = useCallback(() => {
    detailRequest.current?.abort(); detailRequest.current = null;
    setSelection(null); setNote('');
  }, []);

  function clearReportLink() {
    openedReportLink.current = null;
    if (reportIdFromHash(window.location.hash)) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }

  function switchView(next: View, entry?: { id: string; displayName: string }) {
    if (writeRequest.current || (next === view && !entry)) return;
    listRequest.current?.abort(); listRequest.current = null;
    clearReportLink(); closeDetail(); setFeedback(null); setView(next);
    setDirectoryInitial({ id: entry?.id || '', query: entry?.displayName || '' });
    if(next==='workbench') {setDesk(operator?.role==='SUPPORT'?'settlement':'reportGroups');setSettlementTicket('');}
    if (next === 'reports') { setStatus('OPEN'); setSource(''); void loadQueue('OPEN', ''); }
    if (window.scrollY > 0) window.scrollTo(0, 0);
    pageTitle.current?.focus({ preventScroll: true });
  }

  function switchStatus(next: Status) {
    if (next === status || writeRequest.current) return;
    clearReportLink(); closeDetail(); setFeedback(null); setStatus(next);
    void loadQueue(next, source);
  }

  function switchSource(next: ReportSource) {
    if (next === source || writeRequest.current) return;
    clearReportLink(); closeDetail(); setFeedback(null); setSource(next);
    void loadQueue(status, next);
  }

  function selectReport(id: string) {
    if (writeRequest.current || selection?.id === id) return;
    clearReportLink(); setFeedback(null);
    void loadDetail(id);
    details.current?.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 760px)').matches) details.current?.scrollIntoView({ block: 'start' });
  }

  function openSupportReport(id: string) {
    if (writeRequest.current) return;
    clearReportLink();
    openReport(id, '');
  }

  const openReport = useCallback((id: string | undefined, reportSource: ReportSource) => {
    if (operator?.role === 'SUPPORT' || writeRequest.current) return;
    closeDetail(); setFeedback(null); setView('reports'); setStatus('OPEN'); setSource(reportSource);
    void loadQueue('OPEN', reportSource);
    if (!id) {
      requestAnimationFrame(() => listTitle.current?.focus({ preventScroll: true }));
      return;
    }
    void loadDetail(id).then(result => {
      if (!result) return;
      const nextSource = result.report.riskLevel ? reportSource : '';
      if (result.report.status === 'OPEN' && nextSource === reportSource) return;
      setStatus(result.report.status); setSource(nextSource);
      void loadQueue(result.report.status, nextSource);
    });
    requestAnimationFrame(() => {
      details.current?.focus({ preventScroll: true });
      if (window.matchMedia('(max-width: 760px)').matches) details.current?.scrollIntoView({ block: 'start' });
    });
  }, [closeDetail, loadDetail, loadQueue, operator?.role]);

  useEffect(() => {
    if (gate !== 'ready' || !operator || operator.role === 'SUPPORT') return;
    const followReportLink = () => {
      const id = reportIdFromHash(window.location.hash);
      if (!id) {
        if (openedReportLink.current && !writeRequest.current) { openedReportLink.current = null; closeDetail(); }
        return;
      }
      if (openedReportLink.current === id || writeRequest.current) return;
      openedReportLink.current = id;
      openReport(id, 'AUTOMATIC_CHAT');
    };
    followReportLink();
    window.addEventListener('hashchange', followReportLink);
    return () => window.removeEventListener('hashchange', followReportLink);
  }, [gate, operator, openReport, closeDetail, submitting]);

  useEffect(() => {
    if (!directReportId || reportLoading || !window.matchMedia('(max-width: 760px)').matches) return;
    const frame = requestAnimationFrame(() => {
      details.current?.focus({ preventScroll: true });
      details.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [directReportId, reportLoading]);

  function refresh() {
    if (writeRequest.current) return;
    setFeedback(null);
    void loadQueue(status, source);
    void refreshAlerts();
    if (selection?.id) void loadDetail(selection.id, true);
  }

  async function review(decision: Decision) {
    const id = selection?.data?.report.id;
    const trimmed = note.trim();
    if (!id || selection.data?.report.status !== 'OPEN' || !trimmed || trimmed.length > noteLimit || writeRequest.current) return;
    const request = replaceRequest(writeRequest);
    setSubmitting(decision); setFeedback(null);
    try {
      const saved = await post(`${reportPath}/${encodeURIComponent(id)}`, { decision, note: trimmed }, request.signal);
      if (request.signal.aborted) return;
      if (!isRecord(saved) || saved.id !== id || saved.status !== decision || typeof saved.reviewedAt !== 'string') return invalidResponse();
      setFeedback({ text: decision === 'RESOLVED' ? '신고를 처리 완료로 기록했습니다.' : '신고를 기각으로 기록했습니다.', error: false });
      void loadQueue(status, source); void loadDetail(id); void refreshAlerts();
    } catch (error) {
      if (request.signal.aborted || checkAccessError(error)) return;
      if (error instanceof ServiceError && error.status === 409) {
        setFeedback({ text: '신고 상태가 바뀌었습니다. 최신 처리 기록을 확인해 주세요.', error: true });
        void loadQueue(status, source); void loadDetail(id); void refreshAlerts();
      } else {
        setFeedback({ text: operationError(error, '처리 결과를 확인하지 못했습니다. 다시 제출하기 전에 신고 상태를 새로고침해 주세요.'), error: true });
      }
    } finally {
      if (writeRequest.current === request) { writeRequest.current = null; setSubmitting(null); }
    }
  }

  if(gate==='security')return <AdminSecurity mode="gate" onReady={initialize} onLogout={()=>void logout()}/>;
  if (gate !== 'ready' || !operator) return <AccessScreen gate={gate} busy={authBusy} error={authError} login={(email, password) => void login(email, password)} retry={initialize} />;
  const available = views.filter(item => (!['reports','catalog'].includes(item.id) || operator.role !== 'SUPPORT')
    && (!['operators','audit','commerce'].includes(item.id) || operator.role === 'OWNER'));
  const current = available.find(item => item.id === view) || available[0];
  const desks: {id:Desk;label:string}[]=[...(operator.role!=='SUPPORT'?[{id:'reportGroups' as const,label:'중복 신고'}]:[]),
    ...(operator.role==='OWNER'?[{id:'diagnostics' as const,label:'서비스 상태'}]:[]),
    ...(operator.role!=='MODERATOR'?[{id:'settlement' as const,label:'정산 문의'}]:[])];
  const presentDesk=desks.find(item=>item.id===desk)?.id||desks[0].id;

  return <div className="admin-shell">
    <aside className="admin-sidebar">
      <Brand />
      <nav className="admin-menu" aria-label="운영 메뉴">
        {available.map(({ id, title, Icon }) => <button key={id} type="button" aria-current={current.id === id ? 'page' : undefined} disabled={!!submitting}
          onClick={() => switchView(id)}><Icon size={17} aria-hidden="true" /><span>{title}</span></button>)}
      </nav>
      <div className="admin-sidebar-footer"><a className="admin-return" href={homePath}><ArrowLeft size={15} aria-hidden="true" />모임으로 돌아가기</a></div>
    </aside>
    <main className="admin-main" data-direct-report={current.id === 'reports' && !!directReportId ? 'true' : undefined} aria-labelledby="admin-title">
      <header className="admin-heading">
        <h1 id="admin-title" ref={pageTitle} tabIndex={-1}>{current.title}</h1>
        <div className="admin-account"><span>{operator.displayName || '관리자'} <span className="admin-state">{roleLabel[operator.role]}</span></span><button type="button" className="admin-button" onClick={() => void logout()}><LogOut size={16} aria-hidden="true" />로그아웃</button></div>
      </header>
      {operator.role !== 'SUPPORT' && <ChatAlertBanner alerts={alerts} disabled={!!submitting} open={id => {
        if (writeRequest.current) return;
        clearReportLink();
        openReport(id, 'AUTOMATIC_CHAT');
      }} />}
      {current.id === 'overview' && <OperationsHome checkAccess={checkAccessError} navigate={switchView} />}
      {current.id === 'support' && <SupportInbox key={operator.id} operator={operator} checkAccess={checkAccessError} onOpenReport={openSupportReport}
        onOpenSettlement={operator.role!=='MODERATOR'?id=>{switchView('workbench');setDesk('settlement');setSettlementTicket(id);}:undefined}/>}
      {current.id==='catalog'&&<CatalogDesk checkAccess={checkAccessError}/>}
      {current.id==='commerce'&&<CommerceDesk operator={operator} checkAccess={checkAccessError}/>}
      {current.id==='security'&&<AdminSecurity mode="settings" onReady={initialize}/>}
      {current.id==='workbench'&&<>
        {desks.length>1&&<nav className="admin-status-nav" aria-label="운영 점검 항목">{desks.map(item=><button key={item.id} type="button" className="admin-status-button" aria-pressed={presentDesk===item.id} onClick={()=>setDesk(item.id)}>{item.label}</button>)}</nav>}
        <OperatorWorkbench key={`${presentDesk}:${settlementTicket}`} view={presentDesk} operator={operator} checkAccess={checkAccessError}
          onOpenReport={openSupportReport} initialTicketId={settlementTicket}/>
      </>}
      {(current.id === 'members' || current.id === 'groups') && <Directory key={`${current.id}:${directoryInitial.id}`} kind={current.id} operator={operator} checkAccess={checkAccessError} initialId={directoryInitial.id} initialQuery={directoryInitial.query} />}
      {current.id === 'operators' && <Operators checkAccess={checkAccessError} onDirectories={entry => switchView('members', entry)} />}
      {current.id === 'audit' && <AuditLog checkAccess={checkAccessError} />}
      {current.id === 'reports' && <>
        <nav className="admin-status-nav" aria-label="신고 상태">
          {statuses.map(item => <button key={item} type="button" className="admin-status-button" aria-pressed={status === item} disabled={!!submitting} onClick={() => switchStatus(item)}>
            <span>{statusLabel[item]}</span>{queue.counts && <span className="admin-count">{formatCount.format(queue.counts[item])}</span>}
          </button>)}
          <label className="admin-report-source">접수 유형 <select className="admin-button" value={source} disabled={!!submitting}
            onChange={event => switchSource(event.target.value === 'AUTOMATIC_CHAT' ? 'AUTOMATIC_CHAT' : '')}>
            <option value="">전체</option><option value="AUTOMATIC_CHAT">자동 감지</option>
          </select></label>
        </nav>
        {feedback && <p className="admin-feedback" data-error={feedback.error} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
        <div className="admin-workspace">
        <section className="admin-queue" aria-labelledby="admin-queue-title" aria-busy={queue.loading || queue.appending}>
          <div className="admin-queue-heading">
            <h2 id="admin-queue-title" ref={listTitle} tabIndex={-1}>{statusLabel[status]}{queue.counts && <small>{formatCount.format(queue.counts[status])}건</small>}</h2>
            <button type="button" className="admin-button admin-icon-button" aria-label="새로고침" title="새로고침" disabled={queue.loading || queue.appending || !!submitting} onClick={refresh}><RefreshCw size={17} aria-hidden="true" /></button>
          </div>
          {queue.loading && <div className="admin-queue-state"><Busy>신고 목록을 불러오는 중</Busy></div>}
          {!queue.loading && queue.items.length > 0 && <ul className="admin-report-list">
            {queue.items.map(item => <li key={item.id}><button type="button" className="admin-report-row" aria-current={selection?.id === item.id ? 'true' : undefined}
              disabled={!!submitting} onClick={() => selectReport(item.id)}>
              <span><span className="admin-row-meta">
                {item.riskLevel ? <span className="admin-chat-risk" data-risk={item.riskLevel}>자동 감지 · {chatRiskLabel[item.riskLevel]}</span> : <span>{kindLabel[item.kind] || '기타'}</span>}
                <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time></span>
                <strong>{item.groupName || '모임 정보 없음'}</strong><span className="admin-row-reason">{item.reason || '등록된 사유 없음'}</span></span>
              <ChevronRight size={17} aria-hidden="true" />
            </button></li>)}
          </ul>}
          {queue.error && <div className="admin-queue-state"><p className="admin-error" role="alert">{queue.error}</p>
            <button type="button" className="admin-button" onClick={() => void loadQueue(status, source, queue.nextCursor || undefined)}>다시 불러오기</button></div>}
          {!queue.loading && !queue.error && !queue.items.length && <div className="admin-queue-state"><p className="admin-muted">{status === 'OPEN' ? '검토할 신고가 없습니다.' : status === 'RESOLVED' ? '처리 완료된 신고가 없습니다.' : '기각된 신고가 없습니다.'}</p></div>}
          {queue.nextCursor && !queue.error && <div className="admin-load-more"><button type="button" className="admin-button" disabled={queue.appending || !!submitting}
            onClick={() => void loadQueue(status, source, queue.nextCursor!)}>{queue.appending ? '불러오는 중' : '더 보기'}</button></div>}
        </section>
        <section className="admin-detail" ref={details} tabIndex={-1} aria-label="신고 상세" aria-busy={selection?.loading || !!submitting}>
          <ReportDetails key={selection?.id || ''} selection={selection} note={note} setNote={setNote} submitting={submitting} operator={operator} checkAccess={checkAccessError}
            onAction={() => { if (selection) { void loadQueue(status, source); void loadDetail(selection.id, true); void refreshAlerts(); } }}
            onReview={decision => void review(decision)} onRetry={() => { if (selection) void loadDetail(selection.id); }}
            onBack={() => { clearReportLink(); closeDetail(); listTitle.current?.focus({ preventScroll: true }); listTitle.current?.scrollIntoView({ block: 'start' }); }} />
        </section>
        </div>
      </>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><AdminReports /></StrictMode>);
