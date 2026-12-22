package kr.moimin.android;

import java.text.Normalizer;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** Interpret place search conditions before semantic scoring. Location and category never substitute for name/cuisine evidence. */
final class PlaceRecommendation {
    private static final Map<String,String> REGIONS=new LinkedHashMap<>();
    private static final Map<String,String> KIND_LABELS=new LinkedHashMap<>();
    private static final Map<String,List<String>> DISTRICTS=new LinkedHashMap<>();
    private static final Map<String,Term> TERM_LOOKUP=new HashMap<>();
    private static final Pattern NON_WORD=Pattern.compile("[^\\p{L}\\p{N}]");
    private static final Pattern WORD=Pattern.compile("[\\p{L}\\p{N}][\\p{L}\\p{N}'’.-]*");
    private static final Pattern LEGAL_PART=Pattern.compile("[가-힣0-9·.]{1,30}(?:시|군|구|읍|면|동|리|가|동\\d+가)");
    private static final Pattern LEGAL_DONG=Pattern.compile("^([가-힣]+동)\\d+가$");
    private static final Pattern RADIUS=Pattern.compile("(?:반경\\s*)?(\\d+(?:[.]\\d+)?)\\s*(km|킬로미터|킬로|m|미터)(?=$|[^a-z가-힣]|이내|이하|거리|안|반경|내|정도|미만)");
    private static final Pattern NEAR=Pattern.compile("근처|주변|인근|가까운|가까이|가장\\s*가까|현재\\s*위치|내\\s*위치|거리순|반경|도보\\s*\\d+분");
    private static final Pattern ANCHOR_SUFFIX=Pattern.compile("(?:근처|주변|인근)(?:에서|에|의|까지|로)?$");
    private static final Pattern MEAL_INTENT=Pattern.compile("맛집|식당|식사|밥집|레스토랑|회식|restaurant");
    private static final Pattern SNACK_REQUEST=Pattern.compile("디저트|베이커리|빵집|제과|간식|케이크|아이스크림|dessert|bakery");
    private static final Pattern SNACK_CATEGORY=Pattern.compile("간식|베이커리|제과|빵집|디저트|카페|커피전문점|찻집|떡,한과|아이스크림");
    private static final Pattern AMENITIES=Pattern.compile("주차|예약|단체|아이|유아|어린이|반려|애견|가족|예산|가격|가성비|저렴|조용|분위기|영업|휴무|인기|평점|후기|맛있|붐비|한적|도보\\s*\\d+분|좌석|룸|휠체어|접근성");
    private static final Set<String> ORDINARY=new HashSet<>(Arrays.asList("운동","활동","이동","공동","소통","추천","추천해","추천해줘","추천해주세요","추천받기","추천해줄","찾기","찾아","찾아줘","찾아주세요","검색","알려줘","알려주세요","골라줘","골라주세요","보여줘","보여주세요","가능","가능한","좋은","좋아","좋을","좋을까","괜찮은","갈","갈만한","갈만한곳","가볼만한","보이는","보는","바라보는","바라볼","가고","싶은","싶어","가자","하고","하고싶어","있는","가까운","가까이","근처","주변","인근","쪽","에서","으로","까지","이내","이하","이상","미만","안","내","반경","거리","거리순","현재","내위치","현재위치","위치","도보","차량","자동차","기준","뭐","곳","곳이","어디","장소","모임","약속","데이트","소개팅","나들이","회식","회식할","회식하기","친구","친구랑","가족","여행","오늘","내일","오전","오후","저녁","아침","점심","시간","인원","일","시","분","원","원대","대","명","개","곳","군데","정도","제외","말고","빼고","아닌","없이","이랑","같이","함께","가까운곳","만나는","만나서","만나기","만날","만나고","만나","모이는","모여서","모일","보내는","보낼","보내고","일정","일정짜기","테스트"));
    private static final String PARTICLES="(근처에서|주변에서|인근에서|에서만|에서부터|까지|근처|주변|인근|에서|으로|쪽|이랑|하고|에게|처럼|보다|은|는|를|을|의|와|과|랑|로|에|만|도)$";
    private static final String[] REGION_ROWS={
        "서울 서울특별시 서울시 seoul", "부산 부산광역시 부산시 busan", "대구 대구광역시 대구시 daegu", "인천 인천광역시 인천시 incheon", "광주 광주광역시 gwangju", "대전 대전광역시 대전시 daejeon", "울산 울산광역시 울산시 ulsan", "세종 세종특별자치시 세종시 sejong",
        "경기 경기도 gyeonggi", "강원 강원도 강원특별자치도 gangwon", "충북 충청북도", "충남 충청남도", "전북 전라북도 전북특별자치도", "전남 전라남도", "경북 경상북도", "경남 경상남도", "제주 제주도 제주특별자치도 jeju"
    };
    // The same city/county/ward presets as the group's region selector. Catalog data adds known towns and legacy names.
    private static final String[] DISTRICT_ROWS={
        "서울 강남구 강동구 강북구 강서구 관악구 광진구 구로구 금천구 노원구 도봉구 동대문구 동작구 마포구 서대문구 서초구 성동구 성북구 송파구 양천구 영등포구 용산구 은평구 종로구 중구 중랑구",
        "부산 강서구 금정구 기장군 남구 동구 동래구 부산진구 북구 사상구 사하구 서구 수영구 연제구 영도구 중구 해운대구",
        "대구 군위군 남구 달서구 달성군 동구 북구 서구 수성구 중구",
        "인천 강화군 검단구 계양구 남동구 미추홀구 부평구 서해구 연수구 영종구 옹진군 제물포구",
        "광주 광산구 남구 동구 북구 서구",
        "대전 대덕구 동구 서구 유성구 중구",
        "울산 남구 동구 북구 울주군 중구",
        "세종 조치원읍 연기면 금남면 고운동 다정동 새롬동 나성동 보람동 소담동",
        "경기 가평군 고양시 과천시 광명시 광주시 구리시 군포시 김포시 남양주시 동두천시 부천시 성남시 수원시 시흥시 안산시 안성시 안양시 양주시 양평군 여주시 연천군 오산시 용인시 의왕시 의정부시 이천시 파주시 평택시 포천시 하남시 화성시",
        "강원 강릉시 고성군 동해시 삼척시 속초시 양구군 양양군 영월군 원주시 인제군 정선군 철원군 춘천시 태백시 평창군 홍천군 화천군 횡성군",
        "충북 괴산군 단양군 보은군 영동군 옥천군 음성군 제천시 증평군 진천군 청주시 충주시",
        "충남 계룡시 공주시 금산군 논산시 당진시 보령시 부여군 서산시 서천군 아산시 예산군 천안시 청양군 태안군 홍성군",
        "전북 고창군 군산시 김제시 남원시 무주군 부안군 순창군 완주군 익산시 임실군 장수군 전주시 정읍시 진안군",
        "전남 강진군 고흥군 곡성군 광양시 구례군 나주시 담양군 목포시 무안군 보성군 순천시 신안군 여수시 영광군 영암군 완도군 장성군 장흥군 진도군 함평군 해남군 화순군",
        "경북 경산시 경주시 고령군 구미시 김천시 문경시 봉화군 상주시 성주군 안동시 영덕군 영양군 영주시 영천시 예천군 울릉군 울진군 의성군 청도군 청송군 칠곡군 포항시",
        "경남 거제시 거창군 고성군 김해시 남해군 밀양시 사천시 산청군 양산시 의령군 진주시 창녕군 창원시 통영시 하동군 함안군 함양군 합천군",
        "제주 제주시 서귀포시",
    };
    private static final String[][] KIND_WORDS={
        {"LANDMARK","명소","관광지","랜드마크","공원","해수욕장","전망대","산책"},
        {"CULTURE","문화시설","문화공간","문화생활","문화예술","문화","culture"},
        {"FOOD","음식점","식당","식사","맛집","밥집","레스토랑","회식","restaurant","food"},
        {"CAFE","카페","커피","카페집","찻집","커피점","cafe","coffee","베이커리","디저트"},
        {"STAY","숙소","숙박","호텔","리조트","펜션","모텔","게스트하우스","호스텔","민박","hotel","resort"},
        {"SHOP","쇼핑","마트","편의점","백화점","아울렛","시장","shop","shopping"},
        {"LEISURE","레저","액티비티","운동","볼링","스포츠","체험","놀이","leisure"}
    };
    private static final class Term {
        final String label,kind;
        final Set<String> aliases;
        final boolean brand,exactName;
        Term(String label,String kind,boolean brand,String... aliases){this(label,kind,brand,false,aliases);}
        Term(String label,String kind,boolean brand,boolean exactName,String... aliases){
            this.label=label;this.kind=kind;this.brand=brand;this.exactName=exactName;
            this.aliases=new LinkedHashSet<>();this.aliases.add(compact(label));for(String alias:aliases)this.aliases.add(compact(alias));
        }
        boolean matchesQuery(String words){return aliases.contains(compact(words));}
        boolean matches(String name,String content,String category){
            if(exactName)return aliases.contains(compact(name));
            if(brand){
                for(String segment:category.split("[>\\n]"))if(aliases.contains(compact(segment)))return true;
                for(String alias:aliases){
                    // Provider's explicit chain category is authoritative. A similarly named independent venue is not the chain.
                    if(compact(name).equals(alias))return true;
                    String n=normalized(name).replaceAll("\\s+"," ");
                    String brandPrefix=n.split(" ",2)[0];
                    if(compact(brandPrefix).equals(alias))return true;
                }
                return false;
            }
            String evidence=compact(content);
            for(String word:aliases){
                if(word.length()>1&&evidence.contains(word))return true;
                if(word.length()==1&&Pattern.compile("(?:^|[^\\p{L}\\p{N}])"+Pattern.quote(word)+"(?=$|[^\\p{L}\\p{N}])").matcher(content).find())return true;
            }
            return false;
        }
    }
    private static final Term[] TERMS={
        new Term("이디야","CAFE",true,"이디야커피","ediya","ediya coffee"),
        new Term("스타벅스","CAFE",true,"starbucks","star bucks"),
        new Term("투썸플레이스","CAFE",true,"투썸","a twosome place","twosome"),
        new Term("메가커피","CAFE",true,"메가mgc커피","mega coffee","mega mgc coffee"),
        new Term("컴포즈커피","CAFE",true,"컴포즈","compose coffee"),
        new Term("빽다방","CAFE",true,"paik's coffee","paiks coffee"),
        new Term("할리스","CAFE",true,"할리스커피","hollys"),
        new Term("블루보틀","CAFE",true,"blue bottle"), new Term("커피빈","CAFE",true,"coffee bean","the coffee bean"),
        new Term("폴바셋","CAFE",true,"paul bassett"),new Term("맥도날드","FOOD",true,"mcdonalds","mcdonald's"),
        new Term("버거킹","FOOD",true,"burger king"),new Term("롯데리아","FOOD",true,"lotteria"),
        new Term("돼지국밥","FOOD",false,"돼지국밥집"),new Term("국밥","FOOD",false,"국밥집","순댓국","순대국","해장국"),
        new Term("삼겹살","FOOD",false,"돼지고기","오겹살","돼지구이"),new Term("갈비","FOOD",false,"소갈비","돼지갈비","갈빗집","갈비집"),
        new Term("고깃집","FOOD",false,"고기","고기집","정육식당","육류","고기구이","삼겹살","한우","갈비","고기 전문"),
        new Term("횟집","FOOD",false,"회","회집","생선회","모둠회","광어회","참치회","활어회","횟집"),
        new Term("초밥","FOOD",false,"스시","sushi"),new Term("한정식","FOOD",false,"한정식집"),
        new Term("한식","FOOD",false,"한식집"),new Term("중식","FOOD",false,"중국집","중화요리","중식당"),new Term("일식","FOOD",false,"일식집","일본요리","일식당"),
        new Term("양식","FOOD",false,"양식당","서양요리","이탈리안","파스타","스테이크"),new Term("파스타","FOOD",false,"pasta"),new Term("피자","FOOD",false,"pizza"),
        new Term("치킨","FOOD",false,"닭튀김","후라이드"),new Term("햄버거","FOOD",false,"버거","hamburger"),new Term("브런치","",false,"brunch"),
        new Term("베이커리","CAFE",false,"빵집","제과점","베이커리카페","bakery"),new Term("디저트","CAFE",false,"디저트카페","케이크","dessert"),
        new Term("바다","",false,"바다뷰","바다앞","오션뷰","해변","바닷가","해안","바다가","바다전망","오션","oceanview"),
        new Term("한옥","",false,"전통가옥"),
        new Term("공원","LANDMARK",false,"수목원","정원"),new Term("산책","LANDMARK",false,"산책로","공원","수목원","둘레길","해안산책"),
        new Term("해수욕장","LANDMARK",false,"해변","모래사장","beach"),new Term("전망대","LANDMARK",false,"전망타워"),
        new Term("박물관","CULTURE",false,"museum"),new Term("미술관","CULTURE",false,"갤러리","art gallery","gallery"),
        new Term("전시관","CULTURE",false,"전시장","전시센터","전시회","exhibition"),new Term("기념관","CULTURE",false,"기념전시관","memorial"),
        new Term("공연장","CULTURE",false,"공연홀","콘서트홀","연극극장","소극장","theatre","theater"),new Term("영화관","CULTURE",false,"시네마","cinema"),
        new Term("도서관","CULTURE",false,"library"),
        new Term("호텔","STAY",false,"hotel"),new Term("리조트","STAY",false,"resort"),new Term("펜션","STAY",false,"풀빌라"),new Term("모텔","STAY",false,"여관","motel"),
        new Term("게스트하우스","STAY",false,"guesthouse","guest house"),new Term("호스텔","STAY",false,"hostel"),new Term("민박","STAY",false,"민박집"),
        new Term("볼링장","LEISURE",false,"볼링","bowling"),new Term("골프장","LEISURE",false,"골프","스크린골프","golf"),new Term("클라이밍","LEISURE",false,"암벽등반"),
        new Term("마트","SHOP",false,"대형마트"),new Term("편의점","SHOP",false,"convenience store"),new Term("백화점","SHOP",false,"department store"),new Term("아울렛","SHOP",false,"outlet")
    };
    static {
        for(String row:REGION_ROWS){String[] parts=row.split(" ");for(String value:parts)REGIONS.put(value,parts[0]);}
        for(String row:DISTRICT_ROWS){String[] parts=row.split(" ");DISTRICTS.put(parts[0],Arrays.asList(parts).subList(1,parts.length));}
        for(String[] row:KIND_WORDS)KIND_LABELS.put(row[0],row[1]);
        for(Term term:TERMS)for(String alias:term.aliases)TERM_LOOKUP.putIfAbsent(alias,term);
    }

