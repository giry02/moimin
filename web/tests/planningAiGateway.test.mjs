import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cloudflareWorkersAiEndpoint, cloudflareWorkersAiModel, createPlanningAiHandler, createStructuredModelClient } from '../server/planningAiGateway.mjs';

const origin = 'http://127.0.0.1:5210';
const modelUrl = 'http://127.0.0.1:8120/v1/chat/completions';
const places = [
  { id: 'busan-coffee', name: '해변 커피', area: '부산 해운대', kind: 'CAFE', tags: ['바다'], lat: 35.1592, lng: 129.159 },
  { id: 'busan-park', name: '해안 공원', area: '부산 수영', kind: 'LANDMARK', lat: 35.15869, lng: 129.12071 },
  { id: 'private-hotel', name: '개인 여행 기록의 숙소', area: '부산', kind: 'STAY', personal: true },
];

const response = (output, finish_reason = 'stop') => Response.json({ choices: [{ finish_reason, message: { content: JSON.stringify(output) } }] });
const prompt = '가족과 부산 바닷가에서 이틀 보내고 싶어요.';
const placeRequest = { schemaVersion: 1, feature: 'PLACE_SEARCH', requestId: 'place-test', region: '부산', prompt, eligiblePlaceIds: ['busan-park', 'busan-coffee'] };
const groupRequest = { schemaVersion: 1, feature: 'GROUP_DRAFT', requestId: 'group-test', region: '부산', prompt: '해변 사진 모임을 열고 싶어요.', topics: ['PHOTO', 'OUTDOOR'] };
const tripRequest = {
  schemaVersion: 1, feature: 'TRIP_DRAFT', requestId: 'trip-test', dayCount: 2, region: '부산', prompt,
  eligiblePlaceIds: ['busan-coffee', 'busan-park'],
  conditions: { purpose: 'TRIP', topics: ['FAMILY', 'WALK'], people: 4, transport: 'WALK', budgetPerPerson: 100_000, walkingLimitMinutes: 60, notes: '카페와 바다 산책' },
};

test('Workers AI uses the official synchronous zero-retention model endpoint and native JSON schema format', async () => {
  const account = 'a'.repeat(32);
  const modelUrl = cloudflareWorkersAiEndpoint(account);
  const options = { modelUrl, model: cloudflareWorkersAiModel, apiKey: 'server-test-token', provider: 'cloudflare-workers-ai' };
  const schema = { type: 'object', properties: { refs: { type: 'array', items: { type: 'integer' } } }, required: ['refs'] };
  const input = { name: 'room_knowledge', instruction: '기록을 요약하세요.', schema, data: { sources: ['준비물 우산'] }, outputTokens: 420, privateData: true };
  for (const result of [{ refs: [1] }, JSON.stringify({ refs: [1] })]) {
    const generate = createStructuredModelClient({ ...options, fetchImpl: async (url, init) => {
      assert.equal(url, `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${cloudflareWorkersAiModel}`);
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer server-test-token');
      const body = JSON.parse(init.body);
      assert.equal(body.stream, false);
      assert.equal(body.max_tokens, 420);
      assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: schema });
      assert.equal(body.model, undefined);
      assert.equal(body.chat_template_kwargs, undefined);
      assert.deepEqual(JSON.parse(body.messages[1].content), input.data);
      return Response.json({ success: true, result: { response: result } });
    } });
    assert.deepEqual(await generate(input), { refs: [1] });
  }
  for (const endpoint of [modelUrl.replace('api.cloudflare.com', 'unexpected.test'), modelUrl + '?redirect=1', modelUrl.replace('https:', 'http:')]) {
    assert.throws(() => createStructuredModelClient({ ...options, modelUrl: endpoint }), /official Workers AI/u);
  }
  assert.throws(() => createStructuredModelClient({ ...options, apiKey: '' }), /server API token/u);
  assert.throws(() => cloudflareWorkersAiEndpoint('not-an-account'), /account ID/u);
  for (const result of [
    { success: false, result: { response: { refs: [1] } } },
    { success: true, result: { response: '{"refs":[1]' } },
    { success: true, result: { response: { refs: [1] }, finish_reason: 'length' } },
  ]) {
    const generate = createStructuredModelClient({ ...options, fetchImpl: async () => Response.json(result) });
    await assert.rejects(generate(input), { code: 'INVALID_MODEL_RESULT' });
  }
});

async function serve(t, mockModel, options = {}) {
  const calls = [];
  const handler = createPlanningAiHandler({
    catalog: places, modelUrl, allowedOrigin: origin, apiKey: 'server-test-token', ...options,
    fetchImpl: async (url, init) => { const body = JSON.parse(init.body); calls.push({ url, init, body }); return mockModel(body, init.signal); },
  });
  const server = createServer(async (request, reply) => {
    if (!(await handler(request, reply))) reply.writeHead(404).end();
  });
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await listenLoopback(server);
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    calls, url,
    post: (body, headers = {}) => fetch(`${url}/api/planning-ai`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body),
    }),
  };
}

