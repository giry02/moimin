package kr.moimin.android;

import java.util.*;
import org.json.JSONObject;

/** No UI or network. Run on Android with app_process so org.json is the platform implementation. */
public final class PlaceRecommendationTest {
    private static JSONObject place(String id,String kind,String name,String area,String address,String description,double lat,double lng) throws Exception {
        return new JSONObject().put("id",id).put("kind",kind).put("name",name).put("area",area).put("address",address).put("description",description).put("lat",lat).put("lng",lng);
    }
    private static List<JSONObject> rows(JSONObject... places){return Arrays.asList(places);}
    private static void expect(String label,PlaceRecommendation.Criteria criteria,List<JSONObject> places,String... ids){
        List<String> actual=new ArrayList<>();for(JSONObject place:PlaceRecommendation.rank(criteria,places,null))actual.add(place.optString("id"));
        if(!actual.equals(Arrays.asList(ids)))throw new AssertionError(label+" expected "+Arrays.toString(ids)+", got "+actual+"; criteria="+criteria.summary()+"; issue="+criteria.issue);
        System.out.println("PASS "+label+" "+actual);
    }
    private static void check(boolean condition,String message){if(!condition)throw new AssertionError(message);System.out.println("PASS "+message);}
    public static void main(String[] args) throws Exception {
        JSONObject ediya=place("ediya","CAFE","이디야커피랩","서울 강남구 논현동","서울 강남구 논현로 636","음식점 > 카페 > 커피전문점 > 이디야커피",37.514,127.033);
        JSONObject star=place("star","CAFE","스타벅스 서울역점","서울 중구","서울 중구 한강대로 405","음식점 > 카페 > 커피전문점 > 스타벅스",37.556,126.97);
        JSONObject capsule=place("capsule","CAFE","스타벅스캡슐무인카페 서울역점","서울 중구","서울 중구 한강대로 400","음식점 > 카페 > 무인카페",37.555,126.97);
        JSONObject sameWard=place("sameWard","CAFE","일반 카페","서울 강남구 역삼동","서울 강남구 테헤란로 121","카페",37.5,127.03);
        JSONObject sameDongFood=place("food","FOOD","논현 식당","서울 강남구 논현동","서울 강남구 논현로 600","음식점 > 한식",37.514,127.033);
        JSONObject otherCity=place("otherCity","CAFE","이디야커피 부산점","부산 동구","부산 동구 중앙대로 206","음식점 > 카페 > 커피전문점 > 이디야커피",35.115,129.04);
        JSONObject falseBrand=place("falseBrand","CAFE","다른 카페","서울 강남구 논현동","서울 강남구 논현로 622","이디야 옆의 다른 카페",37.514,127.033);
        List<JSONObject> metro=rows(ediya,star,capsule,sameWard,sameDongFood,otherCity,falseBrand);
        expect("서울 Ediya",PlaceRecommendation.parse("서울 Ediya","",metro),metro,"ediya");
        JSONObject ediyaBranch=place("ediyaBranch","CAFE","이디야커피 강남2호점","서울 강남구 역삼동","서울 강남구 테헤란로 1","음식점 > 카페 > 커피전문점 > 이디야커피",37.5,127.03);
        JSONObject mentionsLab=place("referenceLab","CAFE","성수 다른 카페","서울 성동구 성수동","서울 성동구 성수이로 40","이디야커피랩을 참고한 별도의 카페",37.54,127.05);
        List<JSONObject> branches=rows(ediya,ediyaBranch,mentionsLab);
        expect("서울 Ediya real branches",PlaceRecommendation.parse("서울 Ediya","",branches),branches,"ediyaBranch","ediya");
        expect("서울 이디야커피랩 exact lab only",PlaceRecommendation.parse("서울 이디야커피랩","",branches),branches,"ediya");
        expect("성수동 이디야커피랩 excluded even when description references lab",PlaceRecommendation.parse("서울 성동구 성수동 이디야커피랩","",branches),branches);
        expect("unknown local catalog branch remains name-only",PlaceRecommendation.parse("서울 이디야커피랩","",rows(ediyaBranch,mentionsLab)),branches,"ediya");
        expect("서울 스타벅스 브랜드",PlaceRecommendation.parse("서울 Starbucks","",metro),metro,"star");
        expect("서울 강남구 논현동 카페",PlaceRecommendation.parse("서울 강남구 논현동 카페","",metro),metro,"ediya","falseBrand");
        expect("서울 카페 말고 음식점",PlaceRecommendation.parse("서울 카페 말고 음식점","",metro),metro,"food");
        expect("서울 Ediya wrong selected category",PlaceRecommendation.parse("서울 Ediya","FOOD",metro),metro);
        JSONObject seongsu1=place("one","CAFE","성수 카페","서울 성동구 성수동1가","서울 성동구 왕십리로 40","카페",37.544,127.039);
        JSONObject seongsu2=place("two","CAFE","성수 두번째","서울 성동구 성수동2가","서울 성동구 연무장길 50","카페",37.543,127.05);
        JSONObject seongdong=place("wrongTown","CAFE","성동 카페","서울 성동구 행당동","서울 성동구 행당로 20","카페",37.555,127.036);
        List<JSONObject> seongsu=rows(seongsu1,seongsu2,seongdong,ediya);
        expect("성수동 parent includes legal subdivisions",PlaceRecommendation.parse("서울 성수동 카페","",seongsu),seongsu,"one","two");
        expect("성수동2가 exact",PlaceRecommendation.parse("서울 성수동2가 카페","",seongsu),seongsu,"two");
        expect("성수 없는 지역 후보 제외",PlaceRecommendation.parse("서울 성수 카페","",seongsu),seongsu,"one","two");
        JSONObject fish=place("fish","FOOD","구월 횟집","인천 남동구 구월동","인천 남동구 인주대로 600","음식점 > 회",37.45,126.7);
        JSONObject meat=place("meat","FOOD","회식 고깃집","인천 남동구 구월동","인천 남동구 인주대로 610","회식 전문 고기구이",37.45,126.7);
        JSONObject wrongArea=place("wrongArea","FOOD","논현 횟집","인천 남동구 논현동","인천 남동구 논고개로 20","음식점 > 회",37.42,126.72);
        JSONObject wrongType=place("wrongType","CAFE","구월 카페","인천 남동구 구월동","인천 남동구 인주대로 620","카페",37.451,126.7);
        List<JSONObject> guwol=rows(fish,meat,wrongArea,wrongType);
        expect("인천 남동구 구월동 횟집",PlaceRecommendation.parse("인천 남동구 구월동 횟집","",guwol),guwol,"fish");
        JSONObject near=place("near","CAFE","해운대 가까운 카페","부산 해운대구 우동","부산 해운대구 해운대로 100","카페",35.16,129.16);
        JSONObject far=place("far","CAFE","해운대 먼 카페","부산 해운대구 중동","부산 해운대구 해운대로 600","카페",35.176,129.16);
        JSONObject wrongCityClose=place("wrongCityClose","CAFE","기장 카페","부산 기장군 장안읍","부산 기장군 해맞이로 280","카페",35.161,129.16);
        JSONObject zero=place("zero","CAFE","미확인 카페","부산 해운대구 우동","부산 해운대구 해운대로 200","카페",35.16,129.16).put("locationVerified",false);
        JSONObject middle=place("middle","CAFE","해운대 중간 카페","부산 해운대구 우동","부산 해운대구 해운대로 300","카페",35.165,129.16);
        List<JSONObject> around=rows(far,wrongCityClose,middle,zero,near);
        PlaceRecommendation.Criteria radius=PlaceRecommendation.parse("부산 해운대 1km 이내 카페","",around);
        check(radius.needsOrigin()&&radius.radiusKm==1&&"CAFE".equals(radius.singleKind()),"distance requires confirmed origin");
        expect("no origin never expands radius",radius,around);
        expect("1km within same district and category",radius.withOrigin(35.16,129.16,0),around,"near","middle");
        PlaceRecommendation.Criteria three=PlaceRecommendation.parse("부산 해운대 반경 3km 카페","",around).withOrigin(35.16,129.16,0);
        expect("3km distance nearest first",three,around,"near","middle","far");
        check(three.distanceKm(middle)>0.5&&three.distanceKm(middle)<0.6&&three.distanceKm(far)>1.7&&three.distanceKm(far)<1.9,"distance Haversine");
        expect("explicit 500m does not broaden textual 1km",radius.withOrigin(35.16,129.16,.5),around,"near");
        check("부산 해운대 카페".equals(radius.searchQuery()),"provider keyword removes distance language");
        check("서울 이디야".equals(PlaceRecommendation.parse("서울 Ediya","",metro).searchQuery()),"canonical provider brand query");
        expect("multiple categories union",PlaceRecommendation.parse("인천 구월동 횟집 카페","",guwol),guwol,"fish","wrongType");
        expect("unrelated keyword must not match region",PlaceRecommendation.parse("서울 특별맛집XYZ","",metro),metro);
        expect("contradictory city",PlaceRecommendation.parse("서울 부산 카페","",metro),metro);
        JSONObject bowling=place("bowling","LEISURE","서울 볼링장","서울 마포구","서울 마포구 월드컵로 20","볼링장",37.55,126.91);
        JSONObject golf=place("golf","LEISURE","서울 골프장","서울 마포구","서울 마포구 월드컵로 22","골프장",37.55,126.91);
        List<JSONObject> leisure=rows(bowling,golf);
        expect("subtype bowling excludes golf",PlaceRecommendation.parse("서울 볼링장","",leisure),leisure,"bowling");
        check(!PlaceRecommendation.parse("카페 음식점","",metro).searchQuery().isEmpty(),"multi-kind query without locality retains keywords");
        check(PlaceRecommendation.parse("부산 2박3일 여행","",around).keyword.isEmpty(),"trip duration is not a false place name");
        check(PlaceRecommendation.kindOfProvider("CE7","음식점 > 카페").equals("CAFE")&&PlaceRecommendation.kindOfProvider("FD6","음식점 > 회").equals("FOOD")&&PlaceRecommendation.kindOfProvider("","기관").isEmpty(),"provider categories conservative");
        JSONObject museum=place("museum","LEISURE","국립고궁박물관","서울 종로구 세종로","서울 종로구 효자로 12","문화,예술 > 문화시설 > 박물관",37.5768,126.9747).put("categoryCode","CT1");
        JSONObject gallery=place("gallery","LEISURE","국립현대미술관 서울","서울 종로구 소격동","서울 종로구 삼청로 30","문화,예술 > 문화시설 > 미술관",37.5788,126.9811).put("categoryCode","CT1");
        JSONObject exhibition=place("exhibit","LEISURE","전시 갤러리 공간","서울 종로구 관훈동","서울 종로구 인사동11길 8","문화,예술 > 문화시설 > 전시관",37.574,126.985).put("categoryCode","CT1");
        JSONObject theater=place("theater","LEISURE","세종문화회관","서울 종로구 세종로","서울 종로구 세종대로 175","문화,예술 > 문화시설 > 공연장,연극극장",37.5731,126.976).put("categoryCode","CT1");
        JSONObject legacyMuseum=place("legacyMuseum","LANDMARK","국립민속박물관","서울 종로구 세종로","서울 종로구 삼청로 37","예전부터 저장한 방문 장소",37.5814,126.9789);
        JSONObject legacyGallery=place("legacyGallery","LEISURE","미술관 옛 장소","서울 종로구 세종로","서울 종로구 삼청로 9","오래전에 저장한 장소",37.579,126.978);
        JSONObject park=place("park","LANDMARK","국립박물관 앞 공원","서울 종로구 세종로","서울 종로구 세종대로 10","관광명소 > 공원",37.5789,126.973).put("categoryCode","AT4");
        JSONObject wrongMuseum=place("wrongMuseum","LEISURE","서울역사박물관","서울 중구","서울 중구 세종대로 100","문화,예술 > 문화시설 > 박물관",37.574,126.973).put("categoryCode","CT1");
        JSONObject sports=place("sports","LEISURE","종로 볼링장","서울 종로구 관훈동","서울 종로구 인사동길 10","스포츠 > 볼링장",37.575,126.983);
        JSONObject cafeCulture=place("cafeCulture","CAFE","미술관 카페","서울 종로구 세종로","서울 종로구 효자로 12","음식점 > 카페",37.579,126.977);
        JSONObject savedProviderMuseum=place("savedProviderMuseum","LEISURE","대한민국역사박물관","서울 종로구 세종로","서울 종로구 세종대로 198","문화,예술 > 문화시설 > 박물관",37.574,126.978).put("source","KAKAO");
        List<JSONObject> culture=rows(museum,gallery,exhibition,theater,legacyMuseum,legacyGallery,park,wrongMuseum,sports,cafeCulture,savedProviderMuseum);
        check("CULTURE".equals(PlaceRecommendation.parse("서울 종로구 박물관","",culture).singleKind()),"museum query selects CT1 culture virtual kind");
        check("서울 종로구 박물관".equals(PlaceRecommendation.parse("서울 종로구 박물관","",culture).searchQuery("CULTURE")),"canonical museum provider query");
        expect("CT1, existing Kakao and legacy landmark museums",PlaceRecommendation.parse("서울 종로구 박물관","",culture),culture,"museum","legacyMuseum","savedProviderMuseum");
        expect("gallery excludes exhibition and cafe even when their names mention gallery",PlaceRecommendation.parse("서울 종로구 미술관","",culture),culture,"gallery","legacyGallery");
        expect("exhibition distinct from gallery",PlaceRecommendation.parse("서울 종로구 전시관","",culture),culture,"exhibit");
        expect("typed theater no false museum",PlaceRecommendation.parse("서울 종로구 공연장","",culture),culture,"theater");
        expect("culture explicit category includes verified cultural subtypes only",PlaceRecommendation.parse("서울 종로구 문화시설","",culture),culture,"museum","gallery","exhibit","theater","legacyMuseum","legacyGallery","savedProviderMuseum");
        expect("culture virtual chip generic",PlaceRecommendation.parse("서울 종로구","CULTURE",culture),culture,"museum","gallery","exhibit","theater","legacyMuseum","legacyGallery","savedProviderMuseum");
        expect("broad landmarks no culture false positives",PlaceRecommendation.parse("서울 종로구 명소","",culture),culture,"park");
        expect("broad leisure remains sports",PlaceRecommendation.parse("서울 종로구 레저","",culture),culture,"sports");
        expect("mixed culture and cafe",PlaceRecommendation.parse("서울 종로구 박물관 카페","",culture),culture,"museum","legacyMuseum","savedProviderMuseum","cafeCulture");
        expect("explicit museum distance",PlaceRecommendation.parse("서울 종로구 박물관 1km 이내","",culture).withOrigin(37.5814,126.9789,0),culture,"legacyMuseum","museum","savedProviderMuseum");
        expect("exact registered CT1 culture venue",PlaceRecommendation.parse("서울 종로구 대한민국역사박물관","",culture),culture,"savedProviderMuseum");
        check("LEISURE".equals(PlaceRecommendation.kindOfProvider("CT1","문화,예술 > 문화시설 > 박물관")),"provider persistence remains compatible LEISURE");
        JSONObject hotel=place("hotel","STAY","별무리 관광호텔","서울 중구","서울 중구 세종대로 100","숙박 > 호텔 > 관광호텔",37.55,126.97).put("categoryCode","AD5");
        JSONObject motelHotel=place("motelHotel","STAY","WO호텔","서울 중구","서울 중구 세종대로 106","숙박 > 여관,모텔",37.55,126.97).put("categoryCode","AD5");
        JSONObject guestHotel=place("guestHotel","STAY","케이팝호텔","서울 중구","서울 중구 세종대로 115","숙박 > 게스트하우스",37.55,126.97).put("categoryCode","AD5");
        JSONObject resort=place("resort","STAY","서울 리조트","서울 중구","서울 중구 세종대로 119","숙박 > 리조트",37.55,126.97).put("source","KAKAO");
        JSONObject pension=place("pension","STAY","서울 펜션","서울 중구","서울 중구 세종대로 120","숙박 > 펜션",37.55,126.97).put("categoryCode","AD5");
        JSONObject hostel=place("hostel","STAY","서울 호스텔","서울 중구","서울 중구 세종대로 121","숙박 > 호스텔",37.55,126.97).put("categoryCode","AD5");
        JSONObject minbak=place("minbak","STAY","서울 민박","서울 중구","서울 중구 세종대로 122","숙박 > 민박",37.55,126.97).put("categoryCode","AD5");
        JSONObject genericHotel=place("genericHotel","STAY","이름만 호텔","서울 중구","서울 중구 세종대로 123","숙박 > 기타숙박",37.55,126.97).put("categoryCode","AD5");
        JSONObject legacyHotel=place("legacyHotel","STAY","옛 서울호텔","서울 중구","서울 중구 세종대로 124","이전에 등록한 장소",37.55,126.97);
        List<JSONObject> lodging=rows(hotel,motelHotel,guestHotel,resort,pension,hostel,minbak,genericHotel,legacyHotel);
        expect("hotel subtype uses provider category",PlaceRecommendation.parse("서울 중구 호텔","",lodging),lodging,"hotel","legacyHotel");
        expect("motel subtype despite hotel name",PlaceRecommendation.parse("서울 중구 모텔","",lodging),lodging,"motelHotel");
        expect("guesthouse subtype despite hotel name",PlaceRecommendation.parse("서울 중구 게스트하우스","",lodging),lodging,"guestHotel");
        expect("resort subtype",PlaceRecommendation.parse("서울 중구 리조트","",lodging),lodging,"resort");
        expect("pension subtype",PlaceRecommendation.parse("서울 중구 펜션","",lodging),lodging,"pension");
        expect("hostel subtype",PlaceRecommendation.parse("서울 중구 호스텔","",lodging),lodging,"hostel");
        expect("minbak subtype",PlaceRecommendation.parse("서울 중구 민박","",lodging),lodging,"minbak");
        expect("broad lodging remains inclusive",PlaceRecommendation.parse("서울 중구 숙소","",lodging),lodging,"hotel","motelHotel","guestHotel","resort","pension","hostel","minbak","genericHotel","legacyHotel");
        JSONObject bakery=place("bakery","FOOD","파리크라상","서울 중구","서울 중구 세종대로 10","음식점 > 간식 > 제과,베이커리",37.55,126.97).put("categoryCode","FD6");
        JSONObject donut=place("donut","FOOD","던킨 서울역","서울 중구","서울 중구 세종대로 11","음식점 > 간식 > 도넛",37.55,126.97).put("source","KAKAO");
        JSONObject restaurant=place("restaurant","FOOD","서울 식사","서울 중구","서울 중구 세종대로 12","음식점 > 한식",37.55,126.97).put("categoryCode","FD6");
        List<JSONObject> meal=rows(bakery,donut,restaurant);
        expect("meal intent excludes FD6 snack and bakery",PlaceRecommendation.parse("서울 중구 맛집","",meal),meal,"restaurant");
        expect("meal intent includes only meal category",PlaceRecommendation.parse("서울 중구 식사","",meal),meal,"restaurant");
        expect("broad food category retains snacks",PlaceRecommendation.parse("서울 중구 음식점","FOOD",meal),meal,"bakery","donut","restaurant");
        System.out.println("All native recommendation regression checks passed.");
    }
}