    static final class Criteria {
        final String prompt,regionLabel,keyword,issue,originHint;
        final Set<String> kinds;
        final double radiusKm,originLat,originLng;
        private final String region;
        private final List<String> localities;
        private final List<Term> terms;
        private final Set<String> excluded;
        private final boolean distanceRequested,unverified;
        private Criteria(String prompt,String region,List<String> localities,Set<String> kinds,Set<String> excluded,List<Term> terms,double radiusKm,boolean distanceRequested,double lat,double lng,String issue,String originHint,boolean unverified){
            this.prompt=prompt;this.region=region;this.localities=Collections.unmodifiableList(new ArrayList<>(localities));this.kinds=Collections.unmodifiableSet(new LinkedHashSet<>(kinds));this.excluded=Collections.unmodifiableSet(new LinkedHashSet<>(excluded));this.terms=Collections.unmodifiableList(new ArrayList<>(terms));
            this.regionLabel=(region+" "+String.join(" ",localities)).trim();
            List<String> keys=new ArrayList<>();for(Term term:terms)keys.add(term.label);this.keyword=String.join(" ",keys);
            this.radiusKm=radiusKm;this.distanceRequested=distanceRequested;this.originLat=lat;this.originLng=lng;this.issue=issue;this.originHint=originHint;this.unverified=unverified;
        }
        Criteria withOrigin(double lat,double lng,double radiusKm){
            return new Criteria(prompt,region,localities,kinds,excluded,terms,radiusKm>0?(this.radiusKm>0?Math.min(this.radiusKm,radiusKm):radiusKm):this.radiusKm,distanceRequested,lat,lng,issue,originHint,unverified);
        }
        /** An explicit named origin is usable only when the registered match is unambiguous. */
        JSONObject resolveRegisteredOrigin(List<JSONObject> catalog){
            if(originHint.isEmpty()||!issue.isEmpty())return null;
            JSONObject match=null;
            for(JSONObject place:catalog){
                if(!compact(place.optString("name")).equals(compact(originHint)))continue;
                if(match!=null)return null;
                match=place;
            }
            if(match==null||!match.optBoolean("locationVerified",true))return null;
            if(!region.isEmpty()&&!region.equals(placeRegion(match)))return null;
            double lat=match.optDouble("lat",Double.NaN),lng=match.optDouble("lng",Double.NaN);
            return lat>=32&&lat<=40&&lng>=123&&lng<=133?match:null;
        }
        boolean canLookupNamedOrigin(List<JSONObject> catalog){
            if(originHint.isEmpty()||region.isEmpty()||!issue.isEmpty())return false;
            int matches=0;
            for(JSONObject place:catalog){
                if(compact(place.optString("name")).equals(compact(originHint))&&++matches>1)return false;
            }
            return true;
        }
        boolean hasOrigin(){return validCoordinates(originLat,originLng);}
        boolean needsOrigin(){return (distanceRequested||radiusKm>0)&&!hasOrigin();}
        String singleKind(){return kinds.size()==1?kinds.iterator().next():"";}
        String missingKindLabels(Collection<JSONObject> places){
            Set<String> missing=new LinkedHashSet<>(kinds);
            for(JSONObject place:places)missing.remove(recommendationKind(place));
            List<String> labels=new ArrayList<>();
            for(String kind:missing)labels.add(KIND_LABELS.getOrDefault(kind,kind));
            return String.join("·",labels);
        }
        String searchQuery(){
            String query=searchQuery(singleKind());
            if(query.isEmpty()&&!kinds.isEmpty()){List<String> labels=new ArrayList<>();for(String kind:kinds)labels.add(KIND_LABELS.get(kind));query=String.join(" ",labels);}
            return query;
        }
        String searchQuery(String kind){return searchQuery(kind,false);}
        String retryQuery(String kind){return searchQuery(kind,true);}
        private boolean stationContext(Term term){
            return terms.size()>1 && term.label.matches("[가-힣]{2,}역") && !term.exactName;
        }
        private String searchQuery(String kind,boolean retry){
            List<String> parts=new ArrayList<>();if(!regionLabel.isEmpty())parts.add(regionLabel);
            for(Term term:terms)if(stationContext(term)&&!retry)parts.add(term.label);
            for(Term term:terms)if(!stationContext(term)&&(kind.isEmpty()||term.kind.isEmpty()||kind.equals(term.kind)||kinds.size()<2))parts.add(term.label);
            String label=KIND_LABELS.get(kind);
            if(parts.size()==(regionLabel.isEmpty()?0:1)&&label!=null)parts.add(label);
            else if(parts.isEmpty()&&label!=null)parts.add(label);
            if(retry && "FOOD".equals(kind) && terms.size()==1 && !terms.get(0).exactName && !terms.get(0).brand && !regionLabel.isEmpty())return regionLabel+" 음식점";
            String result=String.join(" ",parts).trim();return result.length()>100?result.substring(0,100):result;
        }
        String summary(){
            List<String> labels=new ArrayList<>();if(!regionLabel.isEmpty())labels.add(regionLabel);
            if(!kinds.isEmpty()){List<String> names=new ArrayList<>();for(String kind:kinds)names.add(KIND_LABELS.get(kind));labels.add(String.join("·",names));}
            if(!keyword.isEmpty())labels.add(keyword);
            if(radiusKm>0)labels.add("직선 "+formatKm(radiusKm)+" 이내");else if(distanceRequested||hasOrigin())labels.add("가까운순");
            return labels.isEmpty()?"관련 장소":String.join(" · ",labels);
        }
        String unverifiedNote(){return unverified?"가격·시설·분위기·영업 여부와 실제 이동 시간은 업체 상세에서 확인해 주세요.":"";}
        double distanceKm(JSONObject place){
            if(!hasOrigin()||!place.optBoolean("locationVerified",true))return Double.NaN;
            double lat=place.optDouble("lat",Double.NaN),lng=place.optDouble("lng",Double.NaN);if(!validCoordinates(lat,lng))return Double.NaN;
            double dlat=Math.toRadians(lat-originLat),dlng=Math.toRadians(lng-originLng);
            double a=Math.sin(dlat/2)*Math.sin(dlat/2)+Math.cos(Math.toRadians(originLat))*Math.cos(Math.toRadians(lat))*Math.sin(dlng/2)*Math.sin(dlng/2);
            return 6371.0088*2*Math.asin(Math.min(1,Math.sqrt(a)));
        }
        String distanceLabel(JSONObject place){double distance=distanceKm(place);return Double.isFinite(distance)?"직선 "+formatKm(distance):"";}
    }

