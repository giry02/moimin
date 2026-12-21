import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { memberName, type TogetherState } from './model';
import { canReadChatDigest, chatDigestSelectionKey, createChatDigest, groupChatDigestSources, isChatDigestOriginal, projectChatDigest, selectChatDigestMessages,
  type ChatDigestContext, type ChatDigestFilters, type ChatDigestScope, type ChatDigestSnapshot } from './chatDigest';
import { chatAiSummaryPurposes, configuredChatAiEndpoint, createChatAiSummaryRequest, normalizeAiEndpoint, projectChatAiRequest, requestChatAiSummary,
  MAX_CHAT_AI_CHARACTERS, MAX_CHAT_AI_MESSAGES, type ChatAiSummaryPurpose, type ChatAiSummaryRequest, type ChatAiSummarySnapshot } from './chatAiSummary';
import './conversation-summary.css';
import { createSummaryTaskAction } from './chatSummaryActions';
import type { ActivityAssistantAction } from './activityAssistant';
import type { ChatSummaryMemory, ChatSummaryTaskDraft, ChatSummaryViewState } from './summaryMemory';
import { createChatSummaryNoticeDraft } from './summaryNoticeDraft';
import { reportChatSummaryOutput } from './chatSummaryExample';
import { browserChatSemanticAvailable, requestBrowserChatSummary } from './browserChatSemantic';
import { useAiRuntimeStatus } from '../aiRuntimeStatus';

export interface ConversationSummaryProps {
  state: TogetherState;
  userId: string;
  groupId: string;
  roomId: string;
  unreadAfter: string | undefined;
  initialScope?: ChatDigestScope;
  sampleSummary?: boolean;
  onSource: (messageId: string) => void;
  /** A service URL only; credentials for an AI provider stay on the server. */
  aiEndpoint?: string;
  /** Isolated development review may inject an HTTP transport without sending private text. */
  reviewAiFetch?: typeof fetch;
  onCreateTask?: (action: Extract<ActivityAssistantAction, { type: 'CREATE_TASK' }>) => boolean | Promise<boolean>;
  onViewActivity?: () => void;
  onDraftNotice?: (draft: { title: string; body: string }) => void;
  memory?: ChatSummaryMemory;
}
function speakerName({ state, groupId, roomId }: ChatDigestContext, memberId: string) {
  const activityId = roomId.startsWith('activity:') ? roomId.slice('activity:'.length) : undefined;
  return memberName(state, memberId, groupId, activityId);
}

const scopeLabels: Record<ChatDigestScope, string> = { unread: '안 읽은 대화', today: '오늘', recent7: '최근 7일', date: '기간 선택', all: '이 채팅 전체', latest: '최근 대화 80개 이내' };
const timeLabel = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));

