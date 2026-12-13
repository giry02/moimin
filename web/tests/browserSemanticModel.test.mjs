import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { loadBrowserSemanticModel } from '../src/browserSemanticModel.ts';

test('the pinned Korean model loads once, retries an interrupted load, and embeds text locally', async t => {
  const fetched = [];
  let unavailable = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const name = url.pathname.split('/').at(-1);
    assert.equal(url.protocol, 'file:');
    assert.ok(['kor-static-embedding-64.safetensors', 'korean-tokenizer.json'].includes(name));
    assert.deepEqual(options, { cache: 'force-cache', redirect: 'error' });
    fetched.push(name);
    return unavailable ? new Response(null, { status: 503 }) : new Response(await readFile(url));
  });
  await assert.rejects(loadBrowserSemanticModel(), /could not be loaded/);
  unavailable = false;
  const [model, shared] = await Promise.all([loadBrowserSemanticModel(), loadBrowserSemanticModel()]);
  assert.equal(model, shared);
  assert.equal(await loadBrowserSemanticModel(), model);
  assert.equal(fetched.length, 4);

  const query = model.encode('바닷가에서 사진 찍고 싶어요');
  const photo = model.encode('해안 풍경을 카메라로 담는 산책');
  const other = model.encode('독립 영화 보고 감상 나누기');
  const dot = (left, right) => left.reduce((sum, value, index) => sum + value * right[index], 0);
  assert.equal(query.length, 64);
  assert.ok(Math.abs(Math.hypot(...query) - 1) < 0.00001);
  assert.ok(dot(query, photo) > dot(query, other) + 0.1);
  assert.deepEqual(model.encode(' 🦄 '), new Float32Array(64));
  assert.deepEqual(model.encode(' '), new Float32Array(64));
  assert.equal(fetched.length, 4, 'Encoding does not issue requests');
});