    static Criteria parse(String prompt,String selectedKind,List<JSONObject> catalog){
        String text=normalized(prompt);
        Matcher radiusMatcher=RADIUS.matcher(text);double radius=0;String issue="";int radiusCount=0;
        while(radiusMatcher.find()){
            try{double value=Double.parseDouble(radiusMatcher.group(1));if(radiusMatcher.group(2).matches("m|미터"))value/=1000;
                if(value<=0||value>1000||!Double.isFinite(value))issue="거리 조건을 다시 입력해 주세요.";else radius=value;
                radiusCount++;
            }catch(NumberFormatException ignored){issue="거리 조건을 다시 입력해 주세요.";}
        }
        if(radiusCount>1)issue="거리 조건은 한 가지로 입력해 주세요.";
        boolean near=radiusCount>0||NEAR.matcher(text).find();
        String localityText=text.replaceAll("(?:1\\s*인(?:당)?|인당|총)\\s*예산(?=\\s|$)"," ")
            .replaceAll("예산\\s*(?:은|이|을|으로)?(?=\\s*[\\d,]+(?:[.]\\d+)?\\s*(?:만|천)?\\s*원)"," ");
        String cleaned=RADIUS.matcher(localityText).replaceAll(" ").replaceAll("\\d+\\s*박\\s*\\d+\\s*일", " ").replaceAll("\\d+(?:[.]\\d+)?\\s*(?:만원|천원|원|명|인|개|곳|군데|분|시|일|차|박)(?:이서|끼리|에게|은|는|이|가|을|를|과|와)?(?=$|[\\s.,!?]|이내|이상|정도)"," ");
        // "산책 후 저녁 먹기 좋은 한식 맛집" asks for a restaurant. An explicit list such as
        // "산책과 한식 맛집" still requests both kinds of stop.
        if(MEAL_INTENT.matcher(cleaned).find())cleaned=cleaned.replaceAll("산책(?:을)?\\s*(?:한\\s*)?(후에?|뒤에?)\\s+"," ");
        List<String> raw=tokens(cleaned);List<String> words=new ArrayList<>();for(String token:raw)words.add(stripParticle(token));
        boolean[] used=new boolean[words.size()];
        LinkedHashSet<String> regions=new LinkedHashSet<>();
        for(int i=0;i<words.size();i++){
            String value=REGIONS.get(words.get(i));
            if(value==null||("광주".equals(words.get(i))&&regions.contains("경기")))continue;
            regions.add(value);used[i]=true;
        }
        if(regions.size()>1)issue="검색할 시·도를 한 곳으로 좁혀 주세요.";
        String region=regions.size()==1?regions.iterator().next():"";
        Map<String,Set<String>> owners=new LinkedHashMap<>();
        for(Map.Entry<String,List<String>> entry:DISTRICTS.entrySet())for(String district:entry.getValue())addOwner(owners,district,entry.getKey());
        for(String town:Arrays.asList("성수동","잠실동","이태원동","역삼동","삼성동","연남동","신촌동","청담동","압구정동","신사동","논현동"))addOwner(owners,town,"서울");
        for(String town:Arrays.asList("구월동","논현동","송도동","청라동","계산동","부평동","신포동","주안동"))addOwner(owners,town,"인천");
        for(JSONObject place:catalog){String placeRegion=placeRegion(place);for(String local:localityLabels(place))addOwner(owners,local,placeRegion);}
        AnchorSelection anchors=near?nearbyAnchors(raw,words,used,catalog,owners):new AnchorSelection();
        List<String> localities=new ArrayList<>();Set<String> inferredRegions=new LinkedHashSet<>(anchors.regions);
        boolean ambiguousLocality=false;String hint=anchors.hint();
        if(!region.isEmpty()&&!anchors.regions.isEmpty()&&!anchors.regions.contains(region))
            issue="지역과 기준 장소가 서로 달라요. 지역을 확인해 주세요.";
        for(int i=0;i<words.size();i++){
            if(used[i])continue;String word=words.get(i);if(word.isEmpty()||ORDINARY.contains(word))continue;
            String key=localityKey(word);Set<String> known=owners.get(key);
            if(near&&word.matches("[가-힣]{2,}역")){if(anchors.names.isEmpty())hint=word;used[i]=true;continue;}
            // Only locality tokens from the known district/address vocabulary or explicit administrative suffixes.
            if(known==null&&!(LEGAL_PART.matcher(word).matches()&&!word.matches(".*(활동|운동|이동|공동|식사|모임)")&&!isKindOrTerm(word)))continue;
            if(!region.isEmpty()&&known!=null&&!known.contains(region)){issue="지역과 동네가 서로 달라요. 지역을 확인해 주세요.";used[i]=true;continue;}
            if(known!=null&&known.size()==1)inferredRegions.addAll(known);
            else if(known!=null&&known.size()>1)ambiguousLocality=true;
            if(!localities.contains(word))localities.add(word);used[i]=true;
        }
        if(region.isEmpty()&&inferredRegions.size()==1)region=inferredRegions.iterator().next();
        if(region.isEmpty()&&(inferredRegions.size()>1||ambiguousLocality))issue="검색할 시·도를 한 곳으로 좁혀 주세요.";
        if(!region.isEmpty())for(String locality:localities){Set<String> known=owners.get(localityKey(locality));if(known!=null&&!known.contains(region))issue="지역과 동네가 서로 달라요. 지역을 확인해 주세요.";}
        Map<String,Term> exactNames=new LinkedHashMap<>();
        String searchKey=compact(String.join("",words));
        for(JSONObject place:catalog){
            String name=normalized(place.optString("name")),key=compact(name);
            if(place.optBoolean("personal")||key.length()<3||!searchKey.contains(key)||REGIONS.containsKey(name)||ORDINARY.contains(name)||isKindOrTerm(key))continue;
            String kind=recommendationKind(place);if(!KIND_LABELS.containsKey(kind))kind="";
            Term previous=exactNames.get(key);
            if(previous!=null&&!previous.kind.equals(kind))kind="";
            exactNames.put(key,new Term(name,kind,false,true));
        }
        Set<String> kinds=new LinkedHashSet<>(),excluded=new LinkedHashSet<>();List<Term> terms=new ArrayList<>();
        for(int i=0;i<words.size();i++){
            if(used[i])continue;
            String word=words.get(i);Term term=null;int consumed=1;
            for(int length=Math.min(3,words.size()-i);length>=1&&term==null;length--){
                StringBuilder phrase=new StringBuilder();boolean skip=false;
                for(int j=i;j<i+length;j++){if(used[j]){skip=true;break;}phrase.append(words.get(j));}
                if(!skip){term=exactNames.get(compact(phrase.toString()));if(term==null)term=findTerm(phrase.toString());if(term!=null)consumed=length;}
            }
            if(term!=null){
                boolean negative=negativeNext(words,i+consumed);if(!negative){terms.add(term);if(!term.kind.isEmpty())kinds.add(term.kind);}else if(!term.kind.isEmpty())excluded.add(term.kind);
                for(int j=i;j<i+consumed;j++)used[j]=true;i+=consumed-1;continue;
            }
            String kind=kindForWord(word);
            if(!kind.isEmpty()){
                if(negativeNext(words,i+1))excluded.add(kind);else kinds.add(kind);used[i]=true;
            }
        }
        kinds.removeAll(excluded);
        if(KIND_LABELS.containsKey(selectedKind)){
            if(excluded.contains(selectedKind)||!kinds.isEmpty()&&!kinds.contains(selectedKind))issue="검색 문장과 선택한 업종이 달라요. 업종을 확인해 주세요.";
            kinds.clear();kinds.add(selectedKind);
        }
        for(int i=0;i<words.size();i++)if(!used[i]){
            String word=words.get(i);
            if(word.matches("먹기|먹으러|들르기|마시기|산책한|식사하기"))continue;
            if(word.length()<2||ORDINARY.contains(word)||AMENITIES.matcher(word).find()||word.matches("[0-9.]+")||word.matches("(?:추천|찾아|알려|보여|골라|좋|갈|가고|회식|데이트|모임|약속|친구|가족|가능|원하는|먹고|마실|먹을|가볼|싶|있는|하자).*")||word.matches("가는|가서|가기|가려는|들르는|들러서|들르고|마시고|마시는|먹는|즐기는|즐기고"))continue;
            // Non-generic tokens are actual requested names/keywords, never replaced by semantic similarity alone.
            String key=compact(word);boolean branchName=false;
            for(Term known:TERMS)if(known.brand)for(String alias:known.aliases)if(key.startsWith(alias)&&!key.equals(alias))branchName=true;
            Term keyword=new Term(word,"",false,branchName);if(!terms.stream().anyMatch(term->term.aliases.contains(key)))terms.add(keyword);
        }
        return new Criteria(text,region,localities,kinds,excluded,terms,radius,near,Double.NaN,Double.NaN,issue,hint,AMENITIES.matcher(text).find());
    }

