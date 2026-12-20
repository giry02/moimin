import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createSemanticKnowledge, semanticMatchThreshold, semanticModelName, semanticModelRevision } from '../server/local/semantic-knowledge.mjs';

const knowledge = createSemanticKnowledge();

test('real pinned local Korean embeddings distinguish semantically related records with no lexical overlap', t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Local semantic inference must never use a network request'); });
  assert.equal(knowledge.available, true);
  assert.equal(knowledge.dimensions, 64);
  assert.equal(knowledge.name, semanticModelName);
  assert.equal(knowledge.revision, semanticModelRevision);
  const question = '바닷가에서 사진 찍고 싶어요';
  const related = '해안 풍경을 카메라로 담는 산책';
  const unrelated = '독립 영화 보고 감상 나누기';
  const query = knowledge.forQuery(question);
  assert.ok(query);
  const best = query.match(related);
  assert.equal(best.excerpt, related);
  assert.ok(best.similarity >= semanticMatchThreshold);
  assert.ok(best.similarity > query.similarity(unrelated) + 0.1);
  assert.ok(query.similarity(question) > 0.99999);
  assert.equal(knowledge.forQuery(' 🦄 '), null);
  assert.equal(knowledge.forQuery(''), null);
  assert.equal(knowledge.forQuery('가'.repeat(501)), null);
});

test('semantic retrieval locates matching excerpts in long authorized records and bounds each request', () => {
  const question = '해안 풍경을 카메라로 담는 산책';
  const query = knowledge.forQuery(question);
  const long = '독립 영화 감상 나누기 '.repeat(600) + question.repeat(35);
  const best = query.match(long);
  assert.ok(best.similarity >= semanticMatchThreshold);
  assert.match(best.excerpt, /해안 풍경을 카메라로/);
  assert.ok(best.excerpt.length <= 700);
  for (let index = 0; index < 511; index++) assert.ok(query.similarity(question) > 0.99999);
  assert.deepEqual(query.match(question), { similarity: 0, excerpt: '' });
  // One request's bound and scores cannot alter another caller's query.
  assert.ok(knowledge.forQuery(question).similarity(question) > 0.99999);
});

test('missing assets fall back to the existing structured retrieval without a network request', t => {
  let errors = 0;
  t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected fetch'); });
  const missing = createSemanticKnowledge({ assetDirectory: fileURLToPath(new URL('./fixture-intentionally-missing-semantic/', import.meta.url)), onError() { errors++; } });
  assert.equal(missing.forQuery('회식 장소 추천'), null);
  assert.equal(missing.available, false);
  assert.equal(errors, 1);
});