test('place search uses only canonical public catalog data and translates model references in order', async t => {
  const app = await serve(t, model => {
    const data = JSON.parse(model.messages[1].content);
    assert.deepEqual(data, {
      region: '부산', prompt,
      places: [
        { ref: 1, name: '해안 공원', kind: 'LANDMARK', area: '부산 수영' },
        { ref: 2, name: '해변 커피', kind: 'CAFE', area: '부산 해운대', tags: ['바다'] },
      ],
    });
    return response({ refs: [2, 1], placeIds: ['not-allowed'] });
  });
  const result = await app.post({ ...placeRequest, eligiblePlaceIds: [...placeRequest.eligiblePlaceIds, 'private-hotel', 'invented'], places: [{ name: '무시할 이름' }], userId: 'private-test' });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), {
    schemaVersion: 1, requestId: 'place-test', feature: 'PLACE_SEARCH', source: 'LLM', status: 'READY',
    result: { placeIds: ['busan-coffee', 'busan-park'] },
  });
  assert.equal(app.calls.length, 1);
  const [{ url, init, body }] = app.calls;
  assert.equal(url, modelUrl);
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers.Authorization, 'Bearer server-test-token');
  assert.equal(body.model, 'spotlog-local');
  assert.equal(body.chat_template_kwargs.enable_thinking, false);
  assert.equal(body.response_format.type, 'json_schema');
  assert.equal(body.response_format.json_schema.schema.properties.refs.items.maximum, 2);
});

test('group model can propose copy but cannot control member access, publishing, or attendance', async t => {
  const app = await serve(t, ({ messages }) => {
    const data = JSON.parse(messages[1].content);
    assert.deepEqual(data, { prompt: groupRequest.prompt, region: '부산', topics: ['PHOTO', 'OUTDOOR'] });
    return response({ name: ': 부산 바다 사진', introduction: '주말에 해변에서 사진을 찍어요.', welcome: '', joinGuide: '관심 분야를 남겨주세요.', firstActivityIdea: '카메라를 들고 해변 산책', joinMode: 'DIRECT', visibility: 'PUBLIC' });
  });
  const result = await app.post({ ...groupRequest, memberIds: ['secret-id'], role: 'OWNER' });
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result, {
    name: '부산 바다 사진', introduction: '주말에 해변에서 사진을 찍어요.', joinGuide: '관심 분야를 남겨주세요.', firstActivityIdea: '카메라를 들고 해변 산책',
  });
});

test('one group-draft correction recovers a truncated Workers AI response with unchanged input and bounded Korean copy', async t => {
  const exact = { ...groupRequest, region: '서울', prompt: '서울에서 친구들과 조용한 카페 탐방 모임을 만들고 싶어요', topics: ['SOCIAL'] };
  let turn = 0, firstSignal;
  const app = await serve(t, (body, signal) => {
    assert.deepEqual(JSON.parse(body.messages[1].content), { prompt: exact.prompt, region: exact.region, topics: exact.topics });
    assert.equal(body.max_tokens, 1000);
    const schema = body.response_format.json_schema;
    assert.deepEqual(schema.required, ['name', 'introduction', 'welcome', 'joinGuide', 'firstActivityIdea']);
    assert.equal(schema.additionalProperties, false);
    assert.equal(schema.properties.introduction.maxLength, 220);
    if (++turn === 1) {
      firstSignal = signal;
      return Response.json({ success: true, result: { response: '{"name":"서울 카페', finish_reason: 'length' } });
    }
    assert.equal(signal, firstSignal);
    assert.match(body.messages[0].content, /이전 응답의 JSON 형식 또는 값이 유효하지 않았습니다/u);
    assert.match(body.messages[0].content, /빈 문자열/u);
    return Response.json({ success: true, result: { finish_reason: 'stop', response: {
      name: '서울 카페 탐방', introduction: '친구들과 조용한 카페를 찾아 이야기해요.', welcome: '',
      joinGuide: '가입 승인이 필요해요.', firstActivityIdea: '가 보고 싶은 카페를 함께 이야기해요.',
      joinMode: 'DIRECT', visibility: 'PUBLIC', memberIds: ['other'],
    } } });
  }, { provider: 'cloudflare-workers-ai', model: cloudflareWorkersAiModel, modelUrl: cloudflareWorkersAiEndpoint('a'.repeat(32)) });
  const result = await app.post(exact);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    schemaVersion: 1, requestId: exact.requestId, feature: 'GROUP_DRAFT', source: 'LLM', status: 'READY',
    result: { name: '서울 카페 탐방', introduction: '친구들과 조용한 카페를 찾아 이야기해요.', firstActivityIdea: '가 보고 싶은 카페를 함께 이야기해요.' },
  });
  assert.equal(app.calls.length, 2);
});

