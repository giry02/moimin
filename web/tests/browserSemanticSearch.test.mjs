import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { searchLocalGroups } from '../src/browserSemanticSearch.ts';
import { createDiscoveryCatalog } from '../src/together/discoveryExamples.ts';

const catalogue = createDiscoveryCatalog([]);
const candidates = catalogue.groups.filter(group => group.discovery.recruitment === 'OPEN').map(group => ({
  id: group.id,
  name: group.name,
  region: group.region,
  district: group.discovery.district,
  topics: group.discovery.topics,
  introduction: `${group.introduction} ${group.discovery.welcome}`.slice(0, 110),
  nextActivity: catalogue.activities.find(activity => activity.id === `${group.id}-next`),
}));

test('on-device group discovery uses the embedded model and respects explicit city, district and hobby', async t => {
  const files = [];
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.protocol, 'file:');
    assert.match(url.pathname, /assets\/semantic-search\//u);
    files.push(url.pathname.split('/').at(-1));
    return new Response(await readFile(url));
  });

  assert.deepEqual(await searchLocalGroups('제주에서 실내 독서 모임', candidates), []);
  assert.deepEqual(await searchLocalGroups('서울에서 책 읽는 모임', candidates), []);
  assert.deepEqual(files, [], 'Unavailable explicit conditions do not load or call the model');
  assert.deepEqual(await searchLocalGroups('서면에서 처음 가기 좋은 독서 모임', candidates), ['discovery-busan-books']);
  assert.deepEqual(await searchLocalGroups('광안리 근처 커피 마시는 모임', candidates), ['discovery-gwangan-cafe']);
  assert.equal((await searchLocalGroups('부산에서 바닷가 풍경을 렌즈로 담고 싶어요', candidates))[0], 'discovery-yeongdo-photo');
  assert.equal((await searchLocalGroups('부산에서 영어로 서로 이야기 나누며 익히고 싶어요', candidates))[0], 'discovery-busan-language');
  assert.deepEqual(files.sort(), ['kor-static-embedding-64.safetensors', 'korean-tokenizer.json']);
});
