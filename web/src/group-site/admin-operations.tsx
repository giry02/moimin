import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Flag, History, LifeBuoy, RefreshCw, Search, Shield, UserRound, Users } from 'lucide-react';
import { isRecord, requestJson, ServiceError } from '../serviceRequest';
import { auditDetailHref } from './admin-report-link';
import {
  actionLabel, adminPost, decodeAction, decodeAssignee, decodeAudit, decodeGroup, decodeManagedOperator, decodeMember,
  formatCount, formatDate, getOverview, getPage, invalidResponse, noteLimit, operationError, roleLabel,
  type ActionKind, type Assignee, type AuditEvent, type CaseAction, type Group, type ManagedOperator, type Member,
  type Operator, type Page, type Role, type View,
} from './admin-api';

type AccessCheck = (error: unknown) => boolean;
type Notice = { error: boolean; text: string };
type ActionOption = { kind: ActionKind; targetId?: string; reportId?: string; targetLabel?: string };

const number = (value: number) => formatCount.format(value);
const groupLabels: Record<string, string> = { FAMILY: '가족', FRIENDS: '친구', HOBBY: '취미', GUIDE: '가이드' };
const providers: Record<string, string> = { email: '이메일', kakao: '카카오', google: '구글', naver: '네이버', apple: '애플' };
const explanations: Record<ActionKind, string> = {
  HIDE_CONTENT: '이 신고의 콘텐츠를 회원 화면에서 숨깁니다. 조치 기록에서 복원할 수 있습니다.',
  HIDE_GROUP: '공개 목록과 신규 참여를 막습니다. 기존 멤버의 모임 기록은 볼 수 있습니다.',
  RESTRICT_ACCOUNT: '설정한 기간 동안 글·대화 작성과 새 모임 참여 같은 활동을 제한합니다.',
};

export function Busy({ children }: { children: string }) {
  return <p className="admin-busy" role="status"><span aria-hidden="true" />{children}</p>;
}

function NoticeLine({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return <p className="admin-feedback" data-error={notice.error} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>;
}

function LoadError({ children, retry }: { children: string; retry: () => void }) {
  return <div className="admin-queue-state"><p className="admin-error" role="alert">{children}</p><button className="admin-button" type="button" onClick={retry}>다시 불러오기</button></div>;
}

function useMutation(checkAccess: AccessCheck) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  async function run<T>(work: (signal: AbortSignal) => Promise<T>, onSuccess: (value: T) => void, success: string, onConflict: () => void) {
    if (pending.current) return;
    const call = new AbortController();
    pending.current = call; setBusy(true); setNotice(null);
    try {
      const value = await work(call.signal);
      if (call.signal.aborted) return;
      setNotice({ error: false, text: success }); onSuccess(value);
    } catch (error) {
      if (call.signal.aborted || checkAccess(error)) return;
      if (error instanceof ServiceError && error.status === 409) {
        setNotice({ error: true, text: '현재 상태가 바뀌었습니다. 새로 불러온 내용을 확인해 주세요.' });
        onConflict();
      } else {
        setNotice({ error: true, text: operationError(error, '저장 결과를 확인하지 못했습니다. 새로고침해 현재 상태를 확인해 주세요.') });
      }
    } finally {
      if (pending.current === call) { pending.current = null; setBusy(false); }
    }
  }
  return { busy, notice, clearNotice: () => setNotice(null), run };
}

export function ReportAssignment({ reportId, assignee, assignees, editable, checkAccess, onChanged }: {
  reportId: string; assignee: Assignee | null; assignees: Assignee[]; editable: boolean; checkAccess: AccessCheck; onChanged: () => void;
}) {
  const currentId = assignee?.id || '';
  const [selectedId, setSelectedId] = useState(currentId);
  const { busy, notice, run } = useMutation(checkAccess);
  useEffect(() => { setSelectedId(currentId); }, [currentId]);
  const roster = assignee && !assignees.some(person => person.id === assignee.id) ? [assignee, ...assignees] : assignees;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || selectedId === currentId) return;
    void run(async signal => {
      const result = await adminPost(`/api/admin/reports/${encodeURIComponent(reportId)}/assign`, { assigneeId: selectedId || null }, signal);
      if (!isRecord(result) || result.id !== reportId) return invalidResponse();
      const saved = result.assignee === null ? null : decodeAssignee(result.assignee);
      if ((saved?.id || '') !== selectedId) return invalidResponse();
      return saved;
    }, onChanged, selectedId ? '신고 담당자를 지정했습니다.' : '신고 담당자 지정을 해제했습니다.', onChanged);
  }
  return <section className="admin-detail-section" aria-label="신고 담당자">
    <div className="admin-inline"><h3>신고 담당자</h3><span className="admin-state">{assignee ? assignee.displayName || assignee.id : '담당 미지정'}</span></div>
    <NoticeLine notice={notice} />
    {editable && roster.length > 0 && <form className="admin-inline admin-assignment" aria-label="신고 담당자 지정" onSubmit={submit}>
      <select aria-label="담당자 선택" value={selectedId} onChange={event => setSelectedId(event.target.value)} disabled={busy}>
        <option value="">담당 미지정</option>
        {roster.map(person => <option key={person.id} value={person.id}>{person.displayName || person.id}</option>)}
      </select>
      <button className="admin-button" type="submit" disabled={busy || selectedId === currentId}>{busy ? '저장 중' : '담당자 저장'}</button>
    </form>}
  </section>;
}