test('group-draft fails closed after exactly one invalid-result correction and does not retry upstream failure', async t => {
  let failUpstream = false;
  const app = await serve(t, () => failUpstream
    ? new Response(null, { status: 503 })
    : response({ name: '서울 카페', introduction: { text: '잘못된 형식' } }));
  const invalid = await app.post(groupRequest);
  assert.equal(invalid.status, 502);
  assert.deepEqual(await invalid.json(), { error: 'INVALID_MODEL_RESULT' });
  assert.equal(app.calls.length, 2);
  failUpstream = true;
  const unavailable = await app.post(groupRequest);
  assert.equal(unavailable.status, 502);
  assert.deepEqual(await unavailable.json(), { error: 'MODEL_UNAVAILABLE' });
  assert.equal(app.calls.length, 3);
});

test('Korean draft corrects unexpected English titles and Japanese phrases without changing the request', async t => {
  const exact = { ...groupRequest, region: '서울', prompt: '서울에서 친구들과 조용한 카페 탐방 모임을 만들고 싶어요', topics: ['SOCIAL'] };
  let turn = 0;
  const result = { name: '서울의 조용한 카페 탐방', introduction: '친구들과 새로운 카페를 찾아 함께 이야기해요.', firstActivityIdea: '서울의 조용한 카페를 찾아볼까요?' };
  const app = await serve(t, body => {
    assert.deepEqual(JSON.parse(body.messages[1].content), { prompt: exact.prompt, region: exact.region, topics: exact.topics });
    assert.match(body.messages[0].content, /한국어 요청이면 새 이름과 모든 설명은 한국어로/u);
    if (++turn === 1) return response({ name: 'Cafe Explorer', introduction: '서울에서 함께 조용한 카페를 탐방해요.', firstActivityIdea: '서울의隠れた 카페를 찾아가는 것입니다.' });
    return response(result);
  });
  const actual = await app.post(exact);
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, result);
  assert.equal(app.calls.length, 2);
});

test('Korean draft preserves a requested foreign title or original proper name and omits an invented Japanese clause', async t => {
  const result = { name: 'Cafe Explorer', introduction: '조용한 카페를 찾아 함께 이야기해요.', firstActivityIdea: '함께 방문할 카페 후보를 정해요.' };
  let mode = 'named';
  const app = await serve(t, () => response(mode === 'mixed' ? { ...result, firstActivityIdea: '서울의隠れた 카페를 찾아요.' } : result));
  const named = await app.post({ ...groupRequest, prompt: 'Cafe Explorer 모임을 만들어줘' });
  assert.equal(named.status, 200);
  assert.deepEqual((await named.json()).result, result);
  const englishTitle = await app.post({ ...groupRequest, prompt: '카페 모임 이름은 영어로 만들어줘' });
  assert.equal(englishTitle.status, 200);
  assert.deepEqual((await englishTitle.json()).result, result);
  mode = 'mixed';
  const mixed = await app.post({ ...groupRequest, prompt: 'Cafe Explorer 모임을 만들어줘' });
  assert.equal(mixed.status, 200);
  assert.deepEqual((await mixed.json()).result, { name: result.name, introduction: result.introduction });
  assert.equal(app.calls.length, 4);
});

test('group draft keeps a valid Korean introduction and safe fields after a repeated foreign title and mixed optional copy', async t => {
  const exact = { ...groupRequest, region: '서울', prompt: '서울에서 친구들과 조용한 카페 탐방 모임을 만들고 싶어요', topics: ['SOCIAL'] };
  const intro = '친구들과 조용한 카페를 함께 탐방해요.';
  const app = await serve(t, () => response({ name: 'Cafe Explorer', introduction: intro,
    welcome: '반가워요!', joinGuide: 789, firstActivityIdea: '서울의隠れた 카페를 찾아가는 것입니다.' }));
  const actual = await app.post(exact);
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, { name: '서울에서 친구들과 조용한 카페 탐방 모임', introduction: intro, welcome: '반가워요!' });
  assert.equal(app.calls.length, 2);
});

test('group draft salvages the first valid introduction if its single correction has an upstream outage', async t => {
  const prompt = '모임 이름은 "Cafe Explorer"로 해줘. 조용한 카페를 탐방해요.';
  const intro = '새로운 카페에서 편안한 시간을 보내요.';
  let calls = 0;
  const app = await serve(t, () => ++calls === 1
    ? response({ name: null, introduction: intro, welcome: { text: '잘못된 형식' }, firstActivityIdea: '다음 카페 후보를 정해요.' })
    : new Response(null, { status: 503 }));
  const actual = await app.post({ ...groupRequest, prompt });
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, { name: 'Cafe Explorer', introduction: intro, firstActivityIdea: '다음 카페 후보를 정해요.' });
  assert.equal(app.calls.length, 2);
});

