import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Search, Sparkles } from 'lucide-react';
import { askRoomKnowledge, roomKnowledgeError, ROOM_KNOWLEDGE_QUESTION_LIMIT, type RoomKnowledgeEvidence, type RoomKnowledgeMode, type RoomKnowledgeResult, type RoomKnowledgeScope } from './roomKnowledge';
import { useAiRuntimeStatus } from '../aiRuntimeStatus';
import { DAILY_AI_LIMIT_MESSAGE } from '../serviceRequest';
import './room-knowledge.css';

interface Props {
  scope: RoomKnowledgeScope;
  onOpenEvidence: (evidence: RoomKnowledgeEvidence) => boolean;
}
const kindLabels: Record<RoomKnowledgeEvidence['kind'], string> = { message: '대화', notice: '공지', post: '게시글', appointment: '약속 일정', place:'추천 장소', budget:'예상 비용' };
const timeLabel = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Seoul' }).format(new Date(value))
  : '';

export default function RoomKnowledgePanel({ scope, onOpenEvidence }: Props) {
  const aiRuntime = useAiRuntimeStatus();
  const answerAvailable = !aiRuntime.managed || Boolean(aiRuntime.capabilities?.roomAnswerConfigured);
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<RoomKnowledgeResult | null>(null);
  const [busy, setBusy] = useState<RoomKnowledgeMode | null>(null);
  const [error, setError] = useState('');
  const [sourceError, setSourceError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (result) resultRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [result]);

  async function submit(mode: RoomKnowledgeMode) {
    if (pending.current || !question.trim()) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(mode); setError(''); setResult(null); setSourceError('');
    try {
      const response = await askRoomKnowledge(scope, question, mode, request.signal);
      if (!request.signal.aborted) setResult(response);
    } catch (cause) {
      if (!request.signal.aborted) setError(roomKnowledgeError(cause));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        if (!request.signal.aborted) setBusy(null);
      }
    }
  }

  const changeQuestion = (value: string) => {
    setQuestion(value); setResult(null); setError(''); setSourceError('');
  };
  const openSource = (evidence: RoomKnowledgeEvidence) => {
    setSourceError(onOpenEvidence(evidence) ? '' : '현재 화면에 불러온 원문이 아니거나 원문이 변경되었어요. 위 근거를 확인하고 기존 대화·게시판 목록에서 이전 기록을 찾아 주세요.');
  };
  return <section className="room-knowledge" aria-label="모임 기록에 질문">
    <div className="room-knowledge-intro"><h3>모임 기록에 질문하기</h3><p>이 공간의 최근 30일 대화·공지·게시글과 현재 약속 정보 및 모임의 장소·비용 기록을 확인해요.</p></div>
    <label className="room-knowledge-question"><span>무엇이 궁금하세요?</span><textarea rows={3} maxLength={ROOM_KNOWLEDGE_QUESTION_LIMIT} value={question} disabled={!!busy}
      placeholder="예: 이번 약속 시간과 준비물은 무엇인가요?" onChange={event => changeQuestion(event.target.value)}/></label>
    <div className="room-knowledge-examples" role="group" aria-label="질문 예시">
      {['이번 약속 시간과 장소는?', '준비하거나 확인할 것은?', '최근 공지는 무엇인가요?', '이번 모임 8명 식사 장소와 예상 비용은?'].map(example => <button key={example} type="button" disabled={!!busy} onClick={() => changeQuestion(example)}>{example}</button>)}
    </div>
    <div className="room-knowledge-actions">
      <button type="button" disabled={!!busy || !question.trim()} onClick={() => void submit('retrieve')}><Search size={17} aria-hidden="true"/>기록 찾기</button>
      <button type="button" className="room-knowledge-answer" disabled={!!busy || !question.trim() || !answerAvailable} onClick={() => void submit('answer')}><Sparkles size={17} aria-hidden="true"/>AI 답변 받기</button>
    </div>
    <p className="room-knowledge-note" role={!answerAvailable?'status':undefined}>{answerAvailable?'AI 답변을 요청하면 질문과 관련 기록 일부를 설정된 AI 모델에 전달해요. 기록 찾기는 모임 서버에서 처리해요.':`${aiRuntime.checking?'AI 연결 상태를 확인하고 있어요.':'생성형 AI 답변 모델이 아직 연결되지 않았어요.'} 기록 찾기로 대화, 일정, 준비물과 원문을 확인할 수 있어요.`}</p>
    {busy && <p className="room-knowledge-loading" role="status"><span aria-hidden="true"/>{busy === 'answer' ? '관련 기록을 찾아 답변을 준비하는 중…' : '관련 기록을 찾는 중…'}</p>}
    {error && <p className="room-knowledge-error" role="alert">{error}</p>}
    {result && <div ref={resultRef} className="room-knowledge-result" aria-live="polite">
      <div className="room-knowledge-heading"><h4>{result.mode === 'generated' ? 'AI 답변' : '기록 검색 결과'}</h4>
        {result.mode === 'generated' && <small>아래 근거 확인</small>}</div>
      {result.answer && <p className="room-knowledge-answer-text">{result.answer}</p>}
      {result.reason === 'MODEL_NOT_CONFIGURED' && <p className="room-knowledge-note">이 방의 AI 답변이 아직 연결되지 않았어요. 찾은 기록을 확인할 수 있어요.</p>}
      {['MODEL_UNAVAILABLE','MODEL_BUSY','INVALID_MODEL_RESULT','INSUFFICIENT_MODEL_EVIDENCE','DAILY_AI_LIMIT'].includes(result.reason || '') && <p className="room-knowledge-note">{result.reason === 'DAILY_AI_LIMIT' ? DAILY_AI_LIMIT_MESSAGE + ' 관련 기록을 확인해 주세요.' : 'AI 답변을 확정하지 못했어요. 관련 기록을 먼저 보여드려요.'}</p>}
      {result.reason === 'SOURCE_CHANGED' && <p className="room-knowledge-note">기록이 변경되어 질문을 다시 보내 주세요.</p>}
      {result.evidence.length ? <><h4>찾은 근거 {result.evidence.length}개</h4><ol className="room-knowledge-evidence">
        {result.evidence.map(evidence => <li key={evidence.kind + ':' + evidence.id}><small>{kindLabels[evidence.kind]}{timeLabel(evidence.createdAt) ? ' · ' + timeLabel(evidence.createdAt) : ''}</small><strong>{evidence.label}</strong>
          <blockquote>{evidence.excerpt}</blockquote>{evidence.kind !== 'budget' && <button type="button" onClick={() => openSource(evidence)}>{evidence.kind==='place'?'장소 상세 보기':'원문 열기'}<ArrowUpRight size={15} aria-hidden="true"/></button>}</li>)}</ol></>
        : <p className="room-knowledge-note">관련 기록이 없어요. 질문에 장소나 날짜, 사람 이름을 추가해 보세요.</p>}
      {sourceError && <p className="room-knowledge-error" role="status">{sourceError}</p>}
    </div>}
  </section>;
}
