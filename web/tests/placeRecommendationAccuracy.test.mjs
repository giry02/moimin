import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePlaceAssistant } from '../src/placeAssistantModel.ts';
import { buildPlaceSearchPresentation } from '../src/placeSearchPresentation.ts';
import { matchesRecommendationBusiness, requestedPlaceDistance } from '../src/placeRecommendationCriteria.ts';
import { placeDisplayKind, placeDisplayLabel } from '../src/placeDisplayKind.ts';
import { filterInterestPlaces } from '../src/interestCollectionStore.ts';
import { selectPlanningPlaceCatalogue } from '../src/together/planningPlaces.ts';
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

test('culture facilities route to CT1 and legacy registered art and history venues retain their true subtype',()=>{
  const catalogue=[
    place('museum','서울역사박물관','서울 종로구','LANDMARK','시립 박물관'),
    place('gallery','국립현대미술관 서울','서울 종로구','LEISURE','문화,예술 > 문화시설 > 미술관'),
    place('exhibit','문화역서울284','서울 중구','LEISURE','문화,예술 > 문화시설 > 전시관'),
    place('theatre','서울극장','서울 종로구','LEISURE','문화,예술 > 문화시설 > 영화관'),
    place('park','서울숲','서울 성동구','LANDMARK','공원'),
    place('sports','서울 볼링장','서울 종로구','LEISURE','운동시설'),
    place('nearby-park','박물관앞공원','서울 종로구','LANDMARK','공원'),
    place('wrong','부산시립미술관','부산 해운대구','LEISURE','문화시설 > 미술관'),
  ];
  const museum=preparePlaceAssistant({prompt:'서울 종로구 박물관'},catalogue);
  assert.equal(museum.cultureRequested,true);
  assert.deepEqual(museum.requestedKinds,['LEISURE']);assert.deepEqual(museum.localPlaceIds,['museum']);
  const gallery=preparePlaceAssistant({prompt:'서울 종로구 미술관'},catalogue);
  assert.deepEqual(gallery.localPlaceIds,['gallery']);
  const broad=preparePlaceAssistant({prompt:'서울 종로구 문화시설'},catalogue);
  assert.deepEqual(broad.localPlaceIds,['museum','gallery','theatre']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 종로구 문화 시설'},catalogue).localPlaceIds,broad.localPlaceIds);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 종로구',kind:'CULTURE'},catalogue).localPlaceIds,broad.localPlaceIds);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 종로구 레저'},catalogue).localPlaceIds,['sports']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 명소'},catalogue).localPlaceIds,['park','nearby-park']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 종로구 카페',kind:'CULTURE'},catalogue).localPlaceIds,[]);
  const actual={name:'서울역사박물관',area:'서울 종로구',address:'서울 종로구 새문안로 55',category:'문화,예술 > 문화시설 > 박물관',categoryCode:'CT1',lat:37.55,lng:126.97};
  assert.ok(matchesRecommendationBusiness(actual,museum.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,categoryCode:'AT4'},museum.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,name:'서울극장',category:'문화,예술 > 문화시설 > 영화관'},museum.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,name:'국립현대미술관 서울',category:'문화,예술 > 문화시설 > 미술관'},museum.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,name:'박물관전시갤러리',category:'문화,예술 > 문화시설 > 미술관 > 박물관전시갤러리'},museum.constraints));
  assert.ok(matchesRecommendationBusiness({...actual,name:'국립현대미술관 서울',category:'문화,예술 > 문화시설 > 미술관'},gallery.constraints));
});

test('stay subtype queries preserve hotel, pension and guesthouse instead of unrelated lodging',()=>{
  const catalogue=[
    place('hotel','신라호텔','서울 중구','STAY','숙박 > 호텔'),
    place('motel','호텔식 무인모텔','서울 중구','STAY','숙박 > 모텔'),
    place('guest','서울 게스트하우스','서울 중구','STAY','숙박 > 게스트하우스'),
    place('pension','서울하우스 펜션','서울 중구','STAY','숙박 > 펜션'),
    place('outside','부산 호텔','부산 중구','STAY','숙박 > 호텔'),
  ];
  const hotel=preparePlaceAssistant({prompt:'서울 중구 호텔'},catalogue);
  assert.deepEqual(hotel.localPlaceIds,['hotel']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 중구 숙소'},catalogue).localPlaceIds,['hotel','motel','guest','pension']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 중구 펜션'},catalogue).localPlaceIds,['pension']);
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 중구 게스트하우스'},catalogue).localPlaceIds,['guest']);
  const actual={name:'신라호텔',area:'서울 중구',address:'서울 중구 동호로 249',category:'숙박 > 호텔',categoryCode:'AD5',lat:37.55,lng:126.97};
  assert.ok(matchesRecommendationBusiness(actual,hotel.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,name:'호텔식 무인모텔',category:'숙박 > 모텔'},hotel.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,name:'호텔식 무인모텔',category:'숙박 > 여관,모텔 > 호텔식 무인모텔'},hotel.constraints));
  assert.ok(!matchesRecommendationBusiness({...actual,name:'게스트하우스',category:'숙박 > 게스트하우스'},hotel.constraints));
});