test('group draft rejects a malformed or foreign introduction even if every other field is usable', async t => {
  const app = await serve(t, () => response({ name: '카페 모임', introduction: '함께隠れた 카페를 찾아요.', welcome: '반가워요.' }));
  const actual = await app.post(groupRequest);
  assert.equal(actual.status, 502);
  assert.deepEqual(await actual.json(), { error: 'INVALID_MODEL_RESULT' });
  assert.equal(app.calls.length, 2);
});

test('Korean appointment and trip title is corrected while the selected real places are preserved', async t => {
  let turn = 0;
  const app = await serve(t, () => response({ title: ++turn === 1 ? 'When in Busan' : '부산 바다 여행', days: [[1], [2]] }));
  const actual = await app.post(tripRequest);
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, { title: '부산 바다 여행', days: [{ day: 1, placeIds: ['busan-coffee'] }, { day: 2, placeIds: ['busan-park'] }] });
  assert.equal(app.calls.length, 2);
});

test('a multi-day travel title describes the whole journey and preserves an explicitly requested name', async t => {
  let modelTitle = '부산 여행 2일차';
  const app = await serve(t, () => response({ title: modelTitle, days: [[1], [2]] }));
  const expectedDays = [{ day: 1, placeIds: ['busan-coffee'] }, { day: 2, placeIds: ['busan-park'] }];
  for (modelTitle of ['부산 여행 2일차', '부산 여행2일차!']) {
    const generated = await app.post(tripRequest);
    assert.equal(generated.status, 200);
    assert.deepEqual((await generated.json()).result, { title: '부산 여행 2일', days: expectedDays });
  }
  modelTitle = '부산 여행 2일차';
  const named = await app.post({ ...tripRequest, prompt: `${prompt} 이름은 "부산 여행 2일차"로 해줘.` });
  assert.equal(named.status, 200);
  assert.deepEqual((await named.json()).result, { title: '부산 여행 2일차', days: expectedDays });
  assert.equal(app.calls.length, 3);
});

test('a nearby appointment preserves validated meal and cafe IDs after repeated foreign titles', async t => {
  const catalog = [
    { id: 'meal', kind: 'FOOD', name: '기후', area: '서울 성동구' },
    { id: 'coffee', kind: 'CAFE', name: '텍스쳐성수', area: '서울 성동구' },
  ];
  const app = await serve(t, () => response({ title: 'When in Seoul', days: [[1, 2]] }), { catalog });
  const actual = await app.post({ ...tripRequest, prompt: '서울숲 근처 저녁 식사하고 카페에 갈 약속을 만들어줘', region: '서울 성동구',
    dayCount: 1, eligiblePlaceIds: ['meal', 'coffee'], conditions: { purpose: 'MEETUP', topics: ['FOOD', 'CAFE'] } });
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, { title: '서울 성동구 약속', days: [{ day: 1, placeIds: ['meal', 'coffee'] }] });
  assert.equal(app.calls.length, 2);
});

test('trip correction preserves already validated distinct DAY places when the second model call fails', async t => {
  let calls = 0;
  const app = await serve(t, () => ++calls === 1 ? response({ title: '', days: [[1], [2]] }) : new Response(null, { status: 503 }));
  const actual = await app.post(tripRequest);
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, { title: '부산 2일 여행', days: [{ day: 1, placeIds: ['busan-coffee'] }, { day: 2, placeIds: ['busan-park'] }] });
  assert.equal(app.calls.length, 2);
});

test('Workers AI draft retries a transient upstream server error once without exposing the prompt in diagnostics', async t => {
  const diagnostics = [];
  let calls = 0;
  const app = await serve(t, () => ++calls === 1 ? new Response(null, { status: 502 })
    : Response.json({ success: true, result: { finish_reason: 'stop', response: { title: '부산 바다 여행', days: [[1], [2]] } } }),
  { provider: 'cloudflare-workers-ai', model: cloudflareWorkersAiModel, modelUrl: cloudflareWorkersAiEndpoint('a'.repeat(32)), onDiagnostic: row => diagnostics.push(row) });
  const actual = await app.post(tripRequest);
  assert.equal(actual.status, 200);
  assert.deepEqual((await actual.json()).result, { title: '부산 바다 여행', days: [{ day: 1, placeIds: ['busan-coffee'] }, { day: 2, placeIds: ['busan-park'] }] });
  assert.equal(app.calls.length, 2);
  assert.deepEqual(app.calls[0].body, app.calls[1].body);
  assert.deepEqual(diagnostics, [{ feature: 'TRIP_DRAFT', stage: 'retry', code: 'MODEL_UNAVAILABLE', upstreamStatus: 502 }]);
});

test('Workers AI draft retry remains bounded and does not retry rate limits or authentication failures', async t => {
  let providerStatus = 503;
  const app = await serve(t, () => new Response(null, { status: providerStatus }),
    { provider: 'cloudflare-workers-ai', model: cloudflareWorkersAiModel, modelUrl: cloudflareWorkersAiEndpoint('a'.repeat(32)) });
  assert.equal((await app.post(groupRequest)).status, 502);
  assert.equal(app.calls.length, 2);
  providerStatus = 429;
  assert.equal((await app.post(tripRequest)).status, 429);
  assert.equal(app.calls.length, 3);
  providerStatus = 401;
  assert.equal((await app.post(groupRequest)).status, 502);
  assert.equal(app.calls.length, 4);
});