function ActionRow({ action, onRestore, disabled }: { action: CaseAction; onRestore: () => void; disabled: boolean }) {
  return <li className="admin-action-row">
    <div className="admin-action-copy">
      <div className="admin-inline"><strong>{actionLabel[action.kind]}</strong><span className="admin-state" data-status={action.active ? 'OPEN' : 'RESOLVED'}>
        {action.active ? '적용 중' : action.restoredAt ? '복원 완료' : '기간 만료'}
      </span></div>
      <p className="admin-meta-line"><time dateTime={action.createdAt}>{formatDate(action.createdAt)}</time>
        {action.expiresAt && <> · <time dateTime={action.expiresAt}>{formatDate(action.expiresAt)}</time>까지</>}
      </p>
      {action.note && <p className="admin-prewrap">{action.note}</p>}
      {action.restoredAt && <p className="admin-meta-line"><time dateTime={action.restoredAt}>{formatDate(action.restoredAt)}</time> 복원</p>}
      {action.restoreNote && <p className="admin-prewrap">{action.restoreNote}</p>}
    </div>
    {action.active && <button type="button" className="admin-button" aria-label={`${actionLabel[action.kind]} 복원`} onClick={onRestore} disabled={disabled}>복원</button>}
  </li>;
}

export function ActionPanel({ actions, options, checkAccess, onChanged, disabled = false }: {
  actions: CaseAction[]; options: ActionOption[]; checkAccess: AccessCheck; onChanged: () => void; disabled?: boolean;
}) {
  const [editor, setEditor] = useState<ActionOption | CaseAction | null>(null);
  const [note, setNote] = useState('');
  const [hours, setHours] = useState(24);
  const { busy, notice, clearNotice, run } = useMutation(checkAccess);
  const currentActions = actions.filter(action => action.active);
  const visibleOptions = options.filter(option => !currentActions.some(action => action.kind === option.kind));
  const restoring = editor !== null && 'active' in editor ? editor : null;
  const actionable = editor && (restoring ? currentActions.some(action => action.id === restoring.id)
    : visibleOptions.some(option => option.kind === editor.kind));

  function start(choice: ActionOption | CaseAction) {
    setEditor(choice); setNote(''); setHours(24); clearNotice();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = note.trim();
    if (!editor || !actionable || !reason || busy || disabled) return;
    const endpoint = restoring ? `/api/admin/actions/${encodeURIComponent(restoring.id)}/restore` : '/api/admin/actions';
    const body: Record<string, string | number> = { note: reason };
    if (!restoring) {
      body.kind = editor.kind;
      if (editor.kind !== 'HIDE_CONTENT' && editor.targetId) body.targetId = editor.targetId;
      if (editor.reportId) body.reportId = editor.reportId;
      if (editor.kind === 'RESTRICT_ACCOUNT') body.durationHours = hours;
    }
    void run(async signal => {
      const value = await adminPost(endpoint, body, signal);
      const action = isRecord(value) ? decodeAction(value.action) : invalidResponse();
      if (action.kind !== editor.kind || action.active === Boolean(restoring)) return invalidResponse();
      return action;
    }, () => { setEditor(null); setNote(''); onChanged(); }, restoring ? '조치를 복원했습니다.' : '조치를 적용했습니다.', () => { setEditor(null); onChanged(); });
  }

  if (actions.length === 0 && options.length === 0) return null;
  return <section className="admin-detail-section admin-action-panel" aria-label="운영 조치">
    <h3>운영 조치</h3>
    <NoticeLine notice={notice} />
    {actions.length > 0 && <ul className="admin-actions-list">{actions.map(action => <ActionRow key={action.id} action={action} onRestore={() => start(action)} disabled={busy || disabled} />)}</ul>}
    {visibleOptions.length > 0 && <div className="admin-inline admin-operation-buttons">{visibleOptions.map(option =>
      <button className="admin-button" type="button" key={option.kind} onClick={() => start(option)} disabled={busy || disabled} aria-expanded={Boolean(actionable && !restoring && editor?.kind === option.kind)}>{actionLabel[option.kind]}</button>,
    )}</div>}
    {actionable && editor && <form className="admin-edit-form" onSubmit={submit} aria-label={restoring ? '운영 조치 복원' : '운영 조치 적용'}>
      <h4>{restoring ? `${actionLabel[editor.kind]} 복원` : actionLabel[editor.kind]}</h4>
      {!restoring && <p className="admin-muted">{explanations[editor.kind]}{'targetLabel' in editor && editor.targetLabel && <> 대상은 <strong>{editor.targetLabel}</strong>입니다.</>}</p>}
      {restoring && <p className="admin-muted">복원 사유와 처리 시각이 기록됩니다.</p>}
      {!restoring && editor.kind === 'RESTRICT_ACCOUNT' && <label>제한 기간<select value={hours} onChange={event => setHours(Number(event.target.value))} disabled={busy}>
        <option value={24}>24시간</option><option value={72}>3일</option><option value={168}>7일</option>
      </select></label>}
      <label>{restoring ? '복원 사유' : '조치 사유'}<textarea required value={note} maxLength={noteLimit} rows={3} onChange={event => setNote(event.target.value)} disabled={busy} /></label>
      <div className="admin-inline admin-form-actions">
        <button type="button" className="admin-button" disabled={busy} onClick={() => { setEditor(null); setNote(''); }}>취소</button>
        <button type="submit" className="admin-button admin-primary" disabled={busy || disabled || !note.trim()}>{busy ? '저장 중' : restoring ? '복원 확인' : '조치 적용'}</button>
      </div>
    </form>}
  </section>;
}

