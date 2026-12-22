import { listenLoopback } from './helpers/listen-loopback.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalApi } from '../server/local/server.mjs';
import { chatSummaryModelInput, validateChatSummaryResult } from '../server/chatSummaryModel.mjs';

const samplePlace = {
  id: 'public-place', name: '부산 도서관', area: '부산', address: '부산 중앙로', kind: 'LANDMARK',
  image: 'media/catalog/places/library.jpg', description: '공개 장소 설명', tags: ['독서'],
};
const browserOrigin = 'http://127.0.0.1:5217';
const runtimeUrl = 'https://model.example.test/v1/chat/completions';
const groupId = 'review-room';
const password = 'LocalBackend-' + randomUUID();
const placeSearch = { schemaVersion: 1, requestId: 'places', feature: 'PLACE_SEARCH',
  prompt: '부산에서 책 읽을 장소', region: '부산', eligiblePlaceIds: ['public-place'] };

test('chat summary retains recorded amounts, drops fabricated amounts and amounts from uncited records', () => {
  const input = { purpose: 'KEY_POINTS', sources: [
    { id: 'deposit', authorId: 'owner', body: '공동 예치금은 15만원으로 준비해요.' },
    { id: 'budget', authorId: 'owner', body: '전체 예산은 80만원 정도로 예상해요.' },
  ] };
  const items = [
    { text: '공동 예치금 150,000원', refs: [1], speaker: '', volunteered: false },
    { text: '전체 예상 예산 80만원', refs: [2], speaker: '', volunteered: false },
    { text: '숙소 예약금 및 공동 예치금 30만원', refs: [1, 2], speaker: '', volunteered: false },
    { text: '예산 80만원', refs: [1], speaker: '', volunteered: false },
  ];
  const result = validateChatSummaryResult(input, { title: '여행 준비 30만원', sections: [{ kind: 'OTHER', items }] });
  assert.equal(result.title, '대화 요약');
  assert.deepEqual(result.sections[0].items, [
    { text: items[0].text, sourceIds: ['deposit'] },
    { text: items[1].text, sourceIds: ['budget'] },
  ]);
  assert.throws(() => validateChatSummaryResult(input, {
    title: '여행 준비', sections: [{ kind: 'OTHER', items: items.slice(2) }],
  }), /INVALID_MODEL_RESULT/u);
  assert.match(chatSummaryModelInput(input, true).instruction, /새로운 금액을 계산하지 마세요/u);
});

const summaryItem = (text, refs) => ({ text, refs, speaker: '', volunteered: false });
const originalSummarySections = [
  { kind: 'TIME_PLACE', items: [summaryItem('12월 24일 오전 10시, 서울숲 입구에서 만나요.', [1])] },
  { kind: 'PREPARATION', items: [summaryItem('물과 우산을 준비하세요.', [2])] },
  { kind: 'CHANGED', items: [summaryItem('아직 변경 사항이 없습니다.', [1, 2, 3])] },
  { kind: 'OPEN_QUESTIONS', items: [summaryItem('회비는 2만원으로 확정되었지만, 누구의 부담인지 미정입니다.', [3])] },
  { kind: 'OTHER', items: [summaryItem('모임 목적은 명시되지 않았습니다.', [1, 2, 3])] },
];
const summaryOriginals = ['12월 24일 오전 10시에 서울숲 입구에서 만나요.', '준비물은 물과 우산입니다.', '회비는 2만원입니다.'];
const correctionSummarySections = [
  ...originalSummarySections.slice(0, 2),
  { kind: 'OTHER', items: [summaryItem('회비는 2만원입니다.', [3])] },
];