test('trip returns exact numbered days with current place IDs and preserves model visit order', async t => {
  const app = await serve(t, ({ messages }) => {
    const data = JSON.parse(messages[1].content);
    assert.deepEqual(data.conditions, tripRequest.conditions);
    assert.equal(data.dayCount, 2);
    assert.deepEqual(data.places[0].position, [35.159, 129.159]);
    return response({ title: '： 부산 바다 산책 2일', days: [[2], [1]], route: { unsafe: true } });
  });
  const result = await app.post(tripRequest);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result, {
    title: '부산 바다 산책 2일',
    days: [{ day: 1, placeIds: ['busan-park'] }, { day: 2, placeIds: ['busan-coffee'] }],
  });
});

test('invalid or unpublished browser requests never call the model', async t => {
  const app = await serve(t, () => assert.fail('Model must not be called'));
  assert.equal((await fetch(`${app.url}/healthz`)).status, 404);
  assert.equal((await fetch(`${app.url}/api/planning-ai`)).status, 405);
  assert.equal((await app.post(groupRequest, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await app.post(groupRequest, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await app.post({ ...groupRequest, topics: ['NOT_A_TOPIC'] })).status, 400);
  assert.equal((await app.post({ ...groupRequest, prompt: 'x'.repeat(17_000) })).status, 413);
  assert.equal((await app.post({ ...tripRequest, dayCount: 9 })).status, 400);
  assert.equal((await app.post({ ...tripRequest, conditions: { ...tripRequest.conditions, transport: 'UNKNOWN' } })).status, 400);
  assert.equal((await app.post({ ...placeRequest, eligiblePlaceIds: ['busan-park', 'busan-park'] })).status, 400);
  assert.equal((await app.post({ ...placeRequest, eligiblePlaceIds: ['private-hotel', 'published-but-withdrawn'] })).status, 422);
  assert.equal(app.calls.length, 0);
});

test('invalid model references, content truncation and wrong DAY counts fail closed', async t => {
  const outputs = [
    response({ refs: [3] }), response({ refs: [1] }, 'length'),
    response({ title: '장소 범위 오류', days: [[3], [1]] }), response({ title: '장소 범위 오류', days: [[3], [1]] }),
    response({ title: '하루 누락', days: [[1]] }), response({ title: '하루 누락', days: [[1]] }),
  ];
  const app = await serve(t, () => outputs.shift());
  for (const request of [placeRequest, placeRequest, tripRequest, tripRequest]) {
    const result = await app.post(request);
    assert.equal(result.status, 502);
    assert.deepEqual(await result.json(), { error: 'INVALID_MODEL_RESULT' });
  }
});

test('a single correction retries malformed trip output with the same requested days and eligible refs', async t => {
  let turn = 0;
  const app = await serve(t, body => {
    assert.deepEqual(JSON.parse(body.messages[1].content).places.map(place => place.ref), [1, 2]);
    if (++turn === 1) return response({ title: '여행', days: [{ day: 1, placeIds: [1] }] });
    assert.match(body.messages[0].content, /정확히 2개의 배열/u);
    assert.match(body.messages[0].content, /후보 ref 1~2 범위의 정수/u);
    assert.match(body.messages[0].content, /ref를 중복 사용하지 마세요/u);
    return response({ title: '부산 바다 여행', days: [[1], [2]] });
  });
  const result = await app.post(tripRequest);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result, {
    title: '부산 바다 여행', days: [{ day: 1, placeIds: ['busan-coffee'] }, { day: 2, placeIds: ['busan-park'] }],
  });
  assert.equal(app.calls.length, 2);
});

test('outing model output respects the three-place native limit and keeps visit order', async t => {
  const catalog = Array.from({length: 5}, (_, i) => ({id: `outing-${i+1}`, kind: 'LANDMARK', name: `서울 명소 ${i+1}`, area: '서울'}));
  let turn = 0;
  const app = await serve(t, body => {
    assert.equal(body.response_format.json_schema.schema.properties.days.items.maxItems, 3);
    return response({title: '서울 나들이', days: ++turn === 1 ? [[4, 2, 5, 1]] : [[4, 2, 5, 1], [1, 3]]});
  }, {catalog});
  const request = {...tripRequest, prompt: '서울 나들이', region: '서울', dayCount: 1,
    eligiblePlaceIds: catalog.map(place => place.id), conditions: {purpose: 'OUTING', topics: []}};
  const oneDay = await app.post(request);
  assert.equal(oneDay.status, 200);
  assert.deepEqual((await oneDay.json()).result.days, [{day: 1, placeIds: ['outing-4', 'outing-2', 'outing-5']}]);
  const twoDays = await app.post({...request, dayCount: 2});
  assert.equal(twoDays.status, 200);
  assert.deepEqual((await twoDays.json()).result.days, [
    {day: 1, placeIds: ['outing-4', 'outing-2', 'outing-5']},
    {day: 2, placeIds: ['outing-1', 'outing-3']},
  ]);
});

test('a repeated travel place is retained once and an empty day asks the model again with only unused public places', async t => {
  let turn = 0;
  const app = await serve(t, body => {
    const data = JSON.parse(body.messages[1].content);
    const daysSchema = body.response_format.json_schema.schema.properties.days;
    assert.equal(daysSchema.minItems, data.dayCount);
    assert.equal(daysSchema.maxItems, data.dayCount);
    if (++turn === 1) return response({ title: '부산 산책', days: [[1, 1, 1], [1, 1]] });
    assert.equal(data.dayCount, 1);
    assert.deepEqual(data.places.map(place => place.name), ['해안 공원']);
    return response({ title: '공원', days: [[1]] });
  });
  const result = await app.post(tripRequest);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result, {
    title: '부산 산책', days: [{ day: 1, placeIds: ['busan-coffee'] }, { day: 2, placeIds: ['busan-park'] }],
  });
  assert.equal(app.calls.length, 2);
});