    private static final class AnchorSelection {
        final Map<String,String> names=new LinkedHashMap<>();
        final Set<String> regions=new LinkedHashSet<>();
        String hint(){return names.size()==1?names.values().iterator().next():"";}
        void add(String name){names.putIfAbsent(compact(name),name);}
        void add(JSONObject place){add(place.optString("name"));String region=placeRegion(place);if(!region.isEmpty())regions.add(region);}
    }

    /** Find an exact place just before a proximity marker. The anchor is not a target name/category. */
    private static AnchorSelection nearbyAnchors(List<String> raw,List<String> words,boolean[] used,
            List<JSONObject> catalog,Map<String,Set<String>> owners){
        AnchorSelection result=new AnchorSelection();
        Map<String,List<JSONObject>> registered=new LinkedHashMap<>();
        int longest=0;
        for(JSONObject place:catalog){
            String name=normalized(place.optString("name")),key=compact(name);
            if(key.length()<2||REGIONS.containsKey(name)||ORDINARY.contains(name)||isKindOrTerm(key))continue;
            registered.computeIfAbsent(key,x->new ArrayList<>()).add(place);
            longest=Math.max(longest,key.length());
        }
        for(int i=0;i<raw.size();i++){
            Matcher marker=ANCHOR_SUFFIX.matcher(raw.get(i));
            if(!marker.find())continue;
            String prefix=raw.get(i).substring(0,marker.start());
            String key=compact(prefix);
            List<JSONObject> matches=registered.get(key);
            int start=i;
            for(int j=i-1;j>=0&&key.length()<=longest;j--){
                key=compact(raw.get(j))+key;
                if(key.length()>longest)break;
                List<JSONObject> longer=registered.get(key);
                if(longer!=null){matches=longer;start=j;}
            }
            if(matches!=null){
                for(int j=start;j<=i;j++)used[j]=true;
                for(JSONObject place:matches)result.add(place);
                continue;
            }
            // A named but unregistered origin still needs explicit selection.
            // A city, district, or generic category remains a search condition.
            int anchorIndex=prefix.isEmpty()?i-1:i;
            if(anchorIndex<0||used[anchorIndex])continue;
            String candidate=prefix.isEmpty()?words.get(anchorIndex):stripParticle(prefix);
            if(candidate.length()<2||REGIONS.containsKey(candidate)||ORDINARY.contains(candidate)||
                    owners.containsKey(localityKey(candidate))||LEGAL_PART.matcher(candidate).matches()||isKindOrTerm(candidate))continue;
            result.add(candidate);used[anchorIndex]=true;used[i]=true;
        }
        return result;
    }

