import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectPublicPlanningCatalog, loadPublicPlanningCatalog } from '../server/publicPlanningCatalog.mjs';
import { seedPublicPlaces } from '../server/local/catalog.mjs';
import { createVenueAnswer } from '../server/local/venue-answer.mjs';
import { selectCreationAiCandidates } from '../src/together/creationAiCandidates.ts';
import { interpretCreationPrompt } from '../src/together/creationPlanner.ts';

test('a fresh and a legacy local place catalog preserve verified public addresses and coordinates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moimin-catalog-metadata-'));
  const file = join(dir, 'catalog.json');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE sample_catalog(section TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    const cafe = { id:'cafe', name:'비비비당', kind:'CAFE', area:'부산 해운대', address:'부산 해운대구 달맞이길 239-16',
      locationVerified:true, lat:35.16249, lng:129.18504, description:'가볼 찻집' };
    const privatePlace = { ...cafe, id:'private', personal:true, address:'private address' };
    const unverified = { ...cafe, id:'unknown', locationVerified:false };
    const rows = projectPublicPlanningCatalog([cafe, privatePlace, unverified], () => '부산');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].address, cafe.address);
    assert.equal(rows[0].locationVerified, true);
    assert.equal(rows[1].lat, undefined);
    writeFileSync(file, JSON.stringify(rows));
    assert.deepEqual(await loadPublicPlanningCatalog(file), rows);
    seedPublicPlaces(db, file);
    const read = () => JSON.parse(db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get().payload);
    assert.equal(read()[0].address, cafe.address);
    assert.equal(read()[0].locationVerified, true);
    const legacy = read().map(place=>place.id==='cafe'?{...place,address:'',locationVerified:false}:place);
    legacy.push({id:'extra',name:'Other source',kind:'FOOD',address:'Existing record'});
    db.prepare("UPDATE sample_catalog SET payload=? WHERE section='places'").run(JSON.stringify(legacy));
    seedPublicPlaces(db, file);
    assert.equal(read()[0].address, cafe.address);
    assert.equal(read()[0].locationVerified, true);
    assert.equal(read().at(-1).address, 'Existing record');
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('place answer never describes a nonexistent place using a budget-only source', async () => {
  const ranked = { criteria:{issues:[],question:'카페 추천',budgetPerPerson:null}, candidates:[], budget:[{category:'CAFE',label:'카페'}] };
  const service = createVenueAnswer({generate:async()=>{ throw new Error('Budget-only should not call a model'); }});
  assert.equal(service.canAnswer(ranked), false);
  assert.equal((await service.answer(ranked,new AbortController().signal)).ai.reason, 'INSUFFICIENT_EVIDENCE');
});

test('venue AI qualifies unverified dining capacity while preserving ranked evidence and references', async () => {
  const observed = '장소 후보 1과 2는 서울 성동구에서 4명이 식사할 수 있는 장소입니다. 그러나 두 장소 모두 모임 후기 별점, 4명 예약 및 좌석 가능 여부, 1인 이용 금액이 확인되지 않았습니다. 따라서 이 정보들을 확인한 후에 최종 결정하는 것이 좋을 것입니다.';
  const ranked = {
    criteria:{issues:[],question:'서울 성동구에서 4명 식사',people:4},
    candidates:['venue-1','venue-2'].map(id => ({place:{id,name:id},evidence:[],unknowns:['4명 예약·좌석 가능 여부']})),
    budget:[],
  };
  const calls = [];
  const service = createVenueAnswer({generate:async input => { calls.push(input); return {answer:observed,refs:[1,2]}; }});
  const signal = new AbortController().signal;
  const result = await service.answer(ranked,signal);
  assert.equal(calls.length,1);
  assert.match(calls[0].instruction,/criteria.people은 검색에 입력한 인원수/);
  assert.match(calls[0].instruction,/예약과 좌석은 확인이 필요해요/);
  assert.equal(result.ai.mode,'generated');
  assert.equal(result.ai.answer,observed.replace('4명이 식사할 수 있는 장소입니다','4명 식사 모임 후보로 볼 수 있습니다'));
  assert.deepEqual(result.ai.references.map(ref => ref.placeId),['venue-1','venue-2']);
  assert.strictEqual(result.candidates,ranked.candidates);
  const verified = {...ranked,candidates:ranked.candidates.map(candidate => ({...candidate,unknowns:[]}))};
  assert.equal((await service.answer(verified,signal)).ai.answer,observed);
});

test('venue AI preserves explicit capacity uncertainty', async () => {
  const answer = '장소 후보 1이 4명이 식사할 수 있는 장소인지 확인해야 합니다. 예약·좌석은 미확인 상태입니다.';
  const ranked = {criteria:{issues:[],question:'4명 식사',people:4},candidates:[{place:{id:'venue',name:'venue'},evidence:[],unknowns:['4명 예약·좌석 가능 여부']}],budget:[]};
  const service = createVenueAnswer({generate:async () => ({answer,refs:[1]})});
  const result = await service.answer(ranked,new AbortController().signal);
  assert.equal(result.ai.mode,'generated');
  assert.equal(result.ai.answer,answer);
});

