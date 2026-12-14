import type { BrowserSemanticModel } from '../browserSemanticModel.ts';
import type { ChatAiSummaryOutput, ChatAiSummaryRequest } from './chatAiSummary.ts';
import type { ChatDigestSource } from './chatDigest.ts';
import type { ChatSearchAnswer, ChatSearchRequest } from './chatSearch.ts';

export const browserChatSemanticAvailable = import.meta.env?.VITE_BROWSER_SEMANTIC_SEARCH === '1';

const topics = {
  PREPARATION: {
    title: '준비 관련 원문',
    cue: '준비물 챙겨오기 지참 물병 돗자리 우산 보조 배터리 준비 가방 옷 간식',
    words: /준비물|챙겨|챙길|챙기|지참|가져[가오올갈]|돗자리|보조\s*배터리|물병/u,
  },
  OPEN_QUESTIONS: {
    title: '확인 관련 원문',
    cue: '확인이 필요 아직 미정 궁금한 질문 문의 예약 가능 여부 언제 결정 응답',
    words: /[?？]|확인|알아보|알아볼|문의|미정|가능한지|가능할|어떨까|정해졌/u,
  },
};

function dot(left: Float32Array, right: Float32Array): number {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

function candidates(model: BrowserSemanticModel, sources: ChatDigestSource[]) {
  const seen = new Set<string>();
  return sources.flatMap((source, index) => {
    const text = source.body.trim();
    const key = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [{ source, text, key, index, vector: model.encode(text) }];
  });
}

type Candidate = ReturnType<typeof candidates>[number];

function diverseSelection<T extends { vector: Float32Array; score: number }>(ordered: T[], limit: number): T[] {
  const selected: T[] = [];
  for (const candidate of ordered) {
    if (selected.length === limit) break;
    if (selected.every(item => dot(candidate.vector, item.vector) < 0.92)) selected.push(candidate);
  }
  return selected;
}

function centroidRelevance(items: Candidate[]) {
  return items.map(item => items.reduce((total, row) => total + dot(item.vector, row.vector), 0) / items.length);
}

export function extractBrowserChatSummary(model: BrowserSemanticModel, request: ChatAiSummaryRequest): ChatAiSummaryOutput {
  const { purpose, sources } = request.payload;
  const entries = candidates(model, sources);
  const topic = purpose === 'PREPARATION' || purpose === 'OPEN_QUESTIONS' ? topics[purpose] : null;
  const substantial = entries.filter(item => item.key.replaceAll(' ', '').length >= 9);
  const pool = topic ? entries : substantial.length ? substantial : entries;
  const cue = topic && model.encode(topic.cue);
  const shared = cue ? [] : centroidRelevance(pool);
  const ranked = pool.map((item, index) => {
    const relevance = cue ? dot(item.vector, cue) : shared[index];
    const directMatch = Boolean(topic?.words.test(item.text));
    return { ...item, score: relevance + (directMatch ? 0.4 : 0), relevant: !topic || directMatch || relevance >= 0.49 };
  }).filter(item => item.relevant).sort((a, b) => b.score - a.score || a.index - b.index);
  const items = diverseSelection(ranked, 5).sort((a, b) => b.index - a.index).map(({ source, text }) => ({
    text: text.length <= 1200 ? text : text.slice(0, 1199).trimEnd() + '…', sourceIds: [source.id], speakerId: source.authorId,
  }));
  return {
    title: topic?.title ?? (purpose === 'PERSON' ? '선택한 참여자의 핵심 원문' : '핵심 원문'),
    sections: items.length ? [{ heading: '골라낸 대화', items }] : [],
  };
}

const questionWords = new Set(['무엇', '누가', '했어', '했나요', '어디', '어디야', '언제', '얼마', '알려줘', '알려주세요', '뭐야', '있어', '있나요', '이야']);

function queryTerms(question: string): string[] {
  const words = question.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return [...new Set(words.map(word => word.replace(/([가-힣]{2,})(에서|부터|까지|으로|이랑|에게|은|는|을|를|이|가)$/u, '$1'))
    .filter(word => !questionWords.has(word)))];
}

export function searchBrowserChatOriginals(model: BrowserSemanticModel, request: ChatSearchRequest): ChatSearchAnswer {
  const { sources, question } = request.payload;
  const query = model.encode(question);
  const terms = queryTerms(question);
  const ranked = candidates(model, sources).flatMap(item => {
    const similarity = dot(item.vector, query);
    const overlap = terms.filter(term => item.key.includes(term)).length;
    if (similarity < 0.44 && !overlap) return [];
    return [{ ...item, score: similarity + Math.min(0.35, overlap * 0.17) }];
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  const minimum = Math.max(0.34, (ranked[0]?.score ?? 1) - 0.24);
  const sourceIds = diverseSelection(ranked.filter(item => item.score >= minimum), 5).map(item => item.source.id);
  return { answer: '', sourceIds, unknown: sourceIds.length === 0 };
}

async function loadModel(signal: AbortSignal): Promise<BrowserSemanticModel> {
  signal.throwIfAborted();
  try {
    const { loadBrowserSemanticModel } = await import('../browserSemanticModel.ts');
    const model = await loadBrowserSemanticModel();
    signal.throwIfAborted();
    return model;
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('이 기기에서 대화 모델을 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.', { cause });
  }
}

export async function requestBrowserChatSummary(request: ChatAiSummaryRequest, signal: AbortSignal): Promise<ChatAiSummaryOutput> {
  return extractBrowserChatSummary(await loadModel(signal), request);
}

export async function requestBrowserChatOriginals(request: ChatSearchRequest, signal: AbortSignal): Promise<ChatSearchAnswer> {
  return searchBrowserChatOriginals(await loadModel(signal), request);
}
