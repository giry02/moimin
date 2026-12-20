import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createLocalApi } from '../web/server/local/server.mjs';
import { createSemanticKnowledge } from '../web/server/local/semantic-knowledge.mjs';

const modelUrl = process.env.MOIMIN_AI_MODEL_URL || 'http://127.0.0.1:11435/v1/chat/completions';
const url = new URL(modelUrl);
assert.equal(url.protocol, 'http:', 'This live verification is intentionally local.');
assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Use the local LLM server.');
const model = process.env.MOIMIN_AI_MODEL || 'moimin-local-qwen3';
const root = resolve(process.env.MOIMIN_AI_VERIFY_DIR || (process.platform === 'win32' ? 'D:/Moimin-AI/verification' : './.local/rag-verification'));
await mkdir(root, { recursive: true });
const directory = await mkdtemp(join(root, 'rag-'));
const publicCatalogFile = join(directory, 'catalog.json');
const placeId = 'verify-seoul-pork';
await writeFile(publicCatalogFile, JSON.stringify({ places: [
  { id: placeId, name: '검수 마포 고깃집', area: '서울 마포구', address: '서울 마포구', kind: 'FOOD', description: '삼겹살 구이', tags: ['고기', '삼겹살'], lat: 37.55, lng: 126.91, locationVerified: true },
  { id: 'verify-busan-pork', name: '검수 부산 고깃집', area: '부산 해운대구', address: '부산 해운대구', kind: 'FOOD', description: '삼겹살 구이', tags: ['고기'] },
  { id: 'verify-seoul-cafe', name: '검수 마포 카페', area: '서울 마포구', address: '서울 마포구', kind: 'CAFE', description: '커피', tags: ['카페'] },
] }));
const origin='http://127.0.0.1:5217';
let api,base;
async function openApi() {
  const semantic=createSemanticKnowledge();
  assert(semantic.available, 'Local Korean embedding model must load.');
  api=createLocalApi({ directory, origin, publicCatalogFile, semanticKnowledge: semantic,
    ai: { provider:'openai-compatible', modelUrl, model, apiKey:'', enableRoom:true, enableChat:true, timeoutMs:30_000,
      ...(process.env.MOIMIN_AI_VERIFY_DEBUG==='1' && {fetchImpl:async (...args)=>{const response=await fetch(...args);const copy=await response.clone().json();console.log('QA model output (synthetic fixture only)',JSON.stringify(copy.choices?.[0]));return response;}}) },
    onError: error => console.error('RAG verification error', error.code || error.name),
  });
  await new Promise(done => api.server.listen(0,'127.0.0.1',done));
  base='http://127.0.0.1:'+api.server.address().port;
}
await openApi();
const password='RagLocalQa-'+randomUUID();
async function call(path, data, user) {
  return fetch(base+'/api/'+path, { method:'POST', headers:{ Origin:origin, 'Content-Type':'application/json', 'X-Requested-With':'Spotlog',
    ...(user && { Cookie:user.cookie }) }, body:JSON.stringify(data) });
}
async function json(path,data,user) {
  const response = await call(path,data,user);
  assert.equal(response.status,200,await response.clone().text());
  return response.json();
}
async function account(name) {
  const email=name+'@example.test'; const user=await api.auth.provision({ email,password,displayName:name });
  const login=await call('account/email/sign-in',{ email,password });
  assert.equal(login.status,200);
  return { ...user,cookie:login.headers.get('set-cookie').split(';')[0] };
}
const gid='local-rag-group', aid='local-rag-appointment';
async function command(user,action,data,groupId=gid) {
  await json('rpc/moimin_group_command',{ p_group_id:groupId,p_action:action,p_data:data },user);
}
const profile = { name:'로컬 RAG 검수 모임', kind:'HOBBY', region:'서울', introduction:'검수용 실제 DB', revision:0, cover:'', publicActivities:[],
  discovery:{topics:['FOOD'],district:'마포구',style:'NEIGHBORHOOD', recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'} };
const results=[];
function passed(name, details={}) { results.push({ name, ...details }); console.log('PASS',name,details.mode||''); }
try {
  const owner=await account('owner'), member=await account('member'), outsider=await account('outsider');
  await command(owner,'publish',profile); await command(member,'join',{revision:1,joinMode:'APPROVAL',nickname:'민수'}); await command(owner,'approve',{userId:member.id});
  await command(outsider,'publish',{...profile,name:'다른 모임'},'other-rag-group');
  await command(outsider,'send',{id:randomUUID(),body:'준비물은 비밀 잠수복입니다.'},'other-rag-group');
  await command(owner,'create-appointment',{id:aid,title:'마포 회식',kind:'MEETUP',venuePlaceId:placeId,meetingPoint:'검수 마포 고깃집'});
  await command(owner,'send',{id:randomUUID(),body:'준비물은 물병과 운동화입니다.',activityId:aid});
  const semanticId=randomUUID(); await command(member,'send',{id:semanticId,body:'해안 풍경을 카메라로 담는 산책'});
  const scope={groupId:gid,placeId};
  await json('rag/assessment',{action:'SAVE_FEEDBACK',scope,input:{rating:5,note:'회식 검수',recommended:true,purposes:['TEAM_DINNER'],experienceTags:['GROUP_FRIENDLY'],expectedRevision:0}},owner);
  const checkedOn=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  await json('rag/assessment',{action:'SAVE_MENU',scope,input:{name:'삼겹살 정식',priceText:'1인당 35,000원',note:'검수 메뉴',checkedOn,expectedRevision:0}},owner);
  const writtenIndex=api.vectorIndex.stats();
  assert(writtenIndex.documents>=4,'Committed records must be indexed immediately');
  passed('새 대화·후기·메뉴의 영속 색인',{documents:writtenIndex.documents});
  const related=await json('room-knowledge',{groupId:gid,question:'바닷가에서 사진 찍고 싶어요',mode:'retrieve'},member);
  assert(related.evidence.some(row=>row.id===semanticId && row.match==='semantic'), 'Semantic paraphrase did not retrieve the authorized source');
  passed('로컬 임베딩 의미 검색',{sources:related.evidence.length});
  const question='서울 마포구 8명 삼겹살 회식 장소 추천, 1인당 예산 4만원';
  const venueInput={groupId:gid, activityId:aid, question, mode:'answer', limit:5};
  const denied=await call('rag/places/recommend',venueInput,outsider); assert.equal(denied.status,403); passed('미가입 계정 추천 근거 접근 차단');
  let started=Date.now(); const ranked=await json('rag/places/recommend',venueInput,member);
  assert.deepEqual(ranked.candidates.map(row=>row.placeId),[placeId]);
  assert.equal(ranked.candidates[0].menuPrice?.amount,35000);
  assert.equal(ranked.criteria.people,8); assert.equal(ranked.criteria.budgetPerPerson,40000);
  assert.equal(ranked.ai?.mode,'generated',JSON.stringify(ranked.ai));
  assert(ranked.ai.references.length>0); assert(ranked.ai.references.every(ref=>ref.kind==='budget'||ref.placeId===placeId));
  passed('실제 LLM 장소 추천 및 정산 근거',{mode:ranked.ai.mode,elapsedMs:Date.now()-started,answer:ranked.ai.answer, references:ranked.ai.references, menuPrice:ranked.candidates[0].menuPrice,budget:ranked.budget});
  started=Date.now(); const chat=await json('room-knowledge',{groupId:gid,activityId:aid,question:'준비물로 무엇을 챙겨야 해?',mode:'answer'},member);
  assert.equal(chat.mode,'generated',JSON.stringify(chat)); assert.match(chat.answer,/물병|운동화/u);
  assert.doesNotMatch(JSON.stringify(chat),/비밀 잠수복/u); assert(chat.evidence.every(item=>item.groupId===gid && item.activityId===aid));
  passed('실제 LLM 대화 준비물 답변',{mode:chat.mode,elapsedMs:Date.now()-started,answer:chat.answer,sourceCount:chat.evidence.length});
  started=Date.now(); const chatVenue=await json('room-knowledge',{groupId:gid,activityId:aid,question,mode:'answer'},member);
  assert.equal(chatVenue.mode,'generated',JSON.stringify(chatVenue));
  assert(chatVenue.evidence.some(row=>row.kind==='place'||row.kind==='budget'));
  passed('실제 LLM 대화에서 장소·비용 질문',{mode:chatVenue.mode,elapsedMs:Date.now()-started,answer:chatVenue.answer,sourceCount:chatVenue.evidence.length});
  started=Date.now(); const plan=await json('planning-ai',{schemaVersion:1,requestId:'local-group-draft',feature:'GROUP_DRAFT',region:'서울',prompt:'마포에서 직장인 삼겹살 맛집 탐방 모임을 만들고 싶어요.',topics:['FOOD']},owner);
  assert.equal(plan.source,'LLM'); assert.equal(plan.status,'READY',JSON.stringify(plan));
  passed('실제 LLM AI 모임 만들기',{mode:plan.source,elapsedMs:Date.now()-started,result:plan.result});
  const indexed=api.vectorIndex.stats();
  assert(indexed.documents>0 && indexed.embedded>0,'Persistent vectors should exist before restart');
  await api.close();api=undefined;await openApi();
  const before=api.vectorIndex.stats();assert.equal(before.documents,indexed.documents);
  const afterRestart=await json('room-knowledge',{groupId:gid,question:'바닷가에서 사진 찍고 싶어요',mode:'retrieve'},member);
  assert(afterRestart.evidence.some(row=>row.id===semanticId && row.match==='semantic'));
  const reused=api.vectorIndex.stats();assert(reused.reused>0,'Reopened service did not reuse persisted vectors');
  assert.equal(reused.embedded,0,'Unchanged authorized records should not be re-embedded after restart');
  passed('서버 재시작 후 저장 벡터 재사용',{documents:reused.documents,embedded:reused.embedded,reused:reused.reused});
  const beforeDelete=api.vectorIndex.stats().documents;
  await command(owner,'delete-message',{id:semanticId});
  assert(api.vectorIndex.stats().documents<beforeDelete,'Delete trigger must evict the vector immediately');
  const afterDelete=await json('room-knowledge',{groupId:gid,question:'바닷가에서 사진 찍고 싶어요',mode:'retrieve'},member);
  assert(!afterDelete.evidence.some(row=>row.id===semanticId),'Deleted source must not return');
  passed('삭제된 대화의 영속 색인 제거');
  await writeFile(join(directory,'result.json'),JSON.stringify({model,modelUrl,verifiedAt:new Date().toISOString(),results},null,2));
  console.log('검증 데이터와 결과',directory);
} finally { if(api)await api.close(); }