/** Revoking access unmounts all private snapshots; a new account/room never reuses their state. */
export default function ConversationSummary(props: ConversationSummaryProps) {
  if (!canReadChatDigest(props)) return <section className="conversation-digest"><p role="status">이 대화를 볼 권한이 없어요.</p></section>;
  return <ConversationSummaryPanel key={JSON.stringify([props.userId, props.groupId, props.roomId])} {...props} />;
}
function ConversationSummaryPanel({ state, userId, groupId, roomId, unreadAfter, initialScope = 'unread', sampleSummary: sampleRequested = false, onSource, aiEndpoint, reviewAiFetch, onCreateTask, onViewActivity, onDraftNotice, memory }: ConversationSummaryProps) {
  const aiRuntime = useAiRuntimeStatus(!sampleRequested && !reviewAiFetch);
  const labelId = useId();
  const root = useRef<HTMLElement>(null);
  const context: ChatDigestContext = { state, userId, groupId, roomId, unreadAfter };
  const restored = useRef(memory?.read(context));
  const scrollRoot = () => root.current?.closest<HTMLElement>('.phase-sheet-body') || root.current?.closest<HTMLElement>('.content');
  let endpoint = '', configurationError = '';
  try { endpoint = aiEndpoint === undefined ? configuredChatAiEndpoint() : normalizeAiEndpoint(aiEndpoint); }
  catch (cause) { configurationError = cause instanceof Error ? cause.message : 'AI 서버 연결 설정을 확인해 주세요.'; }
  const generationUnavailable = aiRuntime.managed && !aiRuntime.capabilities?.chatConfigured;
  if (generationUnavailable) {
    endpoint = '';
    configurationError = aiRuntime.checking?'AI 연결 상태를 확인하고 있어요. 원문 모아보기는 바로 사용할 수 있어요.':'생성형 AI 요약 모델이 아직 연결되지 않았어요. 원문 모아보기는 바로 사용할 수 있어요.';
  }
  const browserSummary = !endpoint && browserChatSemanticAvailable;
  const sampleSummary = !endpoint && !browserSummary && sampleRequested;
  const connected = Boolean(endpoint || browserSummary || sampleSummary);
  const [aiSnapshot, setAiSnapshot] = useState<ChatAiSummarySnapshot | null>(() => {
    if (restored.current?.ai) return restored.current.ai;
    if (!sampleSummary) return null;
    try {
      const request = createChatAiSummaryRequest(context, { scope: initialScope, from: '', to: '' }, 'KEY_POINTS');
      return { request, output: reportChatSummaryOutput(context, request) };
    } catch { return null; }
  });
  const [taskDraft, setTaskDraft] = useState<ChatSummaryTaskDraft | null>(restored.current?.taskDraft || null);
  const [savedTaskItems, setSavedTaskItems] = useState<string[]>(restored.current?.savedTaskItems || []);
  const [mode, setMode] = useState<'ai' | 'originals'>(() => restored.current?.mode || (connected ? 'ai' : 'originals'));
  const [purpose, setPurpose] = useState<ChatAiSummaryPurpose>(restored.current?.purpose || 'KEY_POINTS');
  const [scope, setScope] = useState<ChatDigestScope>(restored.current?.filters.scope || initialScope);
  const [target, setTarget] = useState<'all' | 'person'>(restored.current?.filters.authorId ? 'person' : 'all');
  const [personId, setPersonId] = useState(restored.current?.filters.authorId || '');
  const [from, setFrom] = useState(restored.current?.filters.from || '');
  const [to, setTo] = useState(restored.current?.filters.to || '');
  const [snapshot, setSnapshot] = useState<ChatDigestSnapshot | null>(restored.current?.originals || null);
  const [limit, setLimit] = useState(restored.current?.limit || 12);
  const [conditionsOpen, setConditionsOpen] = useState(restored.current?.conditionsOpen || false);
  const [error, setError] = useState('');
  const filters: ChatDigestFilters = { scope, authorId: target === 'person' ? personId : undefined, from, to };
  const speakers = [...new Set(state.messages.filter(message => message.roomId === roomId && isChatDigestOriginal(message)).map(message => message.authorId))];
  let selectedCount = 0, selectedCharacters = 0, selectionError = '';
  let selectedSources: ReturnType<typeof selectChatDigestMessages> = [];
  try {
    selectedSources = selectChatDigestMessages(context, filters);
    selectedCount = selectedSources.length;
    selectedCharacters = selectedSources.reduce((sum, source) => sum + source.body.length, 0);
  }
  catch (cause) { selectionError = cause instanceof Error ? cause.message : '선택한 조건을 확인해 주세요.'; }
  const rangeTooLarge = selectedCount > MAX_CHAT_AI_MESSAGES || selectedCharacters > MAX_CHAT_AI_CHARACTERS;
  const aiSelectionError = selectionError || (rangeTooLarge ? '한 번에 대화 80개·12,000자까지 정리해요. 최근 대화나 기간을 선택해 주세요.' : '');
  const selectionRange = selectedSources.length ? `${timeLabel(selectedSources.at(-1)!.createdAt)}–${timeLabel(selectedSources[0].createdAt)}` : '';
  const currentView = useRef<{ context: ChatDigestContext; view: ChatSummaryViewState } | null>(null);
  currentView.current = { context, view: { mode, purpose, filters, originals: snapshot, ai: aiSnapshot, taskDraft, savedTaskItems, limit, conditionsOpen, scrollTop: restored.current?.scrollTop || 0 } };
  const remember = (patch: Partial<ChatSummaryViewState> = {}) => {
    const current = currentView.current!;
    memory?.write(current.context, { ...current.view, ...patch, scrollTop: scrollRoot()?.scrollTop || 0 });
  };
  useEffect(() => { remember(); }, [memory, mode, purpose, scope, target, personId, from, to, snapshot, aiSnapshot, taskDraft, savedTaskItems, limit, conditionsOpen, state, unreadAfter]);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (restored.current?.ai || restored.current?.originals) scrollRoot()?.scrollTo({ top: restored.current.scrollTop, behavior: 'instant' });
    });
    return () => { cancelAnimationFrame(frame); remember(); };
  }, [memory]);
  const followSource = (id: string) => { remember(); onSource(id); };
  const viewActivity = onViewActivity ? () => { remember(); onViewActivity(); } : undefined;
  const draftNotice = onDraftNotice ? (draft: { title: string; body: string }) => { remember(); onDraftNotice(draft); } : undefined;
  const projection = snapshot ? projectChatDigest(context, snapshot) : null;
  const stale = Boolean(snapshot && chatDigestSelectionKey(filters, unreadAfter) !== chatDigestSelectionKey(snapshot.filters, snapshot.unreadAfter));
  const groups = groupChatDigestSources(projection?.sources.slice(0, limit) ?? []);
  const collect = () => {
    try { setSnapshot(createChatDigest(context, filters)); setLimit(12); setConditionsOpen(false); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '대화를 모아보지 못했어요. 다시 확인해 주세요.'); }
  };
  const source = (messageId: string) => {
    if (!snapshot || !projectChatDigest(context, snapshot).sources.some(message => message.id === messageId)) { setError('원문이 바뀌었거나 접근할 수 없어요. 다시 모아보세요.'); return; }
    followSource(messageId);
  };
  const snapshotScope = snapshot ? `${scopeLabels[snapshot.filters.scope]}${snapshot.filters.scope === 'date' ? ` · ${snapshot.filters.from}~${snapshot.filters.to}` : ''} · ${snapshot.filters.authorId ? speakerName(context, snapshot.filters.authorId) : '전체 참여자'}` : '';

  return <section ref={root} className="conversation-digest" aria-labelledby={labelId}>
    <header className="conversation-digest-heading"><h3 id={labelId}>대화 정리</h3>{sampleSummary && <small>등록한 가상 대화와 미리 준비한 예시 요약이에요.</small>}{generationUnavailable ? <small role="status">{configurationError}{browserSummary?' 이 기기에서 핵심 원문 찾기도 가능해요.':''}</small> : !connected && <small>지금은 원문 모아보기를 사용할 수 있어요. AI 요약은 서버 연결 후 제공돼요.</small>}</header>
    <div className="conversation-summary-tabs" role="tablist" aria-label="대화 정리 방식" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'ai' : event.key === 'End' ? 'originals' : mode === 'ai' ? 'originals' : 'ai';
      setMode(next); document.getElementById(`${labelId}-tab-${next}`)?.focus();
    }}>{([['ai', 'AI 요약'], ['originals', '원문 모아보기']] as const).map(([id, label]) => <button type="button" key={id} id={`${labelId}-tab-${id}`} role="tab" aria-selected={mode === id} aria-controls={`${labelId}-panel-${id}`} tabIndex={mode === id ? 0 : -1} onClick={() => setMode(id)}>{label}</button>)}</div>
    <details className="conversation-digest-conditions" open={conditionsOpen} onToggle={event => setConditionsOpen(event.currentTarget.open)}>
      <summary><span><strong>정리 조건</strong><small>{scope === 'date' ? `${from || '시작일'}~${to || '종료일'}` : scopeLabels[scope]} · {target === 'person' ? personId ? speakerName(context, personId) : '참여자 선택' : '전체 참여자'}{mode === 'ai' ? ` · ${chatAiSummaryPurposes.find(item => item.id === purpose)?.label}` : ''}</small></span><ChevronDown size={18}/></summary>
      <div className="conversation-digest-filters">
      {mode === 'ai' && <label><span>요약 목적</span><select value={purpose} onChange={event => {
        const next = event.target.value as ChatAiSummaryPurpose; setPurpose(next);
        if (next === 'PERSON') { setTarget('person'); if (!personId) setPersonId(speakers[0] ?? ''); }
      }}>{chatAiSummaryPurposes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
      <div className="conversation-digest-target" role="group" aria-label="모아볼 발언자">
        <button type="button" aria-pressed={target === 'all'} onClick={() => { setTarget('all'); if (purpose === 'PERSON') setPurpose('KEY_POINTS'); setError(''); }}>전체 참여자</button>
        <button type="button" aria-pressed={target === 'person'} onClick={() => { setTarget('person'); if (!personId) setPersonId(speakers[0] ?? ''); setError(''); }}>특정인</button>
      </div>
      {target === 'person' && <label><span>발언한 참여자</span><select value={personId} onChange={event => { setPersonId(event.target.value); setError(''); }}><option value="">참여자 선택</option>{personId && !speakers.includes(personId) && <option value={personId}>선택한 참여자 · 발언 없음</option>}{speakers.map(id => <option value={id} key={id}>{speakerName(context, id)}</option>)}</select></label>}
      <label><span>대화 기간 · 한국 시각</span><select value={scope} onChange={event => { setScope(event.target.value as ChatDigestScope); setError(''); }}>{Object.entries(scopeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {scope === 'date' && <div className="conversation-digest-dates"><label><span>시작 날짜</span><input type="date" value={from} onChange={event => { setFrom(event.target.value); setError(''); }} /></label><label><span>종료 날짜</span><input type="date" value={to} onChange={event => { setTo(event.target.value); setError(''); }} /></label></div>}
      <p className="conversation-digest-meta" role="status">{selectionError || `선택한 조건의 발언 ${selectedCount}개`}</p>
      {scope === 'unread' && <p className="conversation-digest-meta">마지막 읽음 이후 내 발언도 함께 포함해요.</p>}
    </div>
    </details>
    {(mode === 'ai' ? aiSelectionError : selectionError) && <div className="conversation-summary-range" role="status"><p>{mode === 'ai' ? aiSelectionError : selectionError}</p>{rangeTooLarge && <div><button type="button" onClick={() => { setScope('latest'); setConditionsOpen(false); }}>최근 대화로 범위 바꾸기</button><button type="button" onClick={() => { setScope('date'); setConditionsOpen(true); }}>기간 직접 선택</button></div>}</div>}
    {scope === 'latest' && <p className="conversation-digest-meta" role="status">최근 발언 {selectedCount}개만 포함해요. {selectionRange} · 이전 대화는 기간을 선택해 확인할 수 있어요.</p>}
    <div hidden={mode !== 'ai'} id={`${labelId}-panel-ai`} role="tabpanel" aria-labelledby={`${labelId}-tab-ai`}><AiSummaryPanel active={mode === 'ai'} context={context} filters={filters} purpose={purpose} selectionError={aiSelectionError} selectedCount={selectedCount} sampleSummary={sampleSummary} browserSummary={browserSummary} endpoint={endpoint} configurationError={configurationError} fetcher={reviewAiFetch} onSource={followSource} onCreateTask={onCreateTask} onViewActivity={viewActivity} onDraftNotice={draftNotice}
      snapshot={aiSnapshot} onSnapshot={setAiSnapshot} taskDraft={taskDraft} onTaskDraft={setTaskDraft}
      savedTaskItems={savedTaskItems} onSavedTask={key => {
        const next = [...new Set([...savedTaskItems, key])];
        setSavedTaskItems(next); setTaskDraft(null); remember({ savedTaskItems: next, taskDraft: null });
      }}/></div>
    <div hidden={mode !== 'originals'} id={`${labelId}-panel-originals`} role="tabpanel" aria-labelledby={`${labelId}-tab-originals`}>
    {error && <p className="conversation-digest-error" role="alert">{error}</p>}
    {snapshot && projection && !projection.forbidden && <div className="conversation-digest-results">
      {stale && <p className="conversation-digest-status" role="status">조건이 바뀌었어요. 아래는 이전 조건의 결과예요. 선택한 대화를 다시 모아보세요.</p>}
      <div className="conversation-digest-result-meta"><strong>모아본 발언 {projection.sources.length}개</strong><span>{snapshotScope}</span><span>기준 시각 {timeLabel(snapshot.cutoff)} KST</span></div>
      {projection.removedCount > 0 && <p className="conversation-digest-status" role="status">원문이 수정·삭제된 {projection.removedCount}개 발언은 결과에서 제외했어요.</p>}
      {projection.newMessageCount > 0 && <div className="conversation-digest-refresh" role="status"><span>모아본 범위에 새 발언 {projection.newMessageCount}개가 있어요.</span><button type="button" disabled={Boolean(selectionError)} onClick={collect}>다시 모아보기</button></div>}
      {!projection.sources.length && <div className="conversation-digest-empty"><p>선택한 범위에 모아볼 원문이 없어요.</p><span>기간이나 참여자를 바꿔 다시 모아볼 수 있어요.</span></div>}
      {groups.map(group => <section className="conversation-digest-group" key={group.id}><h4>{group.label}</h4>{group.sources.map(message => <article className="conversation-digest-source" key={message.id}><div className="conversation-digest-meta">{speakerName(context, message.authorId)} · {timeLabel(message.createdAt)}</div><blockquote>{message.body}</blockquote><button type="button" aria-label={`${speakerName(context, message.authorId)}님의 원문 보기`} onClick={() => source(message.id)}>원문 보기</button></article>)}</section>)}
      {projection.sources.length > limit && <button type="button" className="conversation-digest-more" onClick={() => setLimit(current => current + 12)}>발언 더 보기 · 남은 {projection.sources.length - limit}개</button>}
      <p className="conversation-digest-meta">원문은 그대로 표시하며 결정·담당자·예약 상태를 판단하지 않아요. 읽음 위치와 일정도 바꾸지 않아요.</p>
    </div>}
    {!snapshot && <div className="conversation-digest-empty"><strong>필요한 대화부터 모아봐요</strong><p>{scopeLabels[scope]} · {target === 'person' ? '선택한 참여자' : '전체 참여자'} · 발언 {selectedCount}개</p><span>원문을 주제별로 모아 보여줘요. 결정·미정 여부를 AI가 판단한 결과는 아니에요.</span></div>}
    <div className="conversation-digest-actions"><button type="button" className="conversation-digest-collect" disabled={Boolean(selectionError)} onClick={collect}>{snapshot ? '선택한 대화 다시 모아보기' : '선택한 대화 모아보기'}</button></div>
    </div>

  </section>;
}

function AiSummaryPanel({ active, context, filters, purpose, selectionError, selectedCount, sampleSummary, browserSummary, endpoint, configurationError, fetcher, onSource, onCreateTask, onViewActivity, onDraftNotice, snapshot, onSnapshot, taskDraft, onTaskDraft, savedTaskItems, onSavedTask }: {
  active: boolean; context: ChatDigestContext; filters: ChatDigestFilters; purpose: ChatAiSummaryPurpose;
  selectionError: string; selectedCount: number; sampleSummary: boolean; browserSummary: boolean; endpoint: string; configurationError: string; fetcher?: typeof fetch; onSource: (messageId: string) => void;
  onCreateTask?: ConversationSummaryProps['onCreateTask']; onViewActivity?: () => void; onDraftNotice?: ConversationSummaryProps['onDraftNotice'];
  snapshot: ChatAiSummarySnapshot | null; onSnapshot: (value: ChatAiSummarySnapshot) => void;
  taskDraft: ChatSummaryTaskDraft | null; onTaskDraft: (value: ChatSummaryTaskDraft | null) => void;
  savedTaskItems: string[]; onSavedTask: (key: string) => void;
}) {
  const [generating, setGenerating] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  const [savingTask, setSavingTask] = useState(false);
  const pending = useRef<{ controller: AbortController; request: ChatAiSummaryRequest } | null>(null);
  const generation = useRef(0), live = useRef(true);
  const latest = useRef({ context, filters, purpose, active });
  latest.current = { context, filters, purpose, active };
  const selectionKey = chatDigestSelectionKey(filters, context.unreadAfter);
  const available = Boolean(endpoint || browserSummary || sampleSummary);
  useEffect(() => { live.current = true; return () => { live.current = false; generation.current += 1; pending.current?.controller.abort(); pending.current = null; }; }, []);
  useEffect(() => {
    if (pending.current && (!active || !projectChatAiRequest(context, pending.current.request, filters, purpose).available)) {
      generation.current += 1; pending.current.controller.abort(); pending.current = null; setGenerating(false);
      setStatus(active ? '조건이나 원문이 바뀌어 요청을 취소했어요. 다시 요약해 주세요.' : '요약 요청을 취소했어요.');
    }
  }, [active, selectionKey, purpose, context.state]);
  const projection = snapshot ? projectChatAiRequest(context, snapshot.request, filters, purpose) : null;
  const output = projection?.available ? snapshot?.output : null;
  const timePlaceNeedsReview = Boolean(output?.sections.some(section => section.kind === 'CHANGED'));
  const currentActivity = context.roomId.startsWith('activity:') ? context.state.activities.find(item => item.id === context.roomId.slice(9) && item.groupId === context.groupId) : undefined;
  const generate = async () => {
    setError(''); setStatus('');
    let request: ChatAiSummaryRequest;
    try { request = createChatAiSummaryRequest(context, filters, purpose); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '요약할 대화를 확인해 주세요.'); return; }
    pending.current?.controller.abort();
    const controller = new AbortController(), token = ++generation.current;
    pending.current = { controller, request }; setGenerating(true);
    try {
      const result = browserSummary ? await requestBrowserChatSummary(request, controller.signal)
        : sampleSummary ? reportChatSummaryOutput(context, request) : await requestChatAiSummary(endpoint, request, controller.signal, fetcher);
      if (!live.current || controller.signal.aborted || token !== generation.current) return;
      const current = latest.current;
      if (!current.active || !projectChatAiRequest(current.context, request, current.filters, current.purpose).available) {
        setStatus('조건이나 원문이 바뀌어 응답을 숨겼어요. 다시 요약해 주세요.'); return;
      }
      onSnapshot({ request, output: result, ...(browserSummary ? { engine: 'browser' } : {}) }); onTaskDraft(null);
    } catch (cause) {
      if (live.current && !controller.signal.aborted && token === generation.current) setError(cause instanceof Error ? cause.message : 'AI 요약을 받지 못했어요. 다시 시도해 주세요.');
    } finally {
      if (live.current && token === generation.current) { pending.current = null; setGenerating(false); }
    }
  };
  const cancel = () => {
    generation.current += 1; pending.current?.controller.abort(); pending.current = null; setGenerating(false); setStatus('요약 요청을 취소했어요.');
  };
  const source = (messageId: string) => {
    if (!snapshot || !projectChatAiRequest(context, snapshot.request, filters, purpose).available || !snapshot.request.payload.sources.some(item => item.id === messageId)) {
      setError('원문이 바뀌었거나 접근할 수 없어요. 다시 요약해 주세요.'); return;
    }
    onSource(messageId);
  };
  const citations = (ids: string[]) => {
    if (!snapshot) return null;
    const unique = [...new Set(ids)];
    const buttons = unique.map((id, index) => {
      const original = snapshot.request.payload.sources.find(message => message.id === id)!;
      return <button type="button" key={id} aria-label={`${speakerName(context, original.authorId)}님의 근거 원문 보기`} onClick={() => source(id)}>원문 {index + 1} · {speakerName(context, original.authorId)}</button>;
    });
    return unique.length > 1 ? <details className="conversation-summary-citation-group"><summary>원문 {unique.length}개<ChevronDown size={16}/></summary><div className="conversation-ai-citations" aria-label="요약의 원문 근거">{buttons}</div></details>
      : <div className="conversation-ai-citations" aria-label="요약의 원문 근거">{buttons}</div>;
  };
  return <div className="conversation-ai-panel" aria-busy={generating}>
    {currentActivity && <section className="conversation-ai-current" aria-label="현재 등록된 약속"><strong>현재 등록된 약속</strong><p>{currentActivity.date || '날짜 미정'}{currentActivity.startTime ? ` · ${currentActivity.startTime}${currentActivity.endTime ? `–${currentActivity.endTime}` : ''}` : ' · 시간 미정'}</p><p>{currentActivity.meetingPoint || '만날 장소 미정'}</p><small>{sampleSummary ? '아래 예시 요약은 가상 대화를 바탕으로 준비했어요. 등록된 일정도 함께 확인해 주세요.' : browserSummary ? '시간과 장소는 등록된 일정에서 확인해 주세요.' : '아래 AI 요약은 대화 해석이에요. 등록된 일정은 직접 확인한 뒤 변경해요.'}</small></section>}
    {output && snapshot && <div className="conversation-ai-results">
      <div className="conversation-digest-result-meta"><strong>{output.title}</strong><span>{scopeLabels[snapshot.request.payload.filters.scope]} · {chatAiSummaryPurposes.find(item => item.id === snapshot.request.payload.purpose)?.label} · 원문 {snapshot.request.payload.sources.length}개</span><span>기준 시각 {timeLabel(snapshot.request.payload.cutoff)} KST</span></div>
      {projection && projection.newMessageCount > 0 && <p className="conversation-digest-meta" role="status">새 발언 {projection.newMessageCount}개는 아직 포함하지 않았어요. 다시 요약하면 반영해요.</p>}
      {!output.sections.length && <p className="conversation-digest-meta" role="status">이 조건에 맞는 원문을 찾지 못했어요. 기간이나 요약 목적을 바꿔 보세요.</p>}
      {output.sections.map((section, sectionIndex) => <section className="conversation-ai-section" data-summary-kind={section.kind} key={sectionIndex}><h4>{section.heading}</h4>{onViewActivity && ['TIME_PLACE', 'CHANGED'].includes(section.kind || '') && <button type="button" className="conversation-ai-link" onClick={onViewActivity}>현재 약속의 일정·지도 보기</button>}<ul>{section.items.map((item, itemIndex) => section.kind === 'TIME_PLACE' && timePlaceNeedsReview && itemIndex > 0 ? null : <li key={itemIndex}><p>{section.kind === 'TIME_PLACE' && timePlaceNeedsReview ? '시간·장소의 변경 대화가 있어요. 현재 등록된 약속과 변경 원문을 함께 확인해 주세요.' : item.text}</p>{item.speakerId && !(section.kind === 'TIME_PLACE' && timePlaceNeedsReview) && <small className="conversation-summary-speaker">{item.volunteered ? '대화에서 맡겠다고 한 사람' : '관련 발언자'} · {speakerName(context, item.speakerId)}</small>}{citations(section.kind === 'TIME_PLACE' && timePlaceNeedsReview ? output.sections.filter(row => row.kind === 'CHANGED').flatMap(row => row.items.flatMap(value => value.sourceIds)) : item.sourceIds)}
        {snapshot.engine !== 'browser' && onCreateTask && ['PREPARATION', 'OPEN_QUESTIONS'].includes(section.kind || '') && (savedTaskItems.includes(snapshot.request.requestId + ':' + sectionIndex + ':' + itemIndex) ? <p className="conversation-summary-saved">준비 목록에 담았어요</p> : taskDraft?.section === sectionIndex && taskDraft.item === itemIndex
          ? <form className="conversation-summary-task" onSubmit={async event => {
            event.preventDefault();
            if (savingTask) return;
            setError(''); setSavingTask(true);
            try {
              const action = createSummaryTaskAction(context, snapshot, sectionIndex, itemIndex, taskDraft.title, taskDraft.assignSelf);
              if (await onCreateTask(action)) { onSavedTask(snapshot.request.requestId + ':' + sectionIndex + ':' + itemIndex); setStatus('준비 목록에 담았어요.'); }
              else setError('저장하지 못했어요. 원문과 입력을 확인해 주세요.');
            } catch (cause) { setError(cause instanceof Error ? cause.message : '준비 목록에 담지 못했어요.'); }
            finally { setSavingTask(false); }
          }}>
            <label>준비할 일<input maxLength={200} value={taskDraft.title} onChange={event => onTaskDraft({ ...taskDraft, title: event.target.value })}/></label>
            <label className="conversation-summary-task__check"><input type="checkbox" checked={taskDraft.assignSelf} onChange={event => onTaskDraft({ ...taskDraft, assignSelf: event.target.checked })}/>제가 맡을게요</label>
            <div><button type="button" onClick={() => onTaskDraft(null)}>취소</button><button type="submit" disabled={savingTask || !taskDraft.title.trim()}>{savingTask ? '저장 중…' : '확인하고 준비에 담기'}</button></div>
          </form>
          : <button type="button" className="conversation-ai-link" onClick={() => onTaskDraft({ section: sectionIndex, item: itemIndex, title: item.text.slice(0, 200), assignSelf: false })}>준비할 일로 담기</button>)}
      </li>)}</ul>{snapshot.engine !== 'browser' && onDraftNotice && <button type="button" className="conversation-summary-notice" disabled={section.kind === 'TIME_PLACE' && timePlaceNeedsReview} onClick={() => {
        try { onDraftNotice(createChatSummaryNoticeDraft(context, snapshot, sectionIndex, filters, purpose)); }
        catch (cause) { setError(cause instanceof Error ? cause.message : '공지 초안을 열지 못했어요.'); }
      }}>공지로 편집</button>}</section>)}
      {snapshot.engine !== 'browser' && <p className="conversation-digest-meta">AI 요약은 원문과 함께 확인해 주세요. 결정·담당자·예약이나 읽음 위치를 자동으로 바꾸지 않아요.</p>}
    </div>}
    {!available && <p className="conversation-ai-unavailable" role="status">{configurationError || 'AI 서버가 아직 연결되지 않았어요. 원문 모아보기는 바로 사용할 수 있어요.'}</p>}
    {available && !output && !selectedCount && <p className="conversation-digest-meta">현재 조건에 요약할 대화가 없어요. 위 정리 조건에서 기간이나 발언자를 바꿔 주세요.</p>}
    {endpoint && <p className="conversation-digest-meta">선택한 원문 {selectedCount}개를 연결된 AI 서버로 보내요. 요약에서 원문 근거를 확인할 수 있어요.</p>}
    {browserSummary && <p className="conversation-digest-meta">AI가 이 기기에서 핵심 원문을 골라요. 대화 내용은 기기 안에 머물러요.</p>}
    <div className="conversation-ai-actions"><button type="button" className="conversation-digest-collect" disabled={!available || generating || Boolean(selectionError) || !selectedCount} onClick={generate}>{browserSummary ? generating ? '핵심 원문 찾는 중…' : 'AI로 핵심 원문 뽑기' : sampleSummary ? '예시 요약 다시 확인하기' : generating ? 'AI 요약 만드는 중…' : snapshot && projection?.available ? 'AI 다시 요약하기' : 'AI 요약 만들기'}</button>{generating && <button type="button" onClick={cancel}>요청 취소</button>}</div>
    {generating && !browserSummary && <p className="conversation-digest-meta" role="status">선택한 대화를 요약하고 있어요. 화면을 나가면 요청을 취소해요.</p>}
    {status && <p className="conversation-digest-meta" role="status">{status}</p>}
    {error && <p className="conversation-digest-error" role="alert">{error}</p>}
    {snapshot && projection && !projection.available && <p className="conversation-digest-status" role="status">{projection.reason === 'sources' ? '원문이 수정·삭제되어 이전 AI 요약을 숨겼어요. 다시 요약해 주세요.' : '대화 범위나 목적이 바뀌어 이전 AI 요약을 숨겼어요. 다시 요약해 주세요.'}</p>}

  </div>;
}