test('chat summary rejects inferred absences, unsupported open questions, and facts misplaced as unresolved rather than dropping a recorded fee', () => {
  const input = { purpose: 'KEY_POINTS', sources: summaryOriginals.map((body, i) => ({ id: 'm'+i, authorId: 'author'+i, body })) };
  const output = sections => ({ title: '모임 핵심 요약', sections });
  assert.throws(() => validateChatSummaryResult(input, output(originalSummarySections)), /INVALID_MODEL_RESULT/u);
  for (const unsupported of originalSummarySections.slice(2)) {
    assert.throws(() => validateChatSummaryResult(input, output([...correctionSummarySections.slice(0, 2), unsupported])), /INVALID_MODEL_RESULT/u);
  }
  assert.throws(() => validateChatSummaryResult(input, output([{ kind: 'OPEN_QUESTIONS', items: [summaryItem('회비는 2만원입니다.', [3])] }])), /INVALID_MODEL_RESULT/u);
  assert.throws(() => validateChatSummaryResult(input, output([{ kind: 'OTHER', items: [summaryItem('누구의 회비 부담인지 미정입니다.', [3])] }])), /INVALID_MODEL_RESULT/u);
  const corrected = validateChatSummaryResult(input, output(correctionSummarySections));
  assert.deepEqual(corrected.sections.map(s=>s.kind), ['TIME_PLACE', 'PREPARATION', 'OTHER']);
  assert.deepEqual(corrected.sections[2].items, [{ text: '회비는 2만원입니다.', sourceIds: ['m2'] }]);
});

test('chat summary keeps explicit new questions, schedule changes and genuine absence reports', () => {
  const originals = ['오전 10시에 서울숲 입구에서 만나요.', '오전 11시로 변경했어요.', '예약 인원은 아직 미정이에요.', '누가 우산 가져올까요?', '안내 자료가 없어요.'];
  const input = { purpose: 'KEY_POINTS', sources: originals.map((body, i) => ({ id: 'm'+i, authorId: 'member', body })) };
  const sections = [
    { kind: 'CHANGED', items: [summaryItem('집결 시간이 오전 10시에서 오전 11시로 변경됨.', [1, 2])] },
    { kind: 'OPEN_QUESTIONS', items: [summaryItem('예약 인원 미정.', [3]), summaryItem('우산을 누가 가져올지 확인.', [4])] },
    { kind: 'OTHER', items: [summaryItem('안내 자료가 없습니다.', [5])] },
  ];
  const result = validateChatSummaryResult(input, { title: '모임 요약', sections });
  assert.deepEqual(result.sections.map(s=>s.kind), ['CHANGED','OPEN_QUESTIONS','OTHER']);
  assert.deepEqual(result.sections[0].items[0].sourceIds, ['m0','m1']);
  assert.equal(result.sections[1].items.length, 2);
  assert.ok(chatSummaryModelInput(input, true).schema.properties.sections.items.properties.kind.enum.includes('CHANGED'));
  for(const correction of ['아냐, 10시로 만나자.', '9시에서 10시로.', '10시로 미뤄.']) {
    const sources=[{id:'old',authorId:'member',body:'9시에 만나요.'},{id:'new',authorId:'member',body:correction}];
    const changed=validateChatSummaryResult({...input,sources},{title:'변경',sections:[{kind:'CHANGED',items:[summaryItem('9시에서 10시로 변경됨.',[1,2])]}]});
    assert.deepEqual(changed.sections[0].items[0].sourceIds,['old','new']);
  }
});