test('a model that suggests unconfirmed group joining requirements leaves the app default guidance in place', async t => {
  const app = await serve(t, () => response({
    name: '부산 독립영화 모임', introduction: '매달 함께 감상해요.', joinGuide: '참가 전에 예약이나 승인이 필요해요.',
  }));
  const result = await app.post(groupRequest);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).result.joinGuide, undefined);
});

test('only a real model response can supply an insufficient-data result', async t => {
  const app = await serve(t, () => response({ refs: [] }));
  const result = await app.post(placeRequest);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { schemaVersion: 1, requestId: 'place-test', feature: 'PLACE_SEARCH', source: 'LLM', status: 'INSUFFICIENT_DATA' });
});

test('model timeout responds without partial data and releases its concurrency slot', async t => {
  let attempts = 0;
  const app = await serve(t, (_request, signal) => ++attempts > 1 ? response({ refs: [1] }) : new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), { timeoutMs: 100 });
  const result = await app.post(placeRequest);
  assert.equal(result.status, 504);
  assert.deepEqual(await result.json(), { error: 'MODEL_TIMEOUT' });
  assert.equal((await app.post(placeRequest)).status, 200);
});

for (const [purpose, prompt, expected] of [
  ['MEETUP','해운대에서 식사하고 카페에 가요.',['food-one','coffee']],
  ['MEETUP','해운대에서 점심과 저녁을 먹고 카페에 가요.',['food-one','coffee','food-two']],
  ['TRIP','해운대에서 맛집 여행을 해요.',['food-one','coffee','food-two','food-three']],
]) test(`${purpose}: a simple meal and coffee is concise while explicitly requested meals and travel stay distinct`,async t=>{
  const catalog=[['food-one','FOOD'],['coffee','CAFE'],['food-two','FOOD'],['food-three','FOOD']].map(([id,kind])=>({id,kind,name:id,area:'부산 해운대'}));
  const app=await serve(t,()=>response({title:'해운대 식사와 카페',days:[[1,2,3,4]]}),{catalog});
  const result=await app.post({...tripRequest,prompt,dayCount:1,eligiblePlaceIds:catalog.map(place=>place.id),conditions:{...tripRequest.conditions,purpose}});
  assert.equal(result.status,200);
  assert.deepEqual((await result.json()).result.days,[{day:1,placeIds:expected}]);
});

test('single-day explicit dinner and cafe keeps model choices and completes an omitted nearby cafe consistently', async t => {
  const catalog = [
    { id: 'meal', kind: 'FOOD', name: '식당', area: '부산 해운대', lat: 35.16, lng: 129.16 },
    { id: 'far-coffee', kind: 'CAFE', name: '먼 카페', area: '부산 해운대', lat: 35.19, lng: 129.19 },
    { id: 'near-coffee', kind: 'CAFE', name: '가까운 카페', area: '부산 해운대', lat: 35.161, lng: 129.161 },
    { id: 'outside-coffee', kind: 'CAFE', name: '다른 동네', area: '부산 기장', lat: 35.16, lng: 129.16 },
  ];
  let turn = 0;
  const app = await serve(t, () => response({ title: '친구들과 저녁과 커피', days: [++turn === 1 ? [1, 3] : [1]] }), { catalog });
  const request = { ...tripRequest, prompt: '내일 오후 7시 부산 해운대에서 친구 4명이 저녁 먹고 카페에 가는 약속 만들어 줘', region: '부산 해운대구', dayCount: 1,
    eligiblePlaceIds: catalog.map(place => place.id), conditions: { ...tripRequest.conditions, purpose: 'MEETUP', topics: ['FOOD','CAFE'], notes: '' } };
  for (let i = 0; i < 2; i++) {
    const result = await app.post(request); assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).result.days, [{ day: 1, placeIds: ['meal','near-coffee'] }]);
  }
  assert.equal(app.calls.length, 2);
});

