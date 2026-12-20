import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePlaceAssistant } from '../src/placeAssistantModel.ts';
import { buildPlaceSearchPresentation } from '../src/placeSearchPresentation.ts';
import { matchesRecommendationBusiness, requestedPlaceDistance } from '../src/placeRecommendationCriteria.ts';
const place=(id,name,area,kind,description,lat=37.55,lng=127.05)=>({id,name,area,kind,description,lat,lng,address:area+' 1',image:'',note:'',duration:'',locationVerified:true});
const rows=[
  place('ediya-seoul','이디야커피 성수점','서울 성동구 성수동1가','CAFE','음식점 > 카페 > 이디야커피'),
  place('ediya-busan','이디야커피 부산점','부산 동구','CAFE','음식점 > 카페 > 이디야커피'),
  place('other-cafe','로우커피스탠드','서울 성동구 성수동1가','CAFE','음식점 > 카페'),
  place('not-brand','이디야캡슐무인카페 서울역점','서울 중구','CAFE','음식점 > 카페 > 무인카페'),
  place('ediya-dong2','이디야커피 성수2점','서울 성동구 성수동2가','CAFE','카페 > 이디야커피'),
  place('seafood','서울회센터','서울 중구','FOOD','음식점 > 일식 > 회'),
  place('pork','구월 고기집','인천 남동구 구월동','FOOD','음식점 > 한식 > 삼겹살'),
  place('pork-other','구월 카페','인천 남동구 구월동','CAFE','음식점 > 카페'),
];
test('brand queries constrain actual name/category and region without unrelated fallback',()=>{
  const prepared=preparePlaceAssistant({prompt:'서울 이디야'},rows);
  assert.deepEqual(prepared.requestedKinds,['CAFE']);
  assert.deepEqual(prepared.localPlaceIds,['ediya-seoul','ediya-dong2']);
  assert.deepEqual(prepared.candidateIds,prepared.localPlaceIds);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 EDIYA'},rows).localPlaceIds,prepared.localPlaceIds);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 강남구 이디야'},rows).localPlaceIds,[]);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 이디야',kind:'FOOD'},rows).localPlaceIds,[]);
});
test('exact city district and legal dong aliases intersect with requested cuisine',()=>{
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 성수동1가 카페'},rows).localPlaceIds,['ediya-seoul','other-cafe']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 성수동 카페'},rows).localPlaceIds,['ediya-seoul','other-cafe','ediya-dong2']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 카페 송정동'},rows).localPlaceIds,[]);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 카페 송정동'},rows).localityLabels,['송정동']);
  assert.deepEqual(preparePlaceAssistant({prompt:'인천 구월동 삼겹살'},rows).localPlaceIds,['pork']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 카페',district:'성동구',neighborhood:'성수동2가'},rows).localPlaceIds,['ediya-dong2']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 카페',region:'부산'},rows).localPlaceIds,[]);
});
test('provider results require same city/area/category/brand and do not accept capsule shop',()=>{
  const criteria=preparePlaceAssistant({prompt:'서울 성수동 이디야'},rows).constraints;
  const actual={name:'이디야커피 성수점',area:'서울 성동구 성수동1가',address:'서울 성동구 왕십리로 1',category:'음식점 > 카페 > 이디야커피',categoryCode:'CE7',lat:37.55,lng:127.05};
  assert.ok(matchesRecommendationBusiness(actual,criteria));
  for(const candidate of [{...actual,area:'부산 중구',address:'부산 중구 1'}, {...actual,area:'서울 강남구 역삼동',address:'서울 강남구 1'}, {...actual,name:'로우커피스탠드',category:'음식점 > 카페'}, {...actual,categoryCode:'FD6'}, {...actual,name:'이디야캡슐무인카페 성수역점',category:'음식점 > 카페 > 무인카페'}]) assert.ok(!matchesRecommendationBusiness(candidate,criteria),candidate.name+' '+candidate.area);
});
test('distance requires an explicit valid origin and filters before sorting/counting',()=>{
  const nearby=[place('far','먼 카페','서울 중구','CAFE','카페',37.61,126.97),place('mid','중간 카페','서울 중구','CAFE','카페',37.555,126.97),place('near','가까운 카페','서울 중구','CAFE','카페',37.551,126.97),{...place('invalid','미확인 카페','서울 중구','CAFE','카페'),locationVerified:false}];
  assert.match(preparePlaceAssistant({prompt:'서울 카페 반경 1km'},nearby).issue,/거리 기준/);
  const origin={name:'기준 장소',lat:37.55,lng:126.97};
  const input={prompt:'서울 카페 반경 1km 1곳',origin};
  const prepared=preparePlaceAssistant(input,nearby);
  assert.equal(prepared.issue,'');assert.equal(prepared.radiusMeters,1000);
  assert.deepEqual(prepared.localPlaceIds,['mid','near']);
  const presented=buildPlaceSearchPresentation({input,places:nearby,resultIds:['far','mid','near','invalid'],sort:'DISTANCE',origin,mode:'catalog'});
  assert.deepEqual(presented.rows.map(row=>row.place.id),['near']);
  assert.ok(presented.rows[0].distanceKm>0&&presented.rows[0].distanceKm<0.2);
  assert.equal(requestedPlaceDistance('카페 500m 이내').radiusMeters,500);
  assert.match(requestedPlaceDistance('반경 50km').issue,/20km/);
  const c=prepared.constraints, candidate={name:'카페',area:'서울 중구',address:'서울 중구 1',category:'음식점 > 카페',categoryCode:'CE7',lat:37.551,lng:126.97};
  assert.ok(matchesRecommendationBusiness(candidate,c));assert.ok(!matchesRecommendationBusiness({...candidate,lat:37.61},c));
});
test('unverified preferences stay separate and a concise unfamiliar name stays precise',()=>{
  const v=preparePlaceAssistant({prompt:'서울 조용하고 주차 가능한 성수동 카페'},rows);
  assert.ok(v.unverified.includes('주차'));assert.ok(v.unverified.includes('혼잡도'));assert.equal(v.specificTerms.length,0);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 로우커피스탠드'},rows).localPlaceIds,['other-cafe']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 가상의업체'},rows).localPlaceIds,[]);
});