    static String kindOfProvider(String code,String category){
        switch(code){case "FD6":return "FOOD";case "CE7":return "CAFE";case "AD5":return "STAY";case "AT4":return "LANDMARK";case "CT1":return "LEISURE";case "MT1":case "CS2":case "PK6":return "SHOP";}
        if(category.matches(".*(카페|커피전문점|찻집|베이커리).*"))return "CAFE";
        if(category.matches(".*(음식점|식당|음식|한식|일식|중식).*"))return "FOOD";
        if(category.matches(".*(숙박|호텔|리조트|펜션).*"))return "STAY";
        if(category.matches(".*(관광명소|관광|공원|명소).*"))return "LANDMARK";
        if(category.matches(".*(스포츠|여가|레저|문화시설|체험|문화).*"))return "LEISURE";
        if(category.matches(".*(쇼핑|마트|편의점|백화점|아울렛).*"))return "SHOP";
        return "";
    }
    /** The same virtual classification drives search, filters and labels. Stored LEISURE/LANDMARK values remain compatible. */
    static String displayLabel(JSONObject place){
        String kind=recommendationKind(place),label=KIND_LABELS.getOrDefault(kind,"장소");
        if(!"CULTURE".equals(kind))return label;
        String subtype=cultureSubtype(place);
        return subtype.isEmpty()?label:label+" · "+subtype;
    }

