import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePlaceAssistant} from '../src/placeAssistantModel.ts';
import { inferVenueSituation, parseVenuePreferences, parseVenueRecommendation, recommendVenues, venueAnswerStatus, venueBudgetLabel, venueCuisineCode } from '../src/venueRag.ts';

test('one-line venue situation and per-person budget become structured inputs',()=>{
  assert.deepEqual(inferVenueSituation('부산 회식 8명, 1인당 예산 3.5만원, 조용하고 주차 편한 곳'),{purpose:'TEAM_DINNER',people:8,budgetPerPerson:35000,tags:['QUIET','PARKING']});
  assert.equal(venueCuisineCode('횟집'),'FISH');
  assert.equal(venueCuisineCode('고깃집'),'MEAT');
  assert.equal(venueCuisineCode('모르는 종류'),undefined);
});
test('venue recommendation preserves candidate boundary and separates public and room stars',()=>{
  const recommendation = parseVenueRecommendation({candidates:[
    {place:{id:'a'},score:78,coverage:40,rating:{count:2,average:4},publicRating:{count:3,average:4.5},unknowns:['주차'],evidence:[{type:'rating',label:'확인된 후기 2개'}]},
    {place:{id:'a'}},{place:{id:'outside'}},
    {place:{id:'b'},score:800,rating:{count:0,average:5},publicRating:{count:0,average:5}},
  ],note:'기록 근거'},['a','b']);
  assert.deepEqual(recommendation.candidates.map(item=>item.placeId),['a','b']);
  assert.equal(recommendation.candidates[0].publicRating.average,4.5);
  assert.equal(recommendation.candidates[1].rating.average,null);
  assert.equal(recommendation.candidates[1].score,null);
  assert.deepEqual(recommendation.candidates[0].unknowns,['주차']);
});
test('category estimated costs display source and count; missing fields stay unknown',()=>{
  const budget={label:'고기',source:'모임 정산 기록',scope:'CATEGORY',perPerson:{low:20000,high:30000},total:{low:160000,high:240000},sample:{count:3}};
  assert.match(venueBudgetLabel(budget),/1인 20,000원~30,000원.*합계 160,000원~240,000원.*모임 정산 기록.*근거 3건/u);
  assert.equal(venueBudgetLabel({source:'계획 참고 단가'}),'');
  assert.equal(venueBudgetLabel(null),'');
});
test('preference response keeps opt-in distinct and public sharing removable',()=>{
  assert.deepEqual(parseVenuePreferences({enabled:false,savedPlaceIds:['a'],searches:[],visits:[],publicRatingPlaceIds:['b']}),{enabled:false,savedPlaceIds:['a'],searches:[],visits:[],publicRatingPlaceIds:['b']});
});
test('recommendation calls same-origin with exact scope and hard-filtered candidate IDs',async t=>{
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,'/api/rag/places/recommend');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.headers.get('X-Moimin-Actor'),'actor');
    assert.deepEqual(JSON.parse(options.body),{groupId:'g',activityId:'activity',region:'부산',kind:'FOOD',candidateIds:['a'],people:8,budgetPerPerson:35000});
    return Response.json({candidates:[{place:{id:'a'},score:72,coverage:20,evidence:[],unknowns:[]}],note:'확인한 정보'});
  });
  const result=await recommendVenues('actor',{groupId:'g',activityId:'activity',region:'부산',kind:'FOOD',candidateIds:['a'],people:8,budgetPerPerson:35000},new AbortController().signal);
  assert.deepEqual(result.candidates.map(item=>item.placeId),['a']);
});

test('financial budget wording must not be interpreted as Yesan County',()=>{
  const regular=preparePlaceAssistant({prompt:'부산 가족 4명 식사, 1인당 예산 3만원'},[]);
  assert.equal(regular.region,'부산');
  assert.ok(!regular.issue);
  const cost=preparePlaceAssistant({prompt:'충남 예산군 맛집 추천'},[]);
  assert.equal(cost.region,'충남');
  assert.ok(cost.localityLabels.some(label=>label.includes('예산')));
});


test('grounded AI explanation keeps the ranked result and cites only displayed facts',()=>{
  const budget={category:'MEAT',label:'고기',source:'모임 정산 기록',perPerson:{low:20000,high:30000},total:{low:160000,high:240000}};
  const explanation={mode:'generated',modelAvailable:true,answer:'후보 1의 모임 후기와 예상 비용을 확인해 주세요.',references:[
    {ref:1,kind:'place',placeId:'a',label:'삼겹살 식당'}, {ref:2,kind:'budget',category:'MEAT',label:'고기'},
  ]};
  const raw={candidates:[{place:{id:'a'}, score:79},{place:{id:'outside'},score:100}],budget:[budget],ai:explanation};
  const result=parseVenueRecommendation(raw,['a']);
  assert.equal(result.candidates[0].score,79);
  assert.deepEqual(result.budget,[budget]);
  assert.deepEqual(result.ai,explanation);
  assert.equal(venueAnswerStatus(result.ai),'');
  for(const references of [
    [{ref:1,kind:'place',placeId:'outside',label:'다른 장소'}],
    [{ref:1,kind:'budget',category:'FISH',label:'회'}],
    [...explanation.references,{ref:1,kind:'place',placeId:'a',label:'중복'}],
    [],
  ]){
    const invalid=parseVenueRecommendation({...raw,ai:{...explanation,references}},['a']);
    assert.deepEqual(invalid.candidates,result.candidates);
    assert.equal(invalid.ai.mode,'retrieval');
    assert.equal(invalid.ai.reason,'INVALID_MODEL_RESULT');
    assert.equal('answer' in invalid.ai,false);
  }
});

test('only requested AI answers report old-server or unavailable-model fallback',async t=>{
  const responses=[{candidates:[]},{candidates:[]},{candidates:[],ai:{mode:'retrieval',modelAvailable:true,reason:'MODEL_UNAVAILABLE'}}];
  const modes=[];
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,'/api/rag/places/recommend');modes.push(JSON.parse(options.body).mode);
    return Response.json(responses.shift());
  });
  const criteria={candidateIds:[]}, signal=new AbortController().signal;
  const dataOnly=await recommendVenues('actor',criteria,signal);
  assert.equal(dataOnly.ai,undefined);
  assert.equal(venueAnswerStatus(dataOnly.ai),'');
  const old=await recommendVenues('actor',{...criteria,mode:'answer'},signal);
  assert.equal(old.ai.reason,'MODEL_NOT_CONFIGURED');
  assert.match(venueAnswerStatus(old.ai),/AI 모델 연결 전/u);
  const offline=await recommendVenues('actor',{...criteria,mode:'answer'},signal);
  assert.equal(offline.ai.reason,'MODEL_UNAVAILABLE');
  assert.match(venueAnswerStatus(offline.ai),/AI 설명을 만들지 못했어요/u);
  assert.deepEqual(modes,[undefined,'answer','answer']);
});

test('daily AI quota preserves retrieved venue records and explains the midnight reset', () => {
  const result = parseVenueRecommendation({ candidates: [], ai: { mode: 'retrieval', modelAvailable: true, reason: 'DAILY_AI_LIMIT' } }, []);
  assert.equal(result.ai.reason, 'DAILY_AI_LIMIT');
  assert.match(venueAnswerStatus(result.ai), /자정 이후.*확인된 기록/u);
});
