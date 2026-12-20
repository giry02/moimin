import test from 'node:test';
import assert from 'node:assert/strict';
import { askRoomKnowledge, knowledgeEvidenceInScope, parseRoomKnowledgeResult, roomKnowledgeError } from '../src/together/roomKnowledge.ts';
import { ServiceError } from '../src/serviceRequest.ts';

const scope={groupId:'group-1'};
const message={id:'m-1',kind:'message',groupId:'group-1',activityId:'',roomId:'group:group-1',label:'대화',excerpt:'오후 2시에 출발해요.',createdAt:'2026-12-20T05:00:00Z'};
const appointment={id:'a-1',kind:'appointment',groupId:'group-1',activityId:'a-1',roomId:'activity:a-1',label:'주말 약속',excerpt:'14:00 집결'};
const retrieval={mode:'retrieval',modelAvailable:false,answer:'관련 기록을 찾았어요.',evidence:[message,appointment]};
test('group and activity evidence is validated with exact scope, and appointment facts stay accessible from the group',()=>{
  assert.deepEqual(parseRoomKnowledgeResult(retrieval,scope),retrieval);
  assert.equal(knowledgeEvidenceInScope(appointment,scope),true);
  assert.equal(knowledgeEvidenceInScope(appointment,{...scope,activityId:'a-1'}),true);
  assert.equal(knowledgeEvidenceInScope(message,{...scope,activityId:'a-1'}),false);
  for(const bad of [{...message,groupId:'group-2'}, {...message,activityId:'a-1',roomId:'activity:a-1'}, {...appointment,id:'a-99'}, {...message,roomId:'group:other'}, {...message,excerpt:'a'.repeat(701)}]) {
    assert.throws(()=>parseRoomKnowledgeResult({...retrieval,evidence:[bad]},scope),ServiceError);
  }
  assert.throws(()=>parseRoomKnowledgeResult({...retrieval,mode:'generated'},scope),ServiceError);
  assert.throws(()=>parseRoomKnowledgeResult({...retrieval,mode:'generated',modelAvailable:true,evidence:[]},scope),ServiceError);
  assert.equal(parseRoomKnowledgeResult({...retrieval,mode:'generated',modelAvailable:true,evidence:[message]},scope).mode,'generated');
});
test('client uses a same-origin authenticated bounded question and only requested mode, with no local history payload',async t=>{
  let body;
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,'/api/room-knowledge');assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');
    assert.equal(options.headers.get('X-Requested-With'),'Spotlog');assert.equal(options.method,'POST');
    body=JSON.parse(options.body);
    return Response.json(retrieval);
  });
  assert.deepEqual(await askRoomKnowledge(scope,'  시간 알려줘  ','retrieve'),retrieval);
  assert.deepEqual(body,{groupId:'group-1',question:'시간 알려줘',mode:'retrieve'});
  await assert.rejects(askRoomKnowledge(scope,'a'.repeat(501),'retrieve'),error=>error instanceof ServiceError&&error.status===400);
});
test('AI fallback remains retrieval and room errors use actionable Korean messages',()=>{
  const fallback=parseRoomKnowledgeResult({...retrieval,reason:'MODEL_NOT_CONFIGURED'},scope);
  assert.equal(fallback.mode,'retrieval');assert.equal(fallback.reason,'MODEL_NOT_CONFIGURED');
  assert.match(roomKnowledgeError(new ServiceError(403,'forbidden')),/가입 상태/);
  assert.match(roomKnowledgeError(new ServiceError(429,'limit')),/잠시 후/);
  assert.match(roomKnowledgeError(new ServiceError(504,'timeout')),/기록 검색/);
});

test('place and budget retrieval evidence stay in the selected room',()=>{
  const item={...message,id:'canonical-venue',kind:'place',label:'추천 장소'};
  const budget={...message,id:'summary',kind:'budget',label:'예상 비용'};
  assert.deepEqual(parseRoomKnowledgeResult({...retrieval,evidence:[item,budget]},scope).evidence,[item,budget]);
  assert.throws(()=>parseRoomKnowledgeResult({...retrieval,evidence:[{...item,activityId:'other',roomId:'activity:other'}]},scope),ServiceError);
  assert.throws(()=>parseRoomKnowledgeResult({...retrieval,evidence:[budget]},{...scope,activityId:'a-1'}),ServiceError);
});
