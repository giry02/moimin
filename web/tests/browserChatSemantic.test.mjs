import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { extractBrowserChatSummary, requestBrowserChatOriginals, requestBrowserChatSummary } from '../src/together/browserChatSemantic.ts';

const entries = [
  ['water', '엄마', '제가 우산이랑 물병을 챙겨 갈게요.'],
  ['duplicate', '엄마', '제가 우산이랑 물병을 챙겨 갈게요!'],
  ['meeting', '지훈', '사람들끼리 해운대역 2번 출구에서 오후 3시에 만나요.'],
  ['question', '승희', '당일 비가 오면 실내 식당을 예약할 수 있는지 아세요?'],
  ['reaction', '현아', 'ㅎㅎ'],
].map(([id, authorId, body]) => ({ id, authorId, body, createdAt: '2026-12-13T08:00:00Z', roomId: 'group:fixture' }));

const summary = (purpose, sources = entries) => ({
  schemaVersion: 1, feature: 'CHAT_SUMMARY', requestId: 'local-summary', scope: { userId: 'tester', groupId: 'fixture', roomId: 'group:fixture' },
  payload: { purpose, filters: { scope: 'all' }, sources, cutoff: '2026-12-14T00:00:00Z' },
});

const search = (question) => ({
  schemaVersion: 1, feature: 'CHAT_SEARCH', requestId: 'local-search', scope: { userId: 'tester', groupId: 'fixture', roomId: 'group:fixture' },
  payload: { question, filters: { scope: 'all' }, sources: entries, cutoff: '2026-12-14T00:00:00Z' },
});

test('device chat summary and semantic search select bounded original evidence without sending queries or messages', async t => {
  const fetched = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const asset = url.pathname.split('/').at(-1);
    assert.ok(['kor-static-embedding-64.safetensors', 'korean-tokenizer.json'].includes(asset));
    assert.equal(url.search, '');
    assert.equal(options.method, undefined);
    assert.equal(options.body, undefined);
    fetched.push(asset);
    return new Response(await readFile(url));
  });
  const signal = new AbortController().signal;
  const preparations = await requestBrowserChatSummary(summary('PREPARATION'), signal);
  const items = preparations.sections.flatMap(section => section.items);
  assert.ok(items.some(item => item.sourceIds[0] === 'water'));
  assert.ok(items.every(item => item.sourceIds[0] !== 'duplicate' && item.sourceIds.length === 1));
  for (const item of items) {
    const source = entries.find(entry => entry.id === item.sourceIds[0]);
    assert.equal(item.text, source.body);
    assert.equal(item.speakerId, source.authorId);
  }
  const questions = await requestBrowserChatSummary(summary('OPEN_QUESTIONS'), signal);
  assert.ok(questions.sections.flatMap(section => section.items).some(item => item.sourceIds[0] === 'question'));
  const person = await requestBrowserChatSummary(summary('PERSON', [entries[2]]), signal);
  assert.deepEqual(person.sections[0].items.map(item => item.speakerId), ['지훈']);
  const where = await requestBrowserChatOriginals(search('해운대역에서 언제 모이나요?'), signal);
  assert.equal(where.sourceIds[0], 'meeting');
  assert.equal(where.answer, '');
  const paraphrase = await requestBrowserChatOriginals(search('만나는 시각은?'), signal);
  assert.equal(paraphrase.sourceIds[0], 'meeting');
  assert.deepEqual(await requestBrowserChatOriginals(search('화성 궤도선 연료는 얼마나 필요해?'), signal), { answer: '', sourceIds: [], unknown: true });
  assert.deepEqual(await requestBrowserChatOriginals(search('🦄'), signal), { answer: '', sourceIds: [], unknown: true });
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(requestBrowserChatSummary(summary('KEY_POINTS'), stopped.signal), { name: 'AbortError' });
  assert.equal(fetched.length, 2, 'Inference reused only the static model and tokenizer');
});

test('a topic with no related originals reports an empty selection', () => {
  const unorderedSpeech = entries.slice(-1);
  const model = { encode: () => new Float32Array(64) };
  assert.deepEqual(extractBrowserChatSummary(model, summary('PREPARATION', unorderedSpeech)).sections, []);
});