test('venue AI identifies registered evidence without implying an external website lookup', async () => {
  const observed = 'Website에서 확인한 장소 후보 1과 2는 서울 성동구에서 식사 모임 후보로 참고할 수 있어요. 입력한 인원에 대한 예약과 좌석은 확인이 필요해요. 일반 식사 비용 참고자료에 따르면, 4명이서 식사하는 경우 1인당 9,000원에서 24,000원 사이의 비용이 예상되며, 총 비용은 36,000원에서 96,000원 사이로 예상돼요. 이 장소의 1인 이용 금액은 확인이 필요해요.';
  const ranked = {
    criteria:{issues:[],question:'서울 성동구에서 4명 식사',people:4},
    candidates:['venue-1','venue-2'].map(id => ({place:{id,name:id},evidence:[],unknowns:['4명 예약·좌석 가능 여부']})),
    budget:[{category:'MEAL',label:'일반 식사',perPerson:{low:9000,high:24000},total:{low:36000,high:96000}}],
  };
  let modelAnswer = observed;
  const service = createVenueAnswer({generate:async ({instruction}) => {
    assert.match(instruction,/앱에 등록된 장소 정보/);
    assert.match(instruction,/외부 웹사이트를 직접 조회하거나 확인했다고 표현하지 마세요/);
    return {answer:modelAnswer,refs:[1,2,3]};
  }});
  const signal = new AbortController().signal;
  const corrected = observed.replace('Website에서 확인한','등록 정보에서 찾은');
  const result = await service.answer(ranked,signal);
  assert.equal(result.ai.mode,'generated');
  assert.equal(result.ai.answer,corrected);
  assert.deepEqual(result.ai.references.map(ref => ref.placeId ?? ref.category),['venue-1','venue-2','MEAL']);
  assert.strictEqual(result.candidates,ranked.candidates);
  modelAnswer = observed.replace('Website','웹사이트');
  assert.equal((await service.answer(ranked,signal)).ai.answer,corrected);
  modelAnswer = '장소 후보 1과 2를 참고할 수 있어요. 입력한 인원에 대한 예약과 좌석은 확인이 필요해요.';
  assert.equal((await service.answer(ranked,signal)).ai.answer,modelAnswer);
});

test('district-scoped appointment drafts include eligible cafes without treating generic meeting verbs as names', () => {
  const cafe = { id:'haeundae-cafe', name:'비비비당', kind:'CAFE', area:'부산 해운대', address:'부산 해운대구 달맞이길 239-16',
    locationVerified:true, lat:35.16249, lng:129.18504, description:'가볼 찻집' };
  const elsewhere = {...cafe,id:'other-cafe',area:'부산 수영구',address:'부산 수영구 광안로 1'};
  const restaurant = {...cafe,id:'food',name:'갈비집',kind:'FOOD'};
  const brief = interpretCreationPrompt('부산 해운대구에서 4명과 카페에 모이는 약속, 1인 예산 2만원',{purpose:'MEETUP'});
  assert.deepEqual(selectCreationAiCandidates(brief, [cafe, elsewhere, restaurant]).map(place => place.id), ['haeundae-cafe']);
});

test('mixed appointment requests apply a verified named anchor and reject unresolved distance origins', () => {
  const park = { id:'walk-anchor', name:'검수공원', kind:'LANDMARK', area:'서울 성동구', address:'서울 성동구 검수로 1',
    locationVerified:true, lat:37.5444, lng:127.0374, description:'산책할 수 있는 공원', tags:['공원','산책'] };
  const nearby = { ...park, id:'near-cafe', name:'검수카페', kind:'CAFE', lat:37.545, address:'서울 성동구 검수로 2' };
  const far = { ...nearby, id:'far-cafe', name:'먼카페', lng:127.08 };
  const otherDistrict = { ...nearby,id:'other-district',name:'다른동카페',area:'서울 광진구',address:'서울 광진구 검수로 3' };
  const unverified = { ...nearby,id:'unverified-cafe',name:'미검증카페',locationVerified:false };
  const restaurant = { ...nearby,id:'near-food',name:'다른식당',kind:'FOOD' };
  const catalog = [park, nearby, far, otherDistrict, unverified, restaurant];
  const request = '서울 성동구 검수공원에서 4명이 산책하고 근처 500m 이내 카페에서 커피 마실 약속';
  const brief = interpretCreationPrompt(request,{purpose:'MEETUP'});
  assert.deepEqual(selectCreationAiCandidates(brief,catalog).map(place=>place.id),['near-cafe','walk-anchor']);
  assert.deepEqual(selectCreationAiCandidates(brief,[{...park,locationVerified:false},...catalog.slice(1)]),[]);
  assert.deepEqual(selectCreationAiCandidates(brief,[{...park,id:'duplicate-anchor'},...catalog]),[]);
  const current = interpretCreationPrompt('서울 성동구 현재 위치 근처 500m 이내 검수공원과 카페에서 만날 약속',{purpose:'MEETUP'});
  assert.deepEqual(selectCreationAiCandidates(current,catalog),[]);
});