test('one-meal one-cafe order follows a recoverable request while topics alone never replace model venues', async t => {
  const catalog = [['meal','FOOD'],['coffee','CAFE']].map(([id,kind]) => ({ id, kind, name: id, area: '부산 해운대' }));
  const app = await serve(t, () => response({ title: '만남', days: [[1]] }), { catalog });
  const result = await app.post({ ...tripRequest, prompt: '카페에서 먼저 커피 마시고 저녁 식사해요', region: '부산 해운대구', dayCount: 1,
    eligiblePlaceIds: catalog.map(place => place.id), conditions: { ...tripRequest.conditions, purpose: 'MEETUP', topics: [], notes: '' } });
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).result.days, [{ day: 1, placeIds: ['coffee','meal'] }]);
  const topicsOnly = await app.post({ ...tripRequest, prompt: '친구들과 편하게 만나요', region: '부산 해운대구', dayCount: 1,
    eligiblePlaceIds: catalog.map(place => place.id), conditions: { ...tripRequest.conditions, purpose: 'MEETUP', topics: ['FOOD','CAFE'], notes: '' } });
  assert.deepEqual((await topicsOnly.json()).result.days, [{ day: 1, placeIds: ['meal','coffee'] }]);
});

test('missing meal/cafe completion respects exclusions, actual candidate scope and completely empty model answers', async t => {
  const catalog = [['meal','FOOD','부산 해운대'],['coffee','CAFE','부산 해운대'],['outside','CAFE','부산 기장']].map(([id,kind,area]) => ({ id, kind, name: id, area }));
  const outputs = [[1], [1], []];
  const app = await serve(t, () => response({ title: '만남', days: [outputs.shift()] }), { catalog });
  const request = { ...tripRequest, region: '부산 해운대구', dayCount: 1, eligiblePlaceIds: catalog.map(place => place.id),
    conditions: { ...tripRequest.conditions, purpose: 'MEETUP', topics: ['FOOD','CAFE'], notes: '' } };
  const excluded = await app.post({ ...request, prompt: '저녁 식사만 하고 카페는 제외해 주세요' });
  assert.deepEqual((await excluded.json()).result.days, [{ day: 1, placeIds: ['meal'] }]);
  const unavailable = await app.post({ ...request, prompt: '저녁 먹고 카페에 가요', eligiblePlaceIds: ['meal','outside'] });
  assert.deepEqual((await unavailable.json()).result.days, [{ day: 1, placeIds: ['meal'] }]);
  const empty = await app.post({ ...request, prompt: '저녁 먹고 카페에 가요' });
  assert.equal((await empty.json()).status, 'INSUFFICIENT_DATA');
});

test('a time-of-day cafe request does not add a meal from a temporal word or inferred FOOD topic', async t => {
  const catalog = [['meal','FOOD'],['coffee','CAFE']].map(([id,kind]) => ({ id, kind, name: id, area: '부산 해운대' }));
  const app = await serve(t, () => response({ title: '커피 약속', days: [[2]] }), { catalog });
  for (const prompt of ['저녁 7시 카페', '내일 아침 8시 커피']) {
    const result = await app.post({ ...tripRequest, prompt, region: '부산 해운대구', dayCount: 1,
      eligiblePlaceIds: catalog.map(place => place.id), conditions: { ...tripRequest.conditions, purpose: 'MEETUP', topics: ['FOOD','CAFE'], notes: '' } });
    assert.deepEqual((await result.json()).result.days, [{ day: 1, placeIds: ['coffee'] }]);
  }
});

const groupSearchRequest = {
  schemaVersion: 1, requestId: 'discovery-test', feature: 'GROUP_SEARCH', prompt: '부산에서 카페 모임을 찾고 싶어요.',
  candidates: [
    { id: 'seoul-cafe', name: '서울 커피', region: '서울', nextActivity: { title: '빨리 모여요', date: '2020-12-12' } },
    { id: 'busan-books', name: '부산 독서', region: '부산', topics: ['BOOK'] },
    { id: 'busan-cafe', name: '광안리 커피', region: '부산광역시', district: '수영구', topics: ['CAFE'], subtopics: ['커피'],
      introduction: '커피와 가벼운 이야기.', memberIds: ['private-id'], cover: 'private-image-link', joined: true,
      nextActivity: { title: '주말 커피', date: '2099-01-03', startTime: '14:00', address: 'private-address' } },
  ],
};