    static String recommendationKind(JSONObject place){
        String kind=place.optString("kind");
        String code=place.optString("categoryCode");
        if(kind.isEmpty())kind=kindOfProvider(code,place.optString("category"));
        if("CULTURE".equals(kind))return kind;
        if(!"LEISURE".equals(kind)&&!"LANDMARK".equals(kind))return kind;
        if(!code.isEmpty())return "CT1".equals(code)?"CULTURE":kind;
        String category=typedCategory(place);
        if(hasTypedCulture(category))return "CULTURE";
        if(!category.isEmpty()&&(category.contains(">")||"KAKAO".equals(place.optString("source"))))return kind;
        String name=normalized(place.optString("name"));
        if(cultureAdjacent(name))return kind;
        if(hasCultureType(name))return "CULTURE";
        org.json.JSONArray tags=place.optJSONArray("tags");
        if(tags!=null){
            for(int i=0;i<tags.length();i++){
                String tag=normalized(tags.optString(i));
                if(hasCultureType(tag)&&!cultureAdjacent(tag))return "CULTURE";
            }
        }else{
            String tag=normalized(place.optString("tags"));
            if(hasCultureType(tag)&&!cultureAdjacent(tag))return "CULTURE";
        }
        return kind;
    }

    private static String typedCategory(JSONObject place){
        String category=normalized(place.optString("category"));
        if(!category.isEmpty())return category;
        String description=normalized(place.optString("description"));
        // Previously saved Kakao places store the provider category path in description.
        return description.contains(">")||"KAKAO".equals(place.optString("source"))?description:"";
    }

