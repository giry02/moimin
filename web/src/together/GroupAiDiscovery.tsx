import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, Search, Sparkles } from 'lucide-react';
import { GROUP_SEARCH_AI_CANDIDATE_LIMIT, requestGroupSearchAi, type GroupSearchAiCandidate } from '../planningAiService';
import type { PublicGroupDiscoveryCard } from './groupDiscoveryModel';
import { getGroupSubtopic } from './groupTaxonomy';
import './group-ai-discovery.css';

const examples = ['서면에서 처음 가기 좋은 독서 모임', '부산에서 바다 보며 사진 찍는 모임'];
type SearchResult =
  | { state: 'idle' | 'loading' }
  | { state: 'error'; message: string }
  | { state: 'done'; ids: string[] };
export type GroupAiSearchSnapshot = { prompt: string; matchedIds?: string[] };

function publicCandidate(group: PublicGroupDiscoveryCard): GroupSearchAiCandidate {
  const { id, name, region, district, neighborhood, introduction, welcome, topics, subtopics, nextActivity } = group;
  return {
    id, name: name.slice(0, 100), region: region.slice(0, 60),
    district: district.slice(0, 60), neighborhood: neighborhood?.slice(0, 60),
    introduction: [introduction.trim(), welcome.trim()].filter(Boolean).join(' ').slice(0, 240),
    topics: topics.slice(0, 8),
    subtopics: subtopics?.flatMap(id => getGroupSubtopic(id)?.label ?? '').filter(Boolean).slice(0, 8),
    ...(nextActivity ? { nextActivity: { title: nextActivity.title.slice(0, 100), date: nextActivity.date, startTime: nextActivity.startTime } } : {}),
  };
}

export default function GroupAiDiscovery({ endpoint, groups, initial, onRemember, onClose, renderGroup }: {
  endpoint: string;
  groups: PublicGroupDiscoveryCard[];
  initial?: GroupAiSearchSnapshot;
  onRemember?: (snapshot: GroupAiSearchSnapshot) => void;
  onClose: () => void;
  renderGroup: (group: PublicGroupDiscoveryCard) => ReactNode;
}) {
  const heading = useId();
  const promptLabel = useId();
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [result, setResult] = useState<SearchResult>(() => initial?.matchedIds ? { state: 'done', ids: initial.matchedIds } : { state: 'idle' });

  useEffect(() => () => active.current?.abort(), []);
  const changePrompt = (value: string) => {
    active.current?.abort();
    active.current = null;
    onRemember?.({ prompt: value });
    setPrompt(value);
    setResult({ state: 'idle' });
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sentence = prompt.trim();
    if (!sentence || active.current) return;
    input.current?.blur();
    const candidates = groups.slice(0, GROUP_SEARCH_AI_CANDIDATE_LIMIT).map(publicCandidate);
    const complete = (ids: string[]) => {
      setResult({ state: 'done', ids });
      onRemember?.({ prompt, matchedIds: ids });
    };
    if (!candidates.length) { complete([]); return; }
    const request = new AbortController();
    active.current = request;
    setResult({ state: 'loading' });
    try {
      const response = await requestGroupSearchAi(endpoint, { prompt: sentence, candidates }, request.signal);
      if (!request.signal.aborted) complete(response.groupIds);
    } catch (error) {
      if (!request.signal.aborted) setResult({
        state: 'error',
        message: error instanceof Error ? error.message : '검색하지 못했어요. 잠시 뒤 다시 시도해 주세요.',
      });
    } finally {
      if (active.current === request) active.current = null;
    }
  };

  // Render only current public, recruiting cards after the request completes.
  const byId = new Map(groups.map(group => [group.id, group]));
  const matches = result.state === 'done' ? result.ids.flatMap(id => byId.get(id) ?? []) : [];

  return <section className="gd-ai-search" aria-labelledby={heading}>
    <header className="gd-ai-header">
      <h2 id={heading}><Sparkles size={19} aria-hidden="true"/>AI로 모임 찾기</h2>
      <button type="button" className="gd-ai-exit" onClick={onClose}><ArrowLeft size={16} aria-hidden="true"/>둘러보기</button>
    </header>
    <form className="gd-ai-form" onSubmit={submit}>
      <label id={promptLabel} htmlFor={`${promptLabel}-input`}>어떤 모임을 찾으세요?</label>
      <div className="gd-ai-fields">
        <input id={`${promptLabel}-input`} ref={input} type="search" placeholder="예: 서면에서 책 읽는 모임" value={prompt}
          maxLength={300} enterKeyHint="search" onChange={event => changePrompt(event.target.value)}/>
        <button type="submit" aria-label="AI로 찾기" disabled={!prompt.trim() || result.state === 'loading'}><Search size={17} aria-hidden="true"/>찾기</button>
      </div>
    </form>
    {result.state === 'idle' && <div className="gd-ai-examples" aria-label="검색 예시">
      {examples.map(example => <button type="button" key={example} onClick={() => { changePrompt(example); input.current?.focus(); }}>{example}</button>)}
    </div>}
    {result.state === 'loading' && <p className="gd-ai-feedback" role="status">공개 모집 중인 모임을 비교하고 있어요.</p>}
    {result.state === 'error' && <p className="gd-ai-feedback" role="alert">{result.message}</p>}
    {result.state === 'done' && <section className="gd-ai-results" aria-label="AI 모임 검색 결과">
      {matches.length ? <>
        <h3 aria-live="polite">조건에 맞는 모임 <span>{matches.length}개</span></h3>
        <div className="gd-result-list">{matches.map(renderGroup)}</div>
      </> : <div className="gd-ai-feedback" role="status"><strong>조건에 맞는 공개 모임을 찾지 못했어요.</strong><p>지역을 넓히거나 날짜·관심사 조건을 줄여 보세요.</p></div>}
    </section>}
  </section>;
}