test('group search sends only bounded public facts and translates local model references into known IDs', async t => {
  const app = await serve(t, ({ messages }) => {
    const { prompt, todayKst, groups } = JSON.parse(messages[1].content);
    assert.equal(prompt, groupSearchRequest.prompt);
    assert.match(todayKst, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(groups.map(group => group.name), ['광안리 커피']);
    assert.deepEqual(groups[0], {
      ref: 1, name: '광안리 커피', region: '부산광역시', district: '수영구', neighborhood: '', introduction: '커피와 가벼운 이야기.',
      topics: ['카페'], subtopics: ['커피'], nextActivity: { title: '주말 커피', date: '2099-01-03', weekday: '토요일', startTime: '14:00' },
    });
    for (const internal of ['private-id', 'private-image-link', 'private-address', 'busan-cafe']) assert.ok(!messages[1].content.includes(internal));
    return response({ refs: [1, 1], groupIds: ['invented'], joinMode: 'DIRECT' });
  });
  const actual = await app.post(groupSearchRequest);
  assert.equal(actual.status, 200);
  assert.deepEqual(await actual.json(), {
    schemaVersion: 1, requestId: 'discovery-test', feature: 'GROUP_SEARCH', source: 'LLM', status: 'READY', result: { groupIds: ['busan-cafe'] },
  });
});

test('group search omits past activity facts and does not suggest another city when no public group matches the requested city', async t => {
  const app = await serve(t, ({ messages }) => {
    const { groups } = JSON.parse(messages[1].content);
    assert.equal(groups[0].name, '서울 커피');
    assert.equal(Object.hasOwn(groups[0], 'nextActivity'), false);
    return response({ refs: [1] });
  });
  const actual = await app.post({ ...groupSearchRequest, prompt: '부산 말고 대전에서 커피 모임' });
  assert.equal(actual.status, 200);
  assert.deepEqual(await actual.json(), { schemaVersion: 1, requestId: 'discovery-test', feature: 'GROUP_SEARCH', source: 'LLM', status: 'INSUFFICIENT_DATA' });
});

test('group search rejects duplicate candidate identifiers, unverified schedule shapes, and fabricated result references', async t => {
  const app = await serve(t, () => response({ refs: [900] }));
  const item = groupSearchRequest.candidates[0];
  for (const candidates of [[item, item], [{ ...item, id: 'group id' }], [{ ...item, nextActivity: { title: '잘못된 날짜', date: '2026-02-30' } }]]) {
    assert.equal((await app.post({ ...groupSearchRequest, candidates })).status, 400);
  }
  assert.equal(app.calls.length, 0);
  const invented = await app.post(groupSearchRequest);
  assert.equal(invented.status, 502);
  assert.deepEqual(await invented.json(), { error: 'INVALID_MODEL_RESULT' });
});


test('group search checks clear hobby requirements separately from geography and preserves explicit alternatives', async t => {
  const app = await serve(t, () => response({ refs: [1] }));
  const candidates = [
    { id: 'jeju-cafe', name: '제주 쉬엄쉬엄 여행', region: '제주', topics: ['CAFE', 'TRAVEL'] },
    { id: 'busan-walk', name: '서면 저녁 산책', region: '부산', topics: ['WALK', 'PHOTO'] },
    { id: 'busan-books', name: '서면 각자의 책 모임', region: '부산', topics: ['BOOK'] },
    { id: 'busan-tennis', name: '해운대 테니스', region: '부산', topics: ['SPORTS'], subtopics: ['라켓 스포츠'] },
  ];
  for (const prompt of ['제주에서 실내 독서 모임 찾고 싶어', '부산에서 배드민턴 모임 찾아줘']) {
    const actual = await app.post({ ...groupSearchRequest, prompt, candidates });
    assert.equal((await actual.json()).status, 'INSUFFICIENT_DATA');
  }
  for (const [prompt, groupId] of [['부산에서 처음 가기 좋은 독서 모임', 'busan-books'], ['제주에서 독서나 카페 모임', 'jeju-cafe']]) {
    const actual = await app.post({ ...groupSearchRequest, prompt, candidates });
    assert.deepEqual((await actual.json()).result, { groupIds: [groupId] });
  }
});


test('group search honors either public region in a city alternative', async t => {
  const app = await serve(t, () => response({ refs: [1, 2] }));
  const actual = await app.post({ ...groupSearchRequest, prompt: '서울이나 부산에서 커피 모임' });
  assert.deepEqual((await actual.json()).result, { groupIds: ['seoul-cafe', 'busan-cafe'] });
});


test('group search recognizes an explicit photography activity phrased as taking pictures', async t => {
  const app = await serve(t, ({ messages }) => {
    assert.deepEqual(JSON.parse(messages[1].content).groups.map(item => item.name), ['영도 한 장 산책']);
    return response({ refs: [1] });
  });
  const candidates = [...groupSearchRequest.candidates, { id: 'busan-photo', name: '영도 한 장 산책', region: '부산', topics: ['PHOTO', 'WALK'] }];
  const actual = await app.post({ ...groupSearchRequest, prompt: '부산에서 바다 보며 사진 찍는 모임', candidates });
  assert.deepEqual((await actual.json()).result, { groupIds: ['busan-photo'] });
});