export function OperationsHome({ checkAccess, navigate }: { checkAccess: AccessCheck; navigate: (view: View) => void }) {
  const [counts, setCounts] = useState<Awaited<ReturnType<typeof getOverview>> | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPending(true); setError('');
    void getOverview(controller.signal).then(value => { if (!controller.signal.aborted) setCounts(value); })
      .catch((cause: unknown) => { if (!controller.signal.aborted && !checkAccess(cause)) setError(operationError(cause, '운영 현황을 불러오지 못했습니다.')); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [checkAccess, revision]);
  const entries = (counts ? [
    { label: '검토 대기 신고', value: counts.openReports, view: 'reports', Icon: Flag },
    { label: '답변 대기 문의', value: counts.openSupport, view: 'support', Icon: LifeBuoy },
    { label: '적용 중인 조치', value: counts.activeActions, view: null, Icon: Shield },
    { label: '전체 회원', value: counts.members, view: 'members', Icon: UserRound },
    { label: '전체 모임', value: counts.groups, view: 'groups', Icon: Users },
  ] as const : []).filter(entry => entry.value !== null);
  return <div className="admin-overview-stack">
    <section className="admin-overview" aria-labelledby="admin-overview-title" aria-busy={pending}>
      <div className="admin-panel-heading"><h2 id="admin-overview-title">운영 현황</h2><button type="button" className="admin-button admin-icon-button" aria-label="운영 현황 새로고침" onClick={() => setRevision(value => value + 1)} disabled={pending}><RefreshCw size={17} aria-hidden="true" /></button></div>
      {pending && !counts && <div className="admin-queue-state"><Busy>운영 현황을 불러오는 중</Busy></div>}
      {error && <LoadError retry={() => setRevision(value => value + 1)}>{error}</LoadError>}
      {counts && <ul className={entries.length === 5 ? 'admin-metrics admin-metrics-five' : 'admin-metrics'}>{entries.map(({ label, value, view, Icon }) => {
        const content = <><span className="admin-metric-label"><Icon size={18} aria-hidden="true" />{label}</span><strong>{number(value!)}</strong></>;
        return <li key={label}>{view ? <button type="button" onClick={() => navigate(view)}>{content}<ChevronRight className="admin-metric-arrow" size={17} aria-hidden="true" /></button> : <div>{content}</div>}</li>;
      })}</ul>}
    </section>
    {counts && <section className="admin-panel admin-signup" aria-labelledby="admin-signup-title">
      <div className="admin-panel-heading"><h2 id="admin-signup-title">이메일 가입 상태</h2><span className="admin-state" data-status={counts.signup.emailSignupAvailable ? 'RESOLVED' : 'OPEN'}>{counts.signup.emailSignupAvailable ? '가입 가능' : '설정 필요'}</span></div>
      <dl>
        <div><dt>운영 약관 게시</dt><dd>{counts.signup.policyPublished ? '게시 완료' : '게시 대기'}</dd></div>
        <div><dt>인증 메일 설정</dt><dd>{counts.signup.emailDeliveryConfigured ? '연결됨' : '연결 대기'}</dd></div>
      </dl>
    </section>}
  </div>;
}

type PageState<T> = Page<T> & { pending: boolean; error: string };
function useDirectoryPage<T extends { id: string }>(path: string, filters: string, decode: (value: unknown) => T, checkAccess: AccessCheck) {
  const [state, setState] = useState<PageState<T>>({ items: [], nextCursor: null, pending: true, error: '' });
  const request = useRef<AbortController | null>(null);
  const load = useCallback((cursor?: string, keep = false) => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setState(previous => ({ items: cursor || keep ? previous.items : [], nextCursor: cursor || keep ? previous.nextCursor : null, pending: true, error: '' }));
    const params = new URLSearchParams(filters);
    if (cursor) params.set('cursor', cursor);
    void getPage(path, params, decode, current.signal).then(result => {
      if (current.signal.aborted) return;
      setState(previous => ({ ...result, items: cursor ? [...new Map([...previous.items, ...result.items].map(item => [item.id, item])).values()] : result.items, pending: false, error: '' }));
    }).catch((cause: unknown) => {
      if (current.signal.aborted || checkAccess(cause)) return;
      setState(previous => ({ ...previous, pending: false, error: operationError(cause, '목록을 불러오지 못했습니다.') }));
    });
  }, [path, filters, decode, checkAccess]);
  useEffect(() => {
    load();
    return () => { request.current?.abort(); request.current = null; };
  }, [load]);
  return { ...state, load };
}