test('generic meal intent removes actual snack/bakery categories without narrowing FOOD browse or dessert requests',()=>{
  const catalogue=[
    {...place('meal','서울역 한식집','서울 중구','FOOD','음식점 > 한식'),source:'KAKAO'},
    {...place('snack','서울역 제과','서울 중구','FOOD','음식점 > 간식 > 제과,베이커리'),source:'KAKAO'},
    {...place('salad','맛있는 샐러드','서울 중구','FOOD','음식점 > 샐러드'),source:'KAKAO'},
    {...place('fast','서울역 버거','서울 중구','FOOD','음식점 > 패스트푸드 > 햄버거'),source:'KAKAO'},
    {...place('dessert','서울 디저트카페','서울 중구','CAFE','음식점 > 카페 > 디저트카페'),source:'KAKAO'},
  ];
  for(const word of ['맛집','식당','식사','밥집','레스토랑','회식']) {
    const prepared=preparePlaceAssistant({prompt:'서울 중구 '+word,kind:'FOOD'},catalogue);
    assert.equal(prepared.constraints.mealRequired,true);assert.deepEqual(prepared.localPlaceIds,['meal','salad','fast'],word);
  }
  assert.deepEqual(preparePlaceAssistant({prompt:'서울 중구 음식점',kind:'FOOD'},catalogue).localPlaceIds,['meal','snack','salad','fast']);
  assert.equal(preparePlaceAssistant({prompt:'서울 중구 디저트 맛집'},catalogue).constraints.mealRequired,false);
  const c=preparePlaceAssistant({prompt:'서울 중구 맛집'},catalogue).constraints;
  const meal={name:'서울 한식집',area:'서울 중구',address:'서울 중구 세종대로 12',category:'음식점 > 한식',categoryCode:'FD6',lat:37.55,lng:126.97};
  assert.ok(matchesRecommendationBusiness(meal,c));
  assert.ok(!matchesRecommendationBusiness({...meal,name:'한식맛집 베이커리',category:'음식점 > 간식 > 베이커리'},c));
  assert.ok(matchesRecommendationBusiness({...meal,name:'버거',category:'음식점 > 패스트푸드 > 햄버거'},c));
});


test('saved and generic place displays preserve physical culture subtypes without changing persisted kinds',()=>{
  const catalogue=[
    {...place('museum','서울역사박물관','서울 종로구','LANDMARK','시립 박물관'),tags:['박물관']},
    {...place('gallery','국립현대미술관 서울','서울 종로구','LEISURE','문화,예술 > 문화시설 > 미술관'),source:'KAKAO'},
    {...place('theatre','문화역서울284 RTO','서울 중구','LEISURE','문화,예술 > 문화시설 > 공연장,연극극장'),source:'KAKAO'},
    {...place('ambiguous','문화 공간','서울 종로구','LEISURE','문화,예술 > 문화시설'),source:'KAKAO'},
    {...place('typedoverride','박물관 이름의 볼링장','서울 종로구','LEISURE','스포츠 > 스포츠시설 > 박물관'),source:'KAKAO'},
    place('park','박물관앞공원','서울 성동구','LANDMARK','공원'),
    place('trail','서울숲','서울 성동구','LANDMARK','미술관 근처 공원'),
    place('sport','서울 볼링장','서울 종로구','LEISURE','운동시설'),
    place('cafe','박물관카페','서울 종로구','CAFE','카페'),
    {...place('missing','기타 장소','서울 종로구','LEISURE',''),description:undefined,source:'KAKAO'},
  ];
  const category=place=>[placeDisplayKind(place),placeDisplayLabel(place)];
  assert.deepEqual(catalogue.map(category),[
    ['CULTURE','문화시설 · 박물관'],['CULTURE','문화시설 · 미술관'],['CULTURE','문화시설 · 공연장'],['CULTURE','문화시설'],
    ['LEISURE','레저'],['LANDMARK','랜드마크'],['LANDMARK','랜드마크'],['LEISURE','레저'],['CAFE','카페'],['LEISURE','레저'],
  ]);
  assert.deepEqual(filterInterestPlaces(catalogue,undefined,'','CULTURE').map(p=>p.id),['museum','gallery','theatre','ambiguous']);
  assert.deepEqual(filterInterestPlaces(catalogue,undefined,'','LEISURE').map(p=>p.id),['typedoverride','sport','missing']);
  assert.deepEqual(selectPlanningPlaceCatalogue(catalogue,'','CULTURE').map(p=>p.id),['museum','gallery','theatre','ambiguous']);
  assert.deepEqual(selectPlanningPlaceCatalogue(catalogue,'','LANDMARK').map(p=>p.id),['park','trail']);
  const prepared=preparePlaceAssistant({prompt:'서울 종로구 문화시설'},catalogue);
  assert.deepEqual(prepared.localPlaceIds,['museum','gallery','ambiguous']);
  assert.deepEqual(catalogue.slice(0,4).map(p=>p.kind),['LANDMARK','LEISURE','LEISURE','LEISURE']);
});