async function fixture(t, ai) {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-ai-'));
  const publicCatalogFile = join(directory, 'seed.json');
  writeFileSync(publicCatalogFile, JSON.stringify({
    places: [samplePlace, { ...samplePlace, id: 'private', personal: true }],
    groups: [{ name: 'Do not seed this group' }], members: [{ email: 'not-imported@example.test' }],
  }));
  const api = createLocalApi({ directory, origin: browserOrigin, publicCatalogFile, ai });
  await listenLoopback(api.server);
  t.after(async () => { await api.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + api.server.address().port;
  function call(path, data, cookie, headers = {}) {
    return fetch(base + '/api/' + path, {
      method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined,
      headers: { Origin: browserOrigin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog',
        ...(cookie ? { Cookie: cookie } : {}), ...headers },
    });
  }
  async function account(name) {
    const email = name + '@example.test';
    const user = await api.auth.provision({ email, displayName: name, password });
    const login = await call('account/email/sign-in', { email, password });
    assert.equal(login.status, 200);
    return { ...user, cookie: login.headers.get('set-cookie').split(';')[0] };
  }
  async function command(user, action, data) {
    const result = await call('rpc/moimin_group_command', { p_group_id: groupId, p_action: action, p_data: data }, user.cookie);
    assert.equal(result.status, 200, await result.text());
  }
  return { ...api, call, account, command };
}

test('clean deployment loads only public places and reports unavailable AI without contacting a provider', async t => {
  const { db, call, account } = await fixture(t, { modelUrl: '' });
  const placeResponse = await call('catalog/places');
  const [place] = await placeResponse.json();
  assert.equal(place.image, '/media/catalog/places/library.jpg');
  assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM clubs').get().count, 0);
  assert.equal(JSON.parse(db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get().payload).length, 1);
  const user = await account('new-owner');
  const result = await call('planning-ai', placeSearch, user.cookie);
  assert.equal(result.status, 503);
  assert.equal((await result.json()).code, 'AI_NOT_CONFIGURED');
});

test('Workers AI requires an authenticated account and shares the durable AI request limit', async t => {
  let requests = 0;
  const { db, call, account } = await fixture(t, {
    provider: 'cloudflare-workers-ai', cloudflareAccountId: 'a'.repeat(32), apiKey: 'server-test-token',
    fetchImpl: async () => {
      requests++;
      return Response.json({ success: true, result: { response: { refs: [1] } } });
    },
  });
  const user = await account('cloud-model-user');
  assert.equal((await call('planning-ai', placeSearch)).status, 401);
  assert.equal(requests, 0);
  const response = await call('planning-ai', placeSearch, user.cookie);
  assert.equal(response.status, 200);
  assert.equal(requests, 1);
  assert.equal(db.prepare('SELECT requests FROM room_ai_daily WHERE uid=?').get(user.id).requests, 1);
  db.prepare('UPDATE room_ai_daily SET requests=30 WHERE uid=?').run(user.id);
  const resetSeconds = now => Math.ceil((86400000 - (now + 9 * 3600000) % 86400000) / 1000);
  const before = resetSeconds(Date.now());
  const capped = await call('planning-ai', placeSearch, user.cookie);
  const after = resetSeconds(Date.now());
  assert.equal(capped.status, 429);
  assert.equal((await capped.json()).code, 'DAILY_AI_LIMIT');
  const retryAfter = Number(capped.headers.get('Retry-After'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 &&
    (before >= after ? retryAfter <= before && retryAfter >= after : retryAfter <= before || retryAfter >= after),
    `Expected Retry-After to reach KST midnight, got ${retryAfter}`);
  assert.equal(requests, 1);
});

test('model generation is account gated and chat text and membership are verified against persistent records', async t => {
  const calls = [];
  const gateway = await fixture(t, {
    modelUrl: runtimeUrl, enableChat: true, fetchImpl: async (url, init) => {
      assert.equal(url, runtimeUrl);
      const request = JSON.parse(init.body);
      const text = JSON.parse(request.messages[1].content);
      calls.push(text);
      const output = request.response_format.json_schema.name === 'chat_summary'
        ? { title: '모임 준비', sections: [{ kind: 'TIME_PLACE', items: [{ text: '서면역에서 만나요. (ref: 1)', refs: [1], speaker: '', volunteered: false }] }] }
        : { refs: [1] };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
    },
  });
  const { call, account, command } = gateway;
  const owner = await account('owner'), outsider = await account('outsider');
  assert.equal((await call('planning-ai', placeSearch)).status, 401);
  assert.equal((await call('planning-ai', placeSearch, owner.cookie, { Origin: 'https://other.example.test' })).status, 403);
  const generated = await call('planning-ai?path=planning-ai', placeSearch, owner.cookie);
  assert.equal(generated.status, 200);
  assert.deepEqual((await generated.json()).result.placeIds, ['public-place']);
  const publicDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  await command(owner, 'publish', { revision: 0, name: '책 읽는 모임', kind: 'HOBBY', region: '부산', introduction: '책을 읽어요',
    publicActivities: [{ id: 'public-book-meeting', groupId, title: '공개 독서 정모', date: publicDate, endDate: publicDate, description: '책 이야기', status: 'PLANNED', kind: 'MEETUP', startTime: '19:30' }], cover: '',
    discovery: { topics: ['BOOK'], subtopics: ['BOOK_FREE'], district: '부산진구', style: 'NEIGHBORHOOD', recruitment: 'OPEN',
      welcome: '처음 독서 모임에 오는 분도 환영해요.', joinGuide: '', joinMode: 'APPROVAL' } });
  const modelSearch = { schemaVersion: 1, requestId: 'public-groups', feature: 'GROUP_SEARCH', prompt: '부산에서 책 모임',
    candidates: [{ id: groupId, name: '클라이언트의 임시 이름', region: '제주', topics: ['BOOK'] }] };
  const ranked = await call('planning-ai', modelSearch, owner.cookie);
  assert.equal(ranked.status, 200, await ranked.clone().text());
  assert.equal(calls[1].groups[0].name, '책 읽는 모임');
  assert.match(calls[1].groups[0].introduction, /처음 독서 모임에 오는 분도 환영해요/);
  assert.deepEqual(calls[1].groups[0].subtopics, ['자유 독서']);
  assert.equal(calls[1].groups[0].nextActivity.title, '공개 독서 정모');
  assert.equal(calls[1].groups[0].nextActivity.date, publicDate);
  assert.doesNotMatch(JSON.stringify(calls[1]), /임시 이름/);
  const id = randomUUID();
  await command(owner, 'send', { id, body: '서면역에서 만나요.' });
  const [group] = await (await call('rpc/moimin_group_feed', { p_group_id: groupId }, owner.cookie)).json();
  const { authorId, body, createdAt, roomId } = group.messages[0];
  const draft = { schemaVersion: 1, requestId: 'summarize', feature: 'CHAT_SUMMARY',
    scope: { userId: owner.id, groupId, roomId },
    payload: { purpose: 'KEY_POINTS', filters: { scope: 'latest' }, cutoff: new Date().toISOString(), sources: [{ id, authorId, body, createdAt, roomId }] } };
  const unauthorized = { ...draft, scope: { ...draft.scope, userId: outsider.id } };
  assert.equal((await call('chat-ai', unauthorized, outsider.cookie)).status, 403);
  const forgedText = structuredClone(draft);
  forgedText.payload.sources[0].body = '등록하지 않은 문장';
  assert.equal((await call('chat-ai', forgedText, owner.cookie)).status, 409);
  assert.equal(calls.length, 2);
  const summary = await call('chat-ai?path=chat-ai', draft, owner.cookie);
  assert.equal(summary.status, 200, await summary.clone().text());
  const result = await summary.json();
  assert.equal(result.output.sections[0].items[0].sourceIds[0], id);
  assert.equal(result.output.sections[0].items[0].text, '서면역에서 만나요.');
  assert.equal(calls[2].sources[0].body, body);
  assert.doesNotMatch(JSON.stringify(calls[2]), new RegExp(owner.id));
});

test('chat summary retries an invalid attribution once without weakening source verification', async t => {
  const calls = [];
  let alwaysInvalid = false;
  const gateway = await fixture(t, { modelUrl: runtimeUrl, enableChat: true, fetchImpl: async (_url, init) => {
    const request = JSON.parse(init.body);
    calls.push(request.messages);
    const rejected = { title: '모임 요약', sections: [{ kind: 'CHANGED',
      items: [{ text: 'p1가 예약하기로 결정함', refs: [1], speaker: 'p1', volunteered: false }] }] };
    const corrected = { title: '모임 요약', sections: [{ kind: 'PREPARATION',
      items: [{ text: '물병 지참', refs: [1], speaker: '', volunteered: false }] }] };
    const output = alwaysInvalid || calls.length === 1 ? rejected : corrected;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
  } });
  const { account, call, command } = gateway;
  const owner = await account('summary-owner');
  await command(owner, 'publish', { revision: 0, name: '독서 모임', kind: 'HOBBY', region: '부산', introduction: '책을 읽어요',
    publicActivities: [], cover: '', discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN',
      welcome: '', joinGuide: '', joinMode: 'APPROVAL' } });
  await command(owner, 'send', { id: randomUUID(), body: '물병을 가져와요.' });
  const [group] = await (await call('rpc/moimin_group_feed', { p_group_id: groupId }, owner.cookie)).json();
  const { id, authorId, body, createdAt, roomId } = group.messages[0];
  const draft = { schemaVersion: 1, requestId: 'correct-summary', feature: 'CHAT_SUMMARY',
    scope: { userId: owner.id, groupId, roomId }, payload: { purpose: 'KEY_POINTS', filters: { scope: 'latest' },
      cutoff: new Date().toISOString(), sources: [{ id, authorId, body, createdAt, roomId }] } };
  const response = await call('chat-ai', draft, owner.cookie);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).output.sections[0].items, [{ text: '물병 지참', sourceIds: [id] }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].content, calls[1][1].content);
  assert.match(calls[1][0].content, /검증을 통과하지 못했습니다/);
  assert.doesNotMatch(JSON.stringify(calls), new RegExp(owner.id));
  alwaysInvalid = true;
  const failed = await call('chat-ai', { ...draft, requestId: 'invalid-twice' }, owner.cookie);
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).error, 'INVALID_MODEL_RESULT');
  assert.equal(calls.length, 4);
});