function SearchForm({ label, placeholder, initial, onSearch }: { label: string; placeholder: string; initial: string; onSearch: (query: string) => void }) {
  const [text, setText] = useState(initial);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); onSearch(text.trim());
  }
  return <form className="admin-search" role="search" aria-label={`${label} 양식`} onSubmit={submit}>
    <label><Search aria-hidden="true" size={17} /><input aria-label={label} placeholder={placeholder} value={text} onChange={event => setText(event.target.value)} maxLength={100} /></label>
    <button className="admin-button admin-primary" type="submit">검색</button>
  </form>;
}

function MoreButton({ pending, cursor, onClick }: { pending: boolean; cursor: string | null; onClick: (cursor: string) => void }) {
  return cursor ? <div className="admin-load-more"><button className="admin-button" type="button" disabled={pending} onClick={() => onClick(cursor)}>{pending ? '불러오는 중' : '더 보기'}</button></div> : null;
}

function Metadata({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="admin-metadata">{rows.map(([label, content]) => <div key={label}><dt>{label}</dt><dd>{content}</dd></div>)}</dl>;
}

type DirectoryType = 'members' | 'groups';
type DirectoryEntry = { id: string } & ({ kind: 'members'; item: Member } | { kind: 'groups'; item: Group });
const describeDirectory = (value: DirectoryType) => value === 'members' ? '회원' : '모임';
function decodeMemberEntry(value: unknown): DirectoryEntry {
  const item = decodeMember(value);
  return { kind: 'members', id: item.id, item };
}
function decodeGroupEntry(value: unknown): DirectoryEntry {
  const item = decodeGroup(value);
  return { kind: 'groups', id: item.id, item };
}

export function Directory({ kind, checkAccess, operator, initialQuery = '', initialId = '', focusInitial = false, onLeaveInitial }: {
  kind: DirectoryType; checkAccess: AccessCheck; operator: Operator; initialQuery?: string; initialId?: string;
  focusInitial?: boolean; onLeaveInitial?: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [selection, setSelection] = useState(initialId);
  const [revision, setRevision] = useState(0);
  const [details, setDetails] = useState<{ entry: DirectoryEntry; action: CaseAction | null } | null>(null);
  const [detailPending, setDetailPending] = useState(Boolean(initialId));
  const [detailError, setDetailError] = useState('');
  const detailBox = useRef<HTMLElement>(null);
  const focusedInitial = useRef(false);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const label = describeDirectory(kind);
  const path = `/api/admin/${kind}`;
  const state = useDirectoryPage(path, new URLSearchParams({ q: query }).toString(), kind === 'members' ? decodeMemberEntry : decodeGroupEntry, checkAccess);
  useEffect(() => {
    if (!selection) return;
    const request = new AbortController();
    setDetailPending(true); setDetailError('');
    void requestJson(`${path}/${encodeURIComponent(selection)}`, { signal: request.signal }).then(value => {
      if (request.signal.aborted) return;
      if (!isRecord(value)) return invalidResponse();
      const entry = kind === 'members' ? decodeMemberEntry(value.member) : decodeGroupEntry(value.group);
      if (entry.item.id !== selection) return invalidResponse();
      setDetails({ entry, action: value.action === null ? null : decodeAction(value.action) });
    }).catch((cause: unknown) => {
      if (request.signal.aborted || checkAccess(cause)) return;
      setDetails(null);
      setDetailError(operationError(cause, cause instanceof ServiceError && cause.status === 404 ? `${label} 정보를 찾을 수 없습니다.` : `${label} 정보를 불러오지 못했습니다.`));
    }).finally(() => { if (!request.signal.aborted) setDetailPending(false); });
    return () => request.abort();
  }, [checkAccess, kind, label, path, revision, selection]);

  useEffect(() => {
    if (!focusInitial || !initialId || selection !== initialId || detailPending || state.pending || focusedInitial.current) return;
    const frame = requestAnimationFrame(() => {
      focusedInitial.current = true;
      detailBox.current?.focus({ preventScroll: true });
      if (window.matchMedia('(max-width: 760px)').matches) detailBox.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusInitial, initialId, selection, detailPending, state.pending]);

  function select(id: string) {
    if (id === selection) return;
    onLeaveInitial?.();
    setSelection(id); setDetails(null); setDetailPending(true); setDetailError('');
    detailBox.current?.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 760px)').matches) detailBox.current?.scrollIntoView({ block: 'start' });
  }

  function closeEntry() {
    onLeaveInitial?.();
    setSelection(''); setDetails(null); setDetailError(''); setDetailPending(false);
  }

  function search(value: string) {
    closeEntry();
    if (query === value) state.load();
    else setQuery(value);
  }

  function refreshDetail() {
    setRevision(value => value + 1);
    state.load(undefined, true);
  }

  return <div className="admin-directory">
    <SearchForm label={`${label} 검색`} placeholder={kind === 'members' ? '이름, 이메일 또는 회원 ID' : '모임 이름, 지역 또는 모임 ID'} initial={initialQuery} onSearch={search} />
    <div className="admin-workspace">
      <section className="admin-queue" aria-labelledby="admin-directory-title" aria-busy={state.pending}>
        <div className="admin-queue-heading"><h2 id="admin-directory-title" ref={listHeading} tabIndex={-1}>{label} 목록</h2>
          <button className="admin-button admin-icon-button" type="button" aria-label={`${label} 목록 새로고침`} onClick={refreshDetail} disabled={state.pending}><RefreshCw aria-hidden="true" size={17} /></button>
        </div>
        {state.pending && !state.items.length && <div className="admin-queue-state"><Busy>{`${label} 목록을 불러오는 중`}</Busy></div>}
        {state.error && <LoadError retry={() => state.load()}>{state.error}</LoadError>}
        {!state.pending && !state.error && !state.items.length && <p className="admin-queue-state admin-muted">해당 {label}이 없습니다.</p>}
        {state.items.length > 0 && <ul className="admin-report-list">{state.items.map(entry => {
          const member = entry.kind === 'members' ? entry.item : null;
          const group = entry.kind === 'groups' ? entry.item : null;
          return <li key={entry.id}><button type="button" className="admin-report-row admin-directory-row" aria-current={entry.id === selection ? 'true' : undefined} onClick={() => select(entry.id)}>
            <span><strong>{member?.displayName || group?.name || '이름 없음'}</strong>
              <span className="admin-row-reason">{member ? [member.email || '', `가입 모임 ${number(member.groupCount)}개`].filter(Boolean).join(' · ') : group && [group.region, groupLabels[group.kind] || group.kind, `멤버 ${number(group.memberCount)}명`].filter(Boolean).join(' · ')}</span>
              {(member?.restricted || group?.hidden) && <span className="admin-state" data-status="OPEN">{member?.restricted ? '이용 제한' : '공개 숨김'}</span>}
            </span><ChevronRight size={17} aria-hidden="true" />
          </button></li>;
        })}</ul>}
        {state.pending && state.items.length > 0 && <div className="admin-queue-state"><Busy>목록을 갱신하는 중</Busy></div>}
        <MoreButton pending={state.pending} cursor={state.nextCursor} onClick={state.load} />
      </section>
      <section className="admin-detail" ref={detailBox} tabIndex={-1} aria-label={`${label} 상세`} aria-busy={detailPending}>
        {!selection ? <div className="admin-detail-empty">{kind === 'members' ? <UserRound aria-hidden="true" size={24} /> : <Users aria-hidden="true" size={24} />}<h2>{label} 상세</h2><p>목록에서 {label}을 선택해 주세요.</p></div>
          : <div className="admin-detail-content">
            <button className="admin-back admin-button" type="button" onClick={() => { closeEntry(); listHeading.current?.focus({ preventScroll: true }); listHeading.current?.scrollIntoView({ block: 'start' }); }}><ArrowLeft size={16} aria-hidden="true" />목록으로</button>
            {detailPending && !details && <Busy>{`${label} 상세를 불러오는 중`}</Busy>}
            {detailError && <LoadError retry={refreshDetail}>{detailError}</LoadError>}
            {details && details.entry.id === selection && <DirectoryDetail key={selection} details={details} operator={operator} checkAccess={checkAccess} onChanged={refreshDetail} />}
          </div>}
      </section>
    </div>
  </div>;
}

function DirectoryDetail({ details, operator, checkAccess, onChanged }: {
  details: { entry: DirectoryEntry; action: CaseAction | null }; operator: Operator; checkAccess: AccessCheck; onChanged: () => void;
}) {
  const { entry, action } = details;
  const canModerate = operator.role !== 'SUPPORT';
  const actions = action ? [action] : [];
  if (entry.kind === 'members') {
    const member = entry.item;
    return <>
      <div className="admin-detail-heading"><h2>{member.displayName || '이름 없음'}</h2><span className="admin-state" data-status={member.restricted ? 'OPEN' : 'RESOLVED'}>{member.restricted ? '이용 제한' : '이용 가능'}</span></div>
      <Metadata rows={[
        ['이메일', member.email || '표시할 이메일 없음'], ['회원 ID', member.id],
        ['가입일', formatDate(member.createdAt)], ['가입 모임', `${number(member.groupCount)}개`],
        ['로그인 방법', member.providers.map(provider => providers[provider.toLowerCase()] || provider).join(', ') || '확인되지 않음'],
        ['운영 권한', member.operatorRole ? roleLabel[member.operatorRole] : '일반 회원'],
      ]} />
      {canModerate && <ActionPanel actions={actions} options={member.id !== operator.id && !member.operatorRole ? [{ kind: 'RESTRICT_ACCOUNT', targetId: member.id, targetLabel: member.displayName }] : []} checkAccess={checkAccess} onChanged={onChanged} />}
      {operator.role === 'OWNER' && member.id !== operator.id && member.operatorRole !== 'OWNER' && !member.restricted &&
        <RoleEditor actorId={member.id} displayName={member.displayName} current={member.operatorRole ?? null} checkAccess={checkAccess} onChanged={onChanged} />}
    </>;
  }
  const group = entry.item;
  return <>
    <div className="admin-detail-heading"><h2>{group.name}</h2><span className="admin-state" data-status={group.hidden ? 'OPEN' : 'RESOLVED'}>{group.hidden ? '공개 숨김' : group.public ? '공개' : '비공개'}</span></div>
    <Metadata rows={[
      ['지역', group.region || '지역 미설정'], ['모임 유형', groupLabels[group.kind] || group.kind], ['모임장', group.owner.displayName || '모임장 정보 없음'],
      ['멤버', `${number(group.memberCount)}명`], ['개설일', formatDate(group.createdAt)], ['모임 ID', group.id],
    ]} />
    {canModerate && <ActionPanel actions={actions} options={group.public ? [{ kind: 'HIDE_GROUP', targetId: group.id, targetLabel: group.name }] : []} checkAccess={checkAccess} onChanged={onChanged} />}
  </>;
}

function RoleEditor({ actorId, displayName, current, checkAccess, onChanged }: {
  actorId: string; displayName: string; current: Role | null; checkAccess: AccessCheck; onChanged: () => void;
}) {
  const [role, setRole] = useState<'MODERATOR' | 'SUPPORT' | ''>(current === 'MODERATOR' || current === 'SUPPORT' ? current : '');
  const [note, setNote] = useState('');
  const { busy, notice, run } = useMutation(checkAccess);
  const changed = role !== (current || '');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note.trim() || !changed || busy) return;
    void run(async signal => {
      const value = await adminPost(`/api/admin/operators/${encodeURIComponent(actorId)}`, { role: role || null, note: note.trim() }, signal);
      if (!isRecord(value) || value.id !== actorId || value.role !== (role || null)) return invalidResponse();
      return value;
    },
      () => { setNote(''); onChanged(); }, role ? '운영 권한을 저장했습니다.' : '운영 권한을 회수했습니다.', onChanged);
  }
  return <section className="admin-detail-section">
    <h3>운영자 권한</h3>
    <NoticeLine notice={notice} />
    <form className="admin-edit-form" aria-label="운영자 권한 변경" onSubmit={submit}>
      <p className="admin-muted"><strong>{displayName || '선택한 회원'}</strong> 계정에 적용합니다.</p>
      <label>부여할 역할<select value={role} disabled={busy} onChange={event => {
        const value = event.target.value;
        if (value === '' || value === 'MODERATOR' || value === 'SUPPORT') setRole(value);
      }}><option value="">{current ? '권한 회수' : '일반 회원'}</option><option value="SUPPORT">고객지원</option><option value="MODERATOR">신고 담당자</option></select></label>
      <label>권한 변경 사유<textarea required rows={2} value={note} maxLength={noteLimit} onChange={event => setNote(event.target.value)} disabled={busy} /></label>
      <div className="admin-inline admin-form-actions"><button type="submit" className="admin-button admin-primary" disabled={busy || !changed || !note.trim()}>{busy ? '저장 중' : role ? '권한 저장' : '권한 회수'}</button></div>
    </form>
  </section>;
}

export function Operators({ checkAccess, onDirectories }: { checkAccess: AccessCheck; onDirectories: (member?: ManagedOperator) => void }) {
  const directory = useDirectoryPage('/api/admin/operators', '', decodeManagedOperator, checkAccess);
  return <section className="admin-panel" aria-labelledby="admin-operators-title" aria-busy={directory.pending}>
    <div className="admin-panel-heading"><h2 id="admin-operators-title">현재 운영자</h2><button className="admin-button admin-primary" type="button" onClick={() => onDirectories()}>회원에서 운영자 지정</button></div>
    <dl className="admin-role-guide">
      <div><dt>고객지원</dt><dd>회원과 모임 조회, 일반 문의 답변</dd></div>
      <div><dt>신고 담당자</dt><dd>신고 및 이의제기 검토, 운영 조치, 복원</dd></div>
      <div><dt>책임 관리자</dt><dd>운영자 권한과 감사 기록 관리</dd></div>
    </dl>
    {directory.error && <LoadError retry={() => directory.load()}>{directory.error}</LoadError>}
    {directory.pending && !directory.items.length && <div className="admin-queue-state"><Busy>운영자를 불러오는 중</Busy></div>}
    {!directory.pending && !directory.error && !directory.items.length && <p className="admin-queue-state admin-muted">등록된 운영자가 없습니다.</p>}
    <ul className="admin-simple-list">{directory.items.map(item => <li key={item.id}>
      <div><strong>{item.displayName || '이름 없음'}</strong><p className="admin-meta-line">{item.id}</p></div>
      <span className="admin-state">{roleLabel[item.role]}</span>
      {item.role !== 'OWNER' && item.managed && <button className="admin-button" type="button" onClick={() => onDirectories(item)}>권한 관리</button>}
    </li>)}</ul>
    <MoreButton pending={directory.pending} cursor={directory.nextCursor} onClick={directory.load} />
  </section>;
}

function auditLabel(item: AuditEvent) {
  if (item.entityType === 'POST') {
    if (item.event === 'HIDE_CONTENT') return '게시글 숨김';
    if (item.event === 'RESTORE_HIDE_CONTENT') return '게시글 복원';
  }
  const labels: Record<string, string> = {
    HIDE_CONTENT: '콘텐츠 숨김', HIDE_GROUP: '모임 공개 숨김', RESTRICT_ACCOUNT: '회원 이용 제한',
    RESTORE_HIDE_CONTENT: '콘텐츠 복원', RESTORE_HIDE_GROUP: '모임 공개 복원', RESTORE_RESTRICT_ACCOUNT: '회원 제한 해제',
    SET_ROLE: '운영 권한 변경', REMOVE_ROLE: '운영 권한 회수',
    RESOLVED: '신고 처리', DISMISSED: '신고 기각', REPORT_ASSIGNED: '신고 담당자 지정', REPORT_UNASSIGNED: '신고 담당자 해제',
    VIEW_MEMBER: '회원 상세 조회', VIEW_GROUP: '모임 상세 조회', VIEW_REPORT: '신고 상세 조회',
    VIEW_SUPPORT: '문의 상세 조회', REPLY_SUPPORT: '문의 답변 등록',
    MFA_ENABLED: '2단계 인증 등록', MFA_VERIFIED: '2단계 인증 확인', MFA_DISABLED: '2단계 인증 해제',
    VIEW_PLACE: '장소 상세 조회', CHANGE_PLACE: '장소 표시 정보 변경', VIEW_PUBLIC_REVIEW: '공개 후기 조회',
    HIDE_PUBLIC_REVIEW: '공개 후기 숨김', RESTORE_PUBLIC_REVIEW: '공개 후기 복원',
    COMMERCE_SUBMITTED: '홍보 신청 접수', COMMERCE_APPROVE: '홍보 승인', COMMERCE_REJECT: '홍보 반려',
    COMMERCE_PAUSE: '홍보 노출 중단', COMMERCE_SCHEDULE: '홍보 기간 변경',
  };
  return labels[item.event] || '운영 기록';
}

export function AuditLog({ checkAccess }: { checkAccess: AccessCheck }) {
  const [filter, setFilter] = useState('');
  const events = useDirectoryPage('/api/admin/audit', new URLSearchParams(filter ? { entityType: filter } : {}).toString(), decodeAudit, checkAccess);
  return <section className="admin-panel" aria-labelledby="admin-audit-title" aria-busy={events.pending}>
    <div className="admin-panel-heading"><h2 id="admin-audit-title"><History aria-hidden="true" size={18} />최근 운영 기록</h2>
      <div className="admin-inline">
        <select aria-label="감사 기록 대상" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="">전체</option><option value="REPORT">신고</option><option value="SUPPORT">문의·이의제기</option><option value="ACCOUNT">회원</option><option value="GROUP">모임</option><option value="CONTENT">콘텐츠</option><option value="CATALOG">장소·후기</option><option value="COMMERCE">사업 운영</option><option value="SETTLEMENT">정산 조회</option><option value="OPERATOR">권한·보안</option>
        </select>
        <button className="admin-button admin-icon-button" type="button" aria-label="감사 기록 새로고침" onClick={() => events.load()} disabled={events.pending}><RefreshCw aria-hidden="true" size={17} /></button>
      </div>
    </div>
    {events.error && <LoadError retry={() => events.load()}>{events.error}</LoadError>}
    {events.pending && !events.items.length && <div className="admin-queue-state"><Busy>감사 기록을 불러오는 중</Busy></div>}
    {!events.pending && !events.error && !events.items.length && <p className="admin-queue-state admin-muted">해당 감사 기록이 없습니다.</p>}
    <ul className="admin-simple-list admin-audit-list">{events.items.map(item => {
      const href = auditDetailHref(item);
      const label = auditLabel(item);
      const operator = item.operatorName || '운영 계정';
      const time = formatDate(item.createdAt);
      const contents = <><strong>{label}</strong><p className="admin-meta-line">{operator} · <time dateTime={item.createdAt}>{time}</time></p>
        <p className="admin-meta-line">대상 ID {item.entityId}{item.reportId && <> · 신고 {item.reportId}</>}</p>
        {item.note && <p className="admin-prewrap">{item.note}</p>}</>;
      return <li key={item.id}>{href
        ? <a className="admin-audit-link" href={href} target="_blank" rel="noopener noreferrer"
          aria-label={`${label} · ${operator} · ${time} · ${item.entityId} · 새 탭`}>{contents}</a>
        : <div>{contents}</div>}</li>;
    })}</ul>
    <MoreButton pending={events.pending} cursor={events.nextCursor} onClick={events.load} />
  </section>;
}
