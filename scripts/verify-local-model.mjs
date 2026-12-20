import assert from 'node:assert/strict';
import { createStructuredModelClient } from '../web/server/planningAiGateway.mjs';

const port = Number(process.env.MOIMIN_LOCAL_AI_PORT || '11435');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid MOIMIN_LOCAL_AI_PORT');
const origin = `http://127.0.0.1:${port}`;
const model = 'moimin-local-qwen3';
const deadline = Date.now() + 90_000;
let ready = false;
while (Date.now() < deadline) {
  try {
    const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2000) });
    ready = response.ok && (await response.json()).status === 'ok';
    if (ready) break;
  } catch { /* model is still loading */ }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
if (!ready) throw new Error('Local model is unavailable. Run scripts/start-local-ai.ps1.');
const list = await fetch(`${origin}/v1/models`, { signal: AbortSignal.timeout(5000) });
assert(list.ok && (await list.json()).data.some(row => row.id === model), 'Unexpected model alias');
const generate = createStructuredModelClient({ modelUrl: `${origin}/v1/chat/completions`, model });
const start = performance.now();
const result = await generate({
  name: 'local_model_connection_check',
  instruction: '질문에 대한 답을 제공된 근거에서만 찾아 짧은 한국어로 쓰세요. 근거 번호를 refs에 담으세요. 근거에 없는 사실은 쓰지 마세요.',
  schema: { type: 'object', additionalProperties: false, required: ['answer','refs'], properties: {
    answer: { type: 'string', minLength: 1, maxLength: 180 },
    refs: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer', minimum: 1, maximum: 2 } },
  } },
  data: { question: '어디에서 몇 시에 만나나요?', sources: [
    { ref: 1, kind: 'notice', excerpt: '오후 3시 부산역 2번 출구에서 만나요.' },
    { ref: 2, kind: 'message', excerpt: '간식과 물병을 가져갑니다.' },
  ] },
  outputTokens: 192,
  signal: AbortSignal.timeout(90_000),
  privateData: true,
});
assert(typeof result.answer === 'string' && /부산역/.test(result.answer) && /(오후\s*3시|15시|15:00)/.test(result.answer), 'Model did not ground the meeting place/time');
assert.deepEqual(result.refs, [1], 'Model cited an unrelated source');
console.log(JSON.stringify({ status: 'pass', model, generationMs: Math.round(performance.now() - start), result }, null, 2));