    private static boolean hasSubtype(String kind,String evidence){
        if(evidence.isEmpty())return false;
        for(Term term:TERMS)if(kind.equals(term.kind)&&term.matches("",evidence,""))return true;
        return false;
    }

    private static boolean hasCultureType(String evidence){
        return evidence.matches(".*(?:문화시설|문화공간|문화센터|문화회관|문화원|아트센터|복합문화시설|문화예술|영화의전당|극장).*")||hasSubtype("CULTURE",evidence);
    }

    private static boolean cultureAdjacent(String evidence){
        return evidence.matches(".*(?:박물관|미술관|갤러리|전시관|전시장|문화시설|문화공간|문화센터|문화회관|아트센터|공연장|극장|영화관|도서관)\\s*(?:앞|옆|인근|근처|주차장|공원|카페|식당).*");
    }

    private static String typedSubtype(String kind,String category){
        String[] parts=category.split("\\s*>\\s*");
        String rootPattern="STAY".equals(kind)?"숙박(?:시설)?":"문화\\s*시설";
        for(int i=0;i<Math.min(parts.length,2);i++)if(parts[i].matches(rootPattern))return i+1<parts.length?parts[i+1]:"";
        // Without the usual provider root, only the leading category parts can establish a subtype.
        String subtypePattern="STAY".equals(kind)?"(?:일반|관광|특급|비즈니스)?호텔|(?:여관,)?모텔|여관|펜션|리조트|게스트하우스|호스텔|민박|hotel|motel"
            :"박물관|미술관|갤러리|전시관|전시장|영화관|공연장(?:,연극극장)?|연극극장|도서관|문화센터|문화회관|아트센터|기념관|공연,행사";
        for(int i=0;i<Math.min(parts.length,2);i++)if(parts[i].matches(subtypePattern))return parts[i];
        return "";
    }

    private static boolean hasTypedCulture(String category){
        String[] parts=category.split("\\s*>\\s*");
        for(int i=0;i<Math.min(parts.length,2);i++)if(parts[i].matches("문화(?:,예술|시설|공간)"))return true;
        return !typedSubtype("CULTURE",category).isEmpty();
    }

    private static String cultureSubtype(JSONObject place){
        String category=typedCategory(place),typed=typedSubtype("CULTURE",category);
        if(!typed.isEmpty())return uniqueCultureSubtype(typed);
        if(!category.isEmpty()&&(category.contains(">")||"KAKAO".equals(place.optString("source"))))return "";
        String name=normalized(place.optString("name")),subtype=uniqueCultureSubtype(name);
        org.json.JSONArray tags=place.optJSONArray("tags");
        if(tags!=null){
            for(int i=0;i<tags.length();i++){
                String tag=normalized(tags.optString(i));
                if(cultureAdjacent(tag))continue;
                String value=uniqueCultureSubtype(tag);
                if(value.isEmpty())continue;
                if(!subtype.isEmpty()&&!subtype.equals(value))return "";
                subtype=value;
            }
        }
        return subtype;
    }

    private static String uniqueCultureSubtype(String evidence){
        String result="";
        for(Term term:TERMS)if("CULTURE".equals(term.kind)&&term.matchesQuery(evidence))return term.label;
        for(Term term:TERMS)if("CULTURE".equals(term.kind)&&term.matches("",evidence,"")){
            if(!result.isEmpty())return "";
            result=term.label;
        }
        return result;
    }

    private static boolean termMatchesPlace(Term term,JSONObject place,String name,String content,String category){
        if(term.exactName)return term.matches(name,content,category);
        String typed=typedCategory(place);
        if("CULTURE".equals(term.kind)||"STAY".equals(term.kind)){
            // Where a provider identifies a precise subtype, an unrelated name/description must not override it.
            String subtype=typedSubtype(term.kind,typed);
            if(!subtype.isEmpty())return term.matches(name,subtype,subtype);
            if(typed.contains(">")||"KAKAO".equals(place.optString("source"))||!place.optString("categoryCode").isEmpty())return false;
            String evidence=name+" "+typed+" "+normalized(place.optString("tags"));
            return term.matches(name,evidence,typed);
        }
        return term.matches(name,content,category);
    }