test('chat summary retries a mixed invented uncertainty and returns the recorded fee in the corrected section', async t => {
  const calls=[];
  const {account,call,command}=await fixture(t, {modelUrl:runtimeUrl,enableChat:true,fetchImpl:async (_url,init)=>{
    const request=JSON.parse(init.body);calls.push(request.messages);
    const output={title:'모임 핵심 요약',sections:calls.length===1?originalSummarySections:correctionSummarySections};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]});
  }});
  const owner=await account('summary-state-owner');
  await command(owner,'publish',{revision:0,name:'서울 산책 모임',kind:'HOBBY',region:'서울',introduction:'산책',publicActivities:[],cover:'',
    discovery:{topics:['WALK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}});
  for(const body of summaryOriginals) await command(owner,'send',{id:randomUUID(),body});
  const [group]=await (await call('rpc/moimin_group_feed',{p_group_id:groupId},owner.cookie)).json();
  const sources=group.messages.map(({id,authorId,body,createdAt,roomId})=>({id,authorId,body,createdAt,roomId}));
  const draft={schemaVersion:1,requestId:'correct-state-summary',feature:'CHAT_SUMMARY',scope:{userId:owner.id,groupId,roomId:sources[0].roomId},
    payload:{purpose:'KEY_POINTS',filters:{scope:'latest'},cutoff:new Date().toISOString(),sources}};
  const response=await call('chat-ai',draft,owner.cookie);
  assert.equal(response.status,200,await response.clone().text());
  const result=await response.json();
  assert.equal(calls.length,2);
  assert.equal(calls[0][1].content,calls[1][1].content);
  assert.match(calls[1][0].content,/회비 등 금액 사실을 생략하지 말고/u);
  assert.deepEqual(result.output.sections.map(section=>section.kind),['TIME_PLACE','PREPARATION','OTHER']);
  assert.deepEqual(result.output.sections[2].items,[{text:'회비는 2만원입니다.',sourceIds:[sources[2].id]}]);
  assert.doesNotMatch(JSON.stringify(result.output),/누구의 부담|변경 사항이 없습니다|명시되지 않았습니다/u);
});