    static List<JSONObject> rank(Criteria criteria,List<JSONObject> candidates,KoreanSearch semantic){
        List<JSONObject> result=new ArrayList<>();
        if(!criteria.issue.isEmpty()||criteria.needsOrigin())return result;
        Map<JSONObject,Double> scores=new HashMap<>();Map<JSONObject,Double> distances=new HashMap<>();Set<String> ids=new HashSet<>();
        float[] query=semantic!=null&&!criteria.keyword.isEmpty()?semantic.encode(criteria.keyword):null;
        boolean mealOnly=MEAL_INTENT.matcher(criteria.prompt).find()&&!SNACK_REQUEST.matcher(criteria.prompt).find();
        for(JSONObject place:candidates){
            if(place.optBoolean("personal")||place.optString("name").trim().isEmpty())continue;
            String kind=recommendationKind(place);
            if(kind.isEmpty()||criteria.excluded.contains(kind)||!criteria.kinds.isEmpty()&&!criteria.kinds.contains(kind))continue;
            if(mealOnly&&"FOOD".equals(kind)&&SNACK_CATEGORY.matcher(typedCategory(place)+" "+normalized(place.optString("tags"))).find())continue;
            if(!criteria.region.isEmpty()&&!criteria.region.equals(placeRegion(place)))continue;
            Set<String> local=localityKeys(place);boolean localMatch=true;for(String requested:criteria.localities)if(!local.contains(localityKey(requested))){localMatch=false;break;}if(!localMatch)continue;
            double distance=criteria.distanceKm(place);
            if(criteria.hasOrigin()&&(!Double.isFinite(distance)||criteria.radiusKm>0&&distance>criteria.radiusKm))continue;
            String name=normalized(place.optString("name"));String description=normalized(place.optString("description"));String category=normalized(place.optString("category"))+"\n"+description;
            String content=name+" "+category+" "+normalized(place.optString("hook"))+" "+normalized(place.optString("tags"));
            double score=0;boolean match=true;
            for(Term term:criteria.terms){
                if(criteria.kinds.size()>1&&!term.kind.isEmpty()&&!term.kind.equals(kind))continue;
                if(criteria.stationContext(term)){
                    String stem=term.label.substring(0,term.label.length()-1);
                    String evidence=name+" "+place.optString("area")+" "+place.optString("address");
                    if(!Pattern.compile("(?:^|\\s)"+Pattern.quote(stem)+"(?:역|동|[0-9]+동|로|길|대로|\\s|$)").matcher(evidence).find()){match=false;break;}
                    continue;
                }
                if(!termMatchesPlace(term,place,name,content,category)){match=false;break;}
                score+=term.matches(name,name,"")?5:2;
            }
            if(!match)continue;
            if(query!=null)score+=Math.max(-1,Math.min(1,KoreanSearch.dot(query,semantic.encode(content))))*.75;
            String id=place.optString("id","");if(id.isEmpty())id=place.optString("providerId","");if(id.isEmpty())id=name+"|"+place.optString("address");
            if(!ids.add(id))continue;
            result.add(place);scores.put(place,score);distances.put(place,distance);
        }
        result.sort((a,b)->{
            int distance=criteria.hasOrigin()?Double.compare(distances.get(a),distances.get(b)):0;
            if(distance!=0)return distance;
            return Double.compare(scores.get(b),scores.get(a));
        });
        return result;
    }

    static String cityName(String word){return REGIONS.getOrDefault(normalized(word),"");}
    static Set<String> cities(){return Collections.unmodifiableSet(DISTRICTS.keySet());}
    static List<String> districts(String city){return Collections.unmodifiableList(DISTRICTS.getOrDefault(city,Collections.emptyList()));}
    private static String normalized(String text){return Normalizer.normalize(text==null?"":text,Normalizer.Form.NFKC).toLowerCase(Locale.ROOT).trim();}
    private static String compact(String text){return NON_WORD.matcher(normalized(text)).replaceAll("");}
    private static List<String> tokens(String text){List<String> result=new ArrayList<>();Matcher matcher=WORD.matcher(text);while(matcher.find())result.add(matcher.group());return result;}
    private static String stripParticle(String word){
        if(REGIONS.containsKey(word)||LEGAL_PART.matcher(word).matches()||ORDINARY.contains(word)||!kindForWord(word).isEmpty()||findTerm(word)!=null)return word;
        return word.length()>2?word.replaceFirst(PARTICLES,""):word;
    }
    private static String kindForWord(String token){for(String[] row:KIND_WORDS)for(int i=1;i<row.length;i++)if(row[i].equals(token))return row[0];return "";}
    private static Term findTerm(String word){return TERM_LOOKUP.get(compact(word));}
    private static boolean isKindOrTerm(String word){return !kindForWord(word).isEmpty()||findTerm(word)!=null;}
    private static boolean negativeNext(List<String> words,int index){return index<words.size()&&words.get(index).matches("말고|빼고|제외|제외해|제외하고|아닌|없이");}
    private static String localityKey(String token){
        token=normalized(token);if(LEGAL_DONG.matcher(token).matches())return token;
        return token.length()>=3?token.replaceFirst("[시군구읍면동리]$",""):token;
    }
    private static void addOwner(Map<String,Set<String>> owners,String label,String region){
        if(region.isEmpty()||label.length()<2)return;String key=localityKey(label);owners.computeIfAbsent(key,x->new LinkedHashSet<>()).add(region);
        Matcher parent=LEGAL_DONG.matcher(label);if(parent.matches())owners.computeIfAbsent(localityKey(parent.group(1)),x->new LinkedHashSet<>()).add(region);
    }
    private static String placeRegion(JSONObject place){
        for(String field:new String[]{"address","area"}){List<String> values=tokens(normalized(place.optString(field)));if(!values.isEmpty()&&REGIONS.containsKey(values.get(0)))return REGIONS.get(values.get(0));}
        return "";
    }
    private static List<String> localityLabels(JSONObject place){
        List<String> labels=new ArrayList<>();
        for(String field:new String[]{"area","address"}){
            List<String> values=tokens(normalized(place.optString(field)));if(values.isEmpty())continue;
            int start=REGIONS.containsKey(values.get(0))?1:0;
            for(int i=start;i<Math.min(values.size(),start+4);i++){
                String token=values.get(i);if(token.length()<2||ORDINARY.contains(token)||!token.matches("[가-힣0-9.·]+"))break;
                if("address".equals(field)&&!LEGAL_PART.matcher(token).matches())break;
                if(!labels.contains(token))labels.add(token);
            }
        }
        return labels;
    }
    private static Set<String> localityKeys(JSONObject place){
        Set<String> keys=new HashSet<>();for(String label:localityLabels(place)){
            keys.add(localityKey(label));Matcher parent=LEGAL_DONG.matcher(label);if(parent.matches())keys.add(localityKey(parent.group(1)));
        }
        return keys;
    }
    private static boolean validCoordinates(double lat,double lng){return Double.isFinite(lat)&&Double.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&(lat!=0||lng!=0);}
    private static String formatKm(double km){return km<1?Math.round(km*1000)+"m":String.format(Locale.KOREA,"%.1fkm",km);}
}
