package kr.moimin.android;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.text.*;
import android.text.method.PasswordTransformationMethod;
import android.util.AtomicFile;
import android.view.*;
import android.view.inputmethod.*;
import android.widget.*;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.time.format.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;

public final class MainActivity extends NativeUi {
    JSONObject state;
    String uid;
    private JSONObject review;
    private Community community;
    private Planner planner;
    private final List<String> tabs=Arrays.asList("home","find","mine","chats","profile");
    private final ArrayList<String> history=new ArrayList<>();
    private String route="login", topic="", region="", district="", search="", placeSearch="", placeKind="", mineKind="";
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private volatile KoreanSearch model;
    private SharedPreferences prefs;
    private AtomicFile store;
    private static final ZoneId KST=ZoneId.of("Asia/Seoul");
    private static final String[] kinds={"LANDMARK","FOOD","CAFE","STAY","SHOP","LEISURE"};
    private static final String[] kindNames={"명소","음식점","카페","숙소","쇼핑","레저"};

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        prefs=getSharedPreferences("review",MODE_PRIVATE);
        store=new AtomicFile(new File(getFilesDir(),"review-data.json"));
        try {
            review=read("review.json");
            if(store.getBaseFile().exists()) state=new JSONObject(new String(store.readFully(),StandardCharsets.UTF_8));
            else { state=read("seed.json");shiftReviewDates();save(); }
            uid=state.getString("viewerId");
            if(!uid.equals("spotlog-local-review-member")||!review.getString("email").endsWith(".test"))
                throw new JSONException("Invalid demo");
        } catch(Exception badData) {
            new AlertDialog.Builder(this).setMessage("체험 데이터를 불러오지 못했어요. 앱을 다시 열어 주세요.")
                .setPositiveButton("닫기",(d,i)->finish()).setCancelable(false).show();
            return;
        }
        community=new Community(this);planner=new Planner(this);
        io.execute(()->{try{model=new KoreanSearch(getAssets());}catch(Exception error){android.util.Log.w("Moimin","Local model unavailable",error);}});
        region=prefs.getString("region","");district=prefs.getString("district","");
        if(prefs.getBoolean("signed",false)){
            route=saved==null?"home":saved.getString("route","home");
            if(saved!=null&&saved.getStringArrayList("history")!=null)history.addAll(saved.getStringArrayList("history"));
            if(route.equals("login"))route="home";
        }
        refresh();
    }
    private JSONObject read(String name)throws Exception{return new JSONObject(new String(KoreanSearch.read(getAssets().open(name)),StandardCharsets.UTF_8));}
    private void shiftReviewDates(){
        long delta=ChronoUnit.DAYS.between(LocalDate.parse(state.optString("today")),today());
        // Conversations use elapsed time, while appointments keep their Korean calendar day and hour.
        long elapsed=Duration.between(Instant.parse(state.optString("exportedAt")),Instant.now()).toMillis();
        for(String list:Arrays.asList("messages","posts","notices","media"))for(JSONObject row:rows(list)){
            moveTime(row,"createdAt",elapsed);
            for(JSONObject comment:rows(row.optJSONArray("comments")))moveTime(comment,"createdAt",elapsed);
        }
        JSONObject cursors=obj(state,"readCursors");
        for(Iterator<String> keys=cursors.keys();keys.hasNext();)moveTime(cursors,keys.next(),elapsed);
        if(delta==0)return;
        for(JSONObject item:rows("activities")){
            shift(item,"date",delta);shift(item,"endDate",delta);
            for(JSONObject day:rows(obj(item,"journey").optJSONArray("days")))shift(day,"date",delta);
        }
        for(JSONObject t:rows("tasks"))shift(t,"dueDate",delta);
        for(JSONObject g:rows("groups")){
            JSONObject room=g.optJSONObject("temporaryRoom");
            if(room!=null&&room.has("expiresAt"))try{put(room,"expiresAt",Instant.parse(room.getString("expiresAt")).plus(delta,ChronoUnit.DAYS).toString());}catch(Exception ignored){}
        }
        put(state,"today",today().toString());
    }
    private void moveTime(JSONObject row,String field,long elapsed){
        if(!row.has(field))return;
        try{put(row,field,Instant.parse(row.optString(field)).plusMillis(elapsed).toString());}catch(DateTimeException ignored){}
    }
    private void shift(JSONObject row,String name,long delta){
        if(!row.optString(name).isEmpty())put(row,name,LocalDate.parse(row.optString(name)).plusDays(delta).toString());
    }
    static LocalDate today(){return LocalDate.now(KST);}
    void save(){
        final byte[] bytes=state.toString().getBytes(StandardCharsets.UTF_8);
        io.execute(()->{
            FileOutputStream out=null;
            try{out=store.startWrite();out.write(bytes);store.finishWrite(out);}
            catch(IOException error){if(out!=null)store.failWrite(out);runOnUiThread(()->toast("저장 공간을 확인해 주세요. 변경 내용을 저장하지 못했어요."));}
        });
    }
    @Override protected void onDestroy(){io.shutdown();super.onDestroy();}
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
        super.onActivityResult(requestCode,resultCode,data);if(community!=null)community.result(requestCode,resultCode,data);
    }
    @Override protected void onSaveInstanceState(Bundle out){
        super.onSaveInstanceState(out);out.putString("route",route);out.putStringArrayList("history",new ArrayList<>(history));
    }
    static void put(JSONObject o,String k,Object v){try{o.put(k,v);}catch(JSONException x){throw new IllegalArgumentException(x);}}
    static JSONObject obj(JSONObject o,String key){JSONObject r=o==null?null:o.optJSONObject(key);return r==null?new JSONObject():r;}
    static List<JSONObject> rows(JSONArray data){
        List<JSONObject> result=new ArrayList<>();if(data!=null)for(int i=0;i<data.length();i++)if(data.optJSONObject(i)!=null)result.add(data.optJSONObject(i));return result;
    }
    List<JSONObject> rows(String list){return rows(state.optJSONArray(list));}
    JSONObject find(String list,String id){for(JSONObject row:rows(list))if(row.optString("id").equals(id))return row;return null;}
    static boolean has(JSONArray arr,String s){if(arr!=null)for(int i=0;i<arr.length();i++)if(s.equals(arr.optString(i)))return true;return false;}
    boolean joined(JSONObject g){return g!=null&&has(g.optJSONArray("memberIds"),uid)&&!g.optBoolean("archived")&&!has(g.optJSONArray("blockedMemberIds"),uid);}
    private static String clean(String text){return text.replace(" · 데모","").trim();}
    boolean showNav(){return tabs.contains(route);}
    String activeTab(){return route;}
    void go(String next){
        if(next.equals(route))return;
        if(!history.isEmpty()&&next.equals(history.get(history.size()-1))){back();return;}
        if(tabs.contains(next)){history.clear();}
        else{history.add(route);if(history.size()>32)history.remove(0);}
        route=next;refresh();
    }
    void finishForm(String next){
        if(history.size()>0&&history.get(history.size()-1).equals(next))history.remove(history.size()-1);
        route=next;refresh();
    }
    @Override public void onBackPressed(){back();}
    void back(){
        if(!history.isEmpty()){route=history.remove(history.size()-1);refresh();}
        else if(route.equals("home")||route.equals("login"))super.onBackPressed();
        else go("home");
    }
    void refresh(){
        String[] key=route.split(":",-1);
        String id=key.length>1?key[1]:"";
        switch(key[0]){
            case "login":login();break;
            case "home":home();break;
            case "find":browse(false);break;
            case "mine":myGroups();break;
            case "chats":community.inbox();break;
            case "profile":profile();break;
            case "chat":community.chat(id,"");break;
            case "talk":{JSONObject a=find("activities",id);if(a!=null)community.chat(a.optString("groupId"),id);else back();break;}
            case "board":case "album":community.board(id,key[0].equals("album"));break;
            case "group":group(id);break;
            case "activity":activity(id);break;
            case "calendar":calendar();break;
            case "places":browse(true);break;
            case "place":place(id);break;
            case "saved":savedPlaces();break;
            case "newgroup":planner.group();break;
            case "editgroup":planner.group(id);break;
            case "new":planner.appointment(id,"",key.length>2?key[2]:"");break;
            case "edit":{JSONObject a=find("activities",id);if(a!=null&&editable(a))planner.appointment(a.optString("groupId"),id,key.length>2?key[2]:"");else back();break;}
            case "requests":requests();break;
            case "licenses":credits();break;
            default:back();
        }
    }
    private void login(){
        LinearLayout root=screen("",false);LinearLayout page=scroll(root);page.setPadding(dp(24),dp(23),dp(24),dp(24));
        LinearLayout brand=row();
        ImageView logo=icon("launcher",34,0);logo.setBackground(bg(CORAL,10));logo.setClipToOutline(true);brand.addView(logo);gap(brand,9);brand.addView(txt("모이민",24,INK,true));page.addView(brand);
        gap(page,25);
        TextView headline=txt("같이 가고 싶은 곳,\n함께할 사람을 만나요",26,INK,true);headline.setLineSpacing(dp(5),1f);page.addView(headline);
        gap(page,20);
        LinearLayout scenes=row();
        String[] groupIds={"discovery-busan-boardgame","family-busan","discovery-busan-craft"};
        for(int i=0;i<3;i++){
            if(i!=0)gap(scenes,7);
            scenes.addView(photo(find("groups",groupIds[i]).optString("cover"),180,16),new LinearLayout.LayoutParams(0,dp(110),i==1?1.25f:1f));
        }
        page.addView(scenes,MATCH,WRAP);gap(page,27);
        LinearLayout account=row();account.addView(txt("체험 계정",17,INK,true),fill());
        EditText email=input("이메일",review.optString("email"),160);email.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        email.setContentDescription("체험 이메일");email.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        EditText pass=input("비밀번호",review.optString("password"),80);
        pass.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);pass.setContentDescription("체험 비밀번호");
        pass.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);email.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        TextView feedback=txt("",13,RED,false);feedback.setVisibility(View.GONE);
        account.addView(link("다시 채우기",RED,()->{email.setText(review.optString("email"));pass.setText(review.optString("password"));feedback.setVisibility(View.GONE);}));
        page.addView(account);gap(page,5);page.addView(email,MATCH,WRAP);gap(page,10);
        LinearLayout pw=row();pw.setBackground(bg(LIGHT,12));pw.addView(pass,fill());
        ImageView eye=action("eye","비밀번호 보기",()->{});eye.setOnClickListener(v->{
            boolean visible=pass.getTransformationMethod()==null;pass.setTransformationMethod(visible?PasswordTransformationMethod.getInstance():null);
            pass.setSelection(pass.length());eye.setImageDrawable(iconDraw(visible?"eye":"eyeoff",INK,22));eye.setContentDescription(visible?"비밀번호 보기":"비밀번호 숨기기");
        });pw.addView(eye);page.addView(pw,MATCH,WRAP);page.addView(feedback);gap(page,16);
        Runnable submit=()->{
            if(!review.optString("email").equalsIgnoreCase(email.getText().toString().trim())||!review.optString("password").equals(pass.getText().toString())){
                feedback.setText("체험 계정 전용입니다. ‘다시 채우기’를 눌러 주세요.");feedback.setVisibility(View.VISIBLE);return;
            }
            prefs.edit().putBoolean("signed",true).apply();go("home");
        };
        pass.setOnEditorActionListener((v,action,key)->{if(action==EditorInfo.IME_ACTION_DONE){submit.run();return true;}return false;});
        page.addView(btn("이메일로 로그인",true,submit),MATCH,WRAP);gap(page,13);
        TextView note=txt("체험 데이터와 새로 쓴 글은 이 기기에만 저장돼요.",13,GRAY,false);
        note.setGravity(Gravity.CENTER);page.addView(note,MATCH,WRAP);
    }
    private String family(JSONObject g){
        if(g==null)return "모임";
        if("ACTIVITY".equals(g.optString("spaceType")))return g.has("temporaryRoom")?"일회성":"개인";
        switch(g.optString("kind")){case "FAMILY":return "가족";case "FRIENDS":return "친구";case "GUIDE":return "가이드";default:return "취미";}
    }
    private String location(JSONObject g){String loc=(g.optString("region")+" "+obj(g,"discovery").optString("district")).trim();return loc.isEmpty()?"지역 미정":loc;}
    private String topicLabel(JSONObject g){
        JSONArray list=obj(g,"discovery").optJSONArray("topics");if(list==null)return family(g);
        JSONObject topic=find("topics",list.optString(0));return topic==null?family(g):topic.optString("label");
    }
    private String when(JSONObject act){
        if(act.optString("date").isEmpty())return "날짜 미정";
        try{
            String s=LocalDate.parse(act.optString("date")).format(DateTimeFormatter.ofPattern("M월 d일 (E)",Locale.KOREAN));
            String end=act.optString("endDate");
            if(!end.isEmpty()&&!end.equals(act.optString("date")))s+=" – "+LocalDate.parse(end).format(DateTimeFormatter.ofPattern("M월 d일",Locale.KOREAN));
            if(!act.optString("startTime").isEmpty())s+="  ·  "+act.optString("startTime");
            return s;
        }catch(Exception bad){return act.optString("date");}
    }
    private boolean upcoming(JSONObject item){
        String day=item.optString("endDate");if(day.isEmpty())day=item.optString("date");
        return "PLANNED".equals(item.optString("status"))&&(day.isEmpty()||day.compareTo(today().toString())>=0);
    }
    private List<JSONObject> events(String groupId,boolean future){
        List<JSONObject> items=new ArrayList<>();
        for(JSONObject item:rows("activities")){
            String gid=item.optString("groupId");
            if(groupId.isEmpty()){
                if(!joined(find("groups",gid))||"DECLINED".equals(obj(item,"participants").optString(uid)))continue;
            }else if(!groupId.equals(gid))continue;
            if(upcoming(item)==future&&!"CANCELLED".equals(item.optString("status")))items.add(item);
        }
        items.sort(Comparator.comparing(x->x.optString("date").isEmpty()?"9999":x.optString("date")+"T"+x.optString("startTime","24:00")));
        if(!future)Collections.reverse(items);
        return items;
    }
    private String topicForActivity(JSONObject x){
        JSONObject group=find("groups",x.optString("groupId"));return family(group)+(group==null?"":"  ·  "+clean(group.optString("name")));
    }
    private String thumbnail(JSONObject a){
        if("family-next".equals(a.optString("id"))&&a.optString("venuePlaceId").isEmpty()){
            for(JSONObject p:rows("places"))if("해운대해수욕장".equals(p.optString("name"))&&!p.optString("image").isEmpty())return p.optString("image");
        }
        return a.optString("cover",obj(a,"journey").optString("cover"));
    }
    private void activityRow(LinearLayout page,JSONObject item){
        LinearLayout row=row();pad(row,0,12);
        row.addView(photo(thumbnail(item),66,13));gap(row,13);
        LinearLayout info=col();info.addView(limit(txt(topicForActivity(item),12,GRAY,false),1));gap(info,4);
        info.addView(limit(txt(clean(item.optString("title")),16,INK,true),2));gap(info,4);info.addView(txt(when(item),13,GRAY,false));
        row.addView(info,fill());gap(row,8);row.addView(icon("chevronright",17,MID));
        tappable(row,()->go("activity:"+item.optString("id")));page.addView(row,MATCH,WRAP);
    }

    private void home(){
        LinearLayout page=scroll(screen("모이민",false));
        TextView pin=link(!district.isEmpty()?district:region.isEmpty()?"내 동네":region,INK,()->pickRegion(true));withIcon(pin,"mappin",INK,17);header.addView(pin);
        header.addView(action("plus","만들기",this::create));
        List<JSONObject> all=events("",true);
        section(page,"다가오는 약속","전체 "+all.size()+"  ›",()->go("calendar"));
        if(!all.isEmpty()){
            JSONObject first=all.get(0);
            for(JSONObject x:all)if("JOINED".equals(obj(x,"participants").optString(uid))&& !x.optString("date").isEmpty()){first=x;break;}
            String id=first.optString("id");
            FrameLayout hero=new FrameLayout(this);hero.setBackground(bg(INK,20));hero.setClipToOutline(true);
            hero.addView(photo(thumbnail(first),420,0),MATCH,MATCH);
            LinearLayout overlay=col();overlay.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,new int[]{0x16000000,0x38000000,0xd0000000}));
            pad(overlay,18,17);
            String countdown="미정";
            if(!first.optString("date").isEmpty()){
                long d=ChronoUnit.DAYS.between(today(),LocalDate.parse(first.optString("date")));countdown=d>0?"D-"+d:d==0?"오늘":"진행 중";
            }
            overlay.addView(badge(countdown,WHITE,CORAL),WRAP,WRAP);
            overlay.addView(new Space(this),rest());
            overlay.addView(limit(txt(when(first),13,WHITE,true),2));gap(overlay,6);
            overlay.addView(limit(txt(clean(first.optString("title")),23,WHITE,true),2));
            if(!first.optString("meetingPoint").isEmpty()){
                gap(overlay,7);TextView location=limit(txt(first.optString("meetingPoint"),13,WHITE,false),1);withIcon(location,"mappin",WHITE,15);overlay.addView(location);
            }
            hero.addView(overlay,MATCH,MATCH);tappable(hero,()->go("activity:"+id));
            page.addView(hero,MATCH,dp(201));
            for(JSONObject item:all)if(item!=first){gap(page,3);activityRow(page,item);break;}
        }else page.addView(btn("첫 약속 만들기",true,()->go("new:")));
        gap(page,6);
        LinearLayout shortcuts=row();
        String[] values={"약속 만들기","모임 만들기","AI 장소 추천"};
        String[] keys={"calendarplus","users","sparkles"};
        String[] routes={"new:","newgroup","places"};
        for(int i=0;i<values.length;i++){
            if(i!=0)gap(shortcuts,8);
            LinearLayout cell=col();cell.setBackground(bg(i==2?BLUSH:LIGHT,13));cell.setGravity(Gravity.CENTER);pad(cell,2,13);
            cell.addView(icon(keys[i],21,i==2?RED:INK));gap(cell,7);
            TextView label=txt(values[i],13,i==2?RED:INK,true);label.setGravity(Gravity.CENTER);cell.addView(label,MATCH,WRAP);final String target=routes[i];
            tappable(cell,()->go(target));shortcuts.addView(cell,fill());
        }
        page.addView(shortcuts,MATCH,WRAP);gap(page,16);
        String area=!district.isEmpty()?district:region;
        section(page,area.isEmpty()?"추천 모임":area+" 추천 모임","더 보기  ›",()->go("find"));
        int n=0;
        for(JSONObject g:ranked("",false)){
            if(joined(g)||!area.isEmpty()&&!location(g).contains(area)||paused(g))continue;
            groupRow(page,g,true);line(page);if(++n==5)break;
        }
        if(n==0)page.addView(link("다른 지역 모임도 찾아보기",RED,()->pickRegion(true)));
    }
    private void create(){
        new AlertDialog.Builder(this).setTitle("무엇을 만들까요?").setItems(new String[]{"약속 만들기","모임 만들기"},(d,i)->go(i==0?"new:":"newgroup")).show();
    }
    private void calendar(){
        LinearLayout page=scroll(screen("내 약속",true));header.addView(action("calendarplus","약속 만들기",()->go("new:")));
        boolean first=true;
        for(boolean upcoming:new boolean[]{true,false}){
            String previous="";
            for(JSONObject item:events("",upcoming)){
                String date=item.optString("date");
                String group=upcoming?(date.isEmpty()?"날짜 미정":LocalDate.parse(date).format(DateTimeFormatter.ofPattern("yyyy년 M월",Locale.KOREAN))):"지난 약속";
                if(!group.equals(previous)){if(!first)gap(page,10);section(page,group,null,null);previous=group;}
                first=false;activityRow(page,item);line(page);
            }
        }
        if(first)page.addView(txt("아직 잡힌 약속이 없어요.",15,GRAY,false));
    }
    private void pickRegion(boolean home){
        LinkedHashSet<String> areas=new LinkedHashSet<>();areas.add("전체 지역");
        for(JSONObject g:ranked("",false))if(!g.optString("region").isEmpty())areas.add(g.optString("region"));
        ArrayList<String> list=new ArrayList<>(areas);
        new AlertDialog.Builder(this).setTitle(home?"내 동네 설정":"지역 선택").setItems(list.toArray(new String[0]),(d,i)->{
            if(i==0){chooseRegion("","",home);return;}
            String selected=list.get(i);
            ArrayList<String> districts=new ArrayList<>();districts.add(selected+" 전체");
            for(JSONObject group:ranked("",false))if(group.optString("region").equals(selected)){
                String label=obj(group,"discovery").optString("district");if(!label.isEmpty()&&!districts.contains(label))districts.add(label);
            }
            new AlertDialog.Builder(this).setTitle(selected).setItems(districts.toArray(new String[0]),(sheet,index)->chooseRegion(selected,index==0?"":districts.get(index),home)).show();
        }).show();
    }
    private void chooseRegion(String reg,String dist,boolean home){
        region=reg;district=dist;
        if(home)prefs.edit().putString("region",reg).putString("district",dist).apply();
        if(!home)search="";refresh();
    }
    private String placeLabel(String k){int i=Arrays.asList(kinds).indexOf(k);return i<0?"장소":kindNames[i];}
    private String groupIndex(JSONObject g){
        StringBuilder text=new StringBuilder(g.optString("name")+" "+location(g)+" "+g.optString("introduction"));
        for(String k:new String[]{"topics","subtopics"}){
            JSONArray codes=obj(g,"discovery").optJSONArray(k);
            if(codes!=null)for(int i=0;i<codes.length();i++){
                JSONObject label=find(k,codes.optString(i));if(label!=null)text.append(" ").append(label.optString("label")).append(" ").append(label.optString("keywords"));
            }
        }
        return text.toString();
    }
    private String requestedKind(String query){
        String[] terms={"명소|관광지|랜드마크|산책|공원","음식점|식당|맛집|한식|일식|중식|양식","카페|커피|찻집|베이커리","숙소|숙박|호텔|리조트|펜션","쇼핑|백화점|아울렛","레저|액티비티"};
        String found="";
        for(int i=0;i<terms.length;i++)if(Pattern.compile(terms[i]).matcher(query).find()){
            if(!found.isEmpty())return "";
            found=kinds[i];
        }
        return found;
    }
    List<JSONObject> ranked(String query,boolean places){
        return ranked(query,places,places?requestedKind(query):"");
    }
    private List<JSONObject> ranked(String query,boolean places,String kind){
        String q=query.trim().toLowerCase(Locale.ROOT);
        List<JSONObject> out=new ArrayList<>();
        Map<JSONObject,Double> scores=new HashMap<>();
        KoreanSearch semantic=model;
        float[] request=semantic==null||q.isEmpty()?null:semantic.encode(q);
        String located="";
        for(String city:new String[]{"서울","부산","강원","인천","제주","경기","대구","대전","울산","광주","경남","전주","강릉","속초","여수"})if(q.contains(city)){located=city;break;}
        for(JSONObject item:rows(places?"places":"groups")){
            if(!places&&(!"PUBLIC".equals(item.optString("visibility"))||!item.optBoolean("promotionPublished")||item.optBoolean("archived")||has(item.optJSONArray("blockedMemberIds"),uid)))continue;
            if(places&&!kind.isEmpty()&&!kind.equals(item.optString("kind")))continue;
            if(q.isEmpty()){out.add(item);continue;}
            String name=item.optString("name");
            String candidates=places?name+" "+item.optString("area")+" "+item.optString("address")+" "+placeLabel(item.optString("kind"))+" "+item.optString("description")+" "+item.optString("tags"):groupIndex(item);
            String sample=candidates.toLowerCase(Locale.ROOT);
            if(!located.isEmpty()&&!sample.contains(located))continue;
            double score=request==null?0:KoreanSearch.dot(request,semantic.encode(candidates));
            if(!kind.isEmpty()&&q.matches("맛집|식당|커피|관광지|랜드마크|숙박|액티비티"))score+=1;
            if(sample.contains(q))score+=3;
            if(name.toLowerCase(Locale.ROOT).contains(q))score+=4;
            for(String part:q.split("[\\s,·]+")){
                String key=part.replaceFirst("(에서|으로|하고|싶은|이랑|가자|하는|이야|하고싶어|를|을|와|과|는|은|이|가)$","");
                if(key.length()<2||key.equals("모임")||key.equals("찾아줘")||key.equals("추천"))continue;
                if(sample.contains(key))score+=1.2;
                if(name.contains(key))score+=1.3;
            }
            if(score>0.23){out.add(item);scores.put(item,score);}
        }
        if(!q.isEmpty()){
            out.sort((a,b)->Double.compare(scores.get(b),scores.get(a)));
            if(!out.isEmpty()&&scores.get(out.get(0))>3.0){
                double cutoff=Math.min(2.0,scores.get(out.get(0))*.38);out.removeIf(x->scores.get(x)<cutoff);
            }
        }
        return out;
    }
    private void browse(boolean places){
        LinearLayout page=scroll(screen(places?"장소 추천":"모임 찾기",places));
        if(places)header.addView(action("bookmark","저장한 장소",()->go("saved")));
        else header.addView(action("plus","모임 만들기",()->go("newgroup")));
        gap(page,6);
        LinearLayout bar=row();bar.setBackground(bg(LIGHT,14));bar.setPadding(dp(13),0,dp(3),0);bar.addView(icon("sparkles",19,RED));
        EditText field=input(places?"부산에서 바다 보이는 카페":"서울에서 퇴근 후 산책",places?placeSearch:search,120);
        field.setImeOptions(EditorInfo.IME_ACTION_SEARCH);field.setContentDescription(places?"장소 검색어":"모임 검색어");
        field.setSelection(field.length());bar.addView(field,fill());
        Runnable run=()->{dismissKeys();if(places){placeSearch=field.getText().toString().trim();placeKind=requestedKind(placeSearch);}else search=field.getText().toString().trim();refresh();};
        bar.addView(action("search","검색",run));page.addView(bar,MATCH,WRAP);
        field.setOnEditorActionListener((v,id,key)->{if(id==EditorInfo.IME_ACTION_SEARCH||key!=null&&key.getKeyCode()==KeyEvent.KEYCODE_ENTER&&key.getAction()==KeyEvent.ACTION_DOWN){run.run();return true;}return false;});
        gap(page,8);page.addView(txt(model==null?"이름이나 지역을 입력해 보세요.":"기기 내 AI가 문장의 뜻을 비교해 가까운 결과부터 보여줘요.",12,GRAY,false));
        gap(page,12);
        if((places?placeSearch:search).isEmpty()){
            LinearLayout prompts=strip(page);
            for(String sample:(places?new String[]{"부산 바다 카페","서울숲 산책","해운대 맛집"}:new String[]{"서울 퇴근 후 산책","부산 보드게임","제주 여행"})){
                TextView prompt=link(sample,RED,()->{
                    if(places){placeSearch=sample;placeKind=requestedKind(sample);}else{search=sample;region="";district="";topic="";}
                    refresh();
                });
                prompt.setTextSize(13);prompt.setMinHeight(dp(35));prompt.setBackground(border(WHITE,11));pad(prompt,10,7);
                prompts.addView(prompt);gap(prompts,7);
            }
            gap(page,10);
        }
        LinearLayout chips=strip(page);
        if(!places){
            String label=region.isEmpty()?"전체 지역":region+(district.isEmpty()?"":" "+district);
            TextView area=chip(label+"  ▾",false,()->pickRegion(false));area.setTextColor(RED);area.setBackground(bg(BLUSH,20));chips.addView(area);gap(chips,8);
        }
        chips.addView(chip("전체",places?placeKind.isEmpty():topic.isEmpty(),()->{if(places)placeKind="";else topic="";refresh();}));
        if(places)for(int i=0;i<kinds.length;i++){
            String kind=kinds[i];gap(chips,7);chips.addView(chip(kindNames[i],kind.equals(placeKind),()->{placeKind=kind;placeSearch=field.getText().toString().trim();refresh();}));
        }
        else for(JSONObject t:rows("topics")){
            String tid=t.optString("id");if(tid.equals("ALL"))continue;gap(chips,7);chips.addView(chip(t.optString("label"),tid.equals(topic),()->{topic=tid;search=field.getText().toString().trim();refresh();}));
        }
        gap(page,11);
        List<JSONObject> list=ranked(places?placeSearch:search,places,places?placeKind:"");
        list.removeIf(x->places?!placeKind.isEmpty()&&!placeKind.equals(x.optString("kind")):
                !region.isEmpty()&&!x.optString("region").equals(region)||!district.isEmpty()&&!obj(x,"discovery").optString("district").equals(district)||!topic.isEmpty()&&!has(obj(x,"discovery").optJSONArray("topics"),topic));
        section(page,(places?"장소 ":"공개 모임 ")+list.size()+(places?"곳":"개"),"초기화",()->{
            if(places){placeSearch="";placeKind="";}else{topic="";region="";district="";search="";}refresh();
        });
        if(list.isEmpty()){gap(page,20);page.addView(txt("조건에 맞는 결과가 없어요.\n지역이나 검색어를 바꿔보세요.",15,GRAY,false));return;}
        more(page,list,0,places);
    }
    private void more(LinearLayout page,List<JSONObject> list,int offset,boolean places){
        int end=Math.min(list.size(),offset+12);
        for(int i=offset;i<end;i++){if(places)placeRow(page,list.get(i));else groupRow(page,list.get(i),true);line(page);}
        if(end<list.size()){
            TextView next=btn("더 보기  ("+end+"/"+list.size()+")",false,()->{});
            next.setOnClickListener(v->{page.removeView(next);more(page,list,end,places);});gap(page,12);page.addView(next,MATCH,WRAP);
        }
    }
    private boolean paused(JSONObject g){return "PAUSED".equals(obj(g,"discovery").optString("recruitment"));}
    private JSONObject pending(JSONObject g){
        for(JSONObject x:rows("applications"))if(uid.equals(x.optString("userId"))&&g.optString("id").equals(x.optString("groupId"))&&x.optString("status").equals("PENDING"))return x;
        return null;
    }
    private String membershipLabel(JSONObject g){
        return joined(g)?"가입 중":paused(g)?"모집 마감":pending(g)!=null?"신청 중":"APPROVAL".equals(obj(g,"discovery").optString("joinMode"))?"가입 신청":"바로 가입";
    }
    private void groupRow(LinearLayout parent,JSONObject g,boolean showJoin){
        LinearLayout base=col();pad(base,0,13);LinearLayout header=row();LinearLayout info=col();
        String id=g.optString("id");
        header.addView(photo(g.optString("cover"),80,15));gap(header,12);
        info.addView(limit(txt(clean(g.optString("name")),16,INK,true),2));gap(info,5);
        info.addView(limit(txt(g.optString("introduction"),13,GRAY,false),2));gap(info,6);
        String meta=location(g)+"  ·  "+topicLabel(g)+"  ·  "+g.optJSONArray("memberIds").length()+"명";
        info.addView(limit(txt(meta,12,GRAY,false),2));
        header.addView(info,fill());gap(header,5);
        if(showJoin&&!joined(g)&&!paused(g)&&pending(g)==null){
            TextView join=badge(membershipLabel(g),RED,BLUSH);join.setMinHeight(dp(40));tappable(join,()->join(g));header.addView(join);
        }else header.addView(icon("chevronright",16,MID));
        tappable(header,()->go("group:"+id));base.addView(header,MATCH,WRAP);
        List<JSONObject> next=events(id,true);
        if(!next.isEmpty()){
            JSONObject event=next.get(0);
            LinearLayout note=row();pad(note,11,9);note.setBackground(bg(LIGHT,11));note.addView(icon("calendardays",15,GRAY));gap(note,7);
            String d=event.optString("date");
            note.addView(limit(txt((d.length()>=10?d.substring(5).replace("-","/"):"날짜 미정")+"   "+clean(event.optString("title")),13,INK,false),1),fill());
            note.addView(icon("chevronright",15,MID));tappable(note,()->go("activity:"+event.optString("id")));gap(base,10);base.addView(note,MATCH,WRAP);
        }
        parent.addView(base,MATCH,WRAP);
    }
    private void join(JSONObject g){
        if(joined(g)||pending(g)!=null||paused(g)||!"PUBLIC".equals(g.optString("visibility")))return;
        boolean approval="APPROVAL".equals(obj(g,"discovery").optString("joinMode"));
        AlertDialog.Builder dialog=new AlertDialog.Builder(this).setTitle(g.optString("name")).setMessage(approval?"모임장 승인 후 참여할 수 있어요. 신청은 이 기기에만 남아요.":"모임에 바로 가입할까요? 정모 참석 여부는 나중에 정할 수 있어요.");
        EditText note=input("가입 인사 (선택)","",120);
        if(approval)dialog.setView(note);
        dialog.setNegativeButton("취소",null).setPositiveButton(approval?"신청하기":"가입하기",(d,w)->{
            if(approval){
                JSONObject x=new JSONObject();put(x,"groupId",g.optString("id"));put(x,"userId",uid);put(x,"status","PENDING");put(x,"note",note.getText().toString());state.optJSONArray("applications").put(x);
            }else g.optJSONArray("memberIds").put(uid);
            save();toast(approval?"가입을 신청했어요.":"내 모임에 추가했어요.");
            String target="group:"+g.optString("id");if(route.equals(target))refresh();else go(target);
        }).show();
    }
    private void myGroups(){
        LinearLayout page=scroll(screen("내 모임",false));header.addView(action("plus","모임 만들기",()->go("newgroup")));
        gap(page,6);LinearLayout filters=strip(page);
        for(String kind:new String[]{"","가족","친구","취미","가이드","일회성","개인"}){
            filters.addView(chip(kind.isEmpty()?"전체":kind,mineKind.equals(kind),()->{mineKind=kind;refresh();}));gap(filters,7);
        }
        gap(page,9);int n=0;
        for(JSONObject g:rows("groups"))if(joined(g)&&(mineKind.isEmpty()||family(g).equals(mineKind))){groupRow(page,g,false);line(page);n++;}
        if(n==0){gap(page,30);page.addView(txt("아직 가입한 모임이 없어요.",15,GRAY,false));}
        gap(page,16);page.addView(btn("새로운 모임 찾기",false,()->go("find")),MATCH,WRAP);
    }

    private void group(String id){
        JSONObject g=find("groups",id);
        if(g==null||(!joined(g)&&!"PUBLIC".equals(g.optString("visibility")))){back();return;}
        boolean member=joined(g);
        LinearLayout page=scroll(screen(member?"모임 홈":"모임 소개",true));
        if("EXAMPLE".equals(g.optString("sourceKind"))&&"PUBLIC".equals(g.optString("visibility")))
            header.addView(action("share2","모임 링크 공유",()->share(g.optString("name"),"https://giry02.github.io/moimin/#group-"+id)));
        boolean canPlan=member&&!"ACTIVITY".equals(g.optString("spaceType"));
        if(canPlan&&uid.equals(g.optString("ownerId"))&&"PRIVATE".equals(g.optString("visibility")))header.addView(link("수정",RED,()->go("editgroup:"+id)));
        if(canPlan)header.addView(action("calendarplus","약속 만들기",()->go("new:"+id)));
        gap(page,5);
        if(!g.optString("cover").isEmpty()){page.addView(photo(g.optString("cover"),430,17),MATCH,dp(170));gap(page,16);}
        TextView meta=txt(location(g)+"  ·  "+topicLabel(g)+"  ·  멤버 "+g.optJSONArray("memberIds").length()+"명",13,GRAY,false);page.addView(meta);gap(page,6);
        page.addView(txt(clean(g.optString("name")),23,INK,true));gap(page,10);
        page.addView(txt(g.optString("introduction"),15,INK,false));gap(page,14);
        if(member&&"ACTIVITY".equals(g.optString("spaceType"))){
            for(JSONObject x:rows("activities"))if(id.equals(x.optString("groupId"))){
                page.addView(btn("약속 대화방",true,()->go("talk:"+x.optString("id"))),MATCH,WRAP);
                break;
            }
        }else if(member){
            LinearLayout shortcuts=row();
            String[] words={"대화","게시판","앨범"};String[] names={"chat","board","album"};String[] icon={"messagecircle","notebookpen","image"};
            for(int i=0;i<3;i++){
                final String to=names[i]+":"+id;TextView b=btn(words[i],i==0,()->go(to));b.setTextSize(14);pad(b,4,12);
                withIcon(b,icon[i],i==0?WHITE:INK,17);if(i!=0)gap(shortcuts,7);shortcuts.addView(b,fill());
            }
            page.addView(shortcuts,MATCH,WRAP);
            for(JSONObject notice:rows("notices"))if(id.equals(notice.optString("groupId"))&&notice.optString("activityId").isEmpty()){
                gap(page,7);option(page,"bell",notice.optString("title"),null,()->info(notice.optString("title"),notice.optString("body")));break;
            }
        }else{
            String note=obj(g,"discovery").optString("welcome");if(!note.isEmpty()){page.addView(txt(note,14,GRAY,false));gap(page,16);}
            if(paused(g))page.addView(badge("지금은 새 멤버 모집을 쉬고 있어요.",GRAY,LIGHT));
            else if(pending(g)!=null){
                page.addView(btn("승인 대기 중  ·  신청 취소",false,()->withdraw(g)),MATCH,WRAP);
            }else page.addView(btn(membershipLabel(g),true,()->join(g)),MATCH,WRAP);
        }
        gap(page,13);line(page);
        List<JSONObject> planned=events(id,true);
        if(member||!planned.isEmpty()){
            section(page,"다가오는 약속",canPlan?"+ 약속 만들기":null,()->go("new:"+id));
            if(planned.isEmpty())page.addView(txt("아직 정해진 약속이 없어요.",14,GRAY,false));
            for(JSONObject a:planned)activityRow(page,a);
        }
        if(member){
            List<JSONObject> past=events(id,false);
            if(!past.isEmpty()){gap(page,6);section(page,"지난 약속",null,null);for(JSONObject a:past)activityRow(page,a);}
            line(page);option(page,"users","멤버 "+g.optJSONArray("memberIds").length()+"명",null,()->{
                StringBuilder body=new StringBuilder();JSONArray ids=g.optJSONArray("memberIds");
                for(int i=0;i<ids.length();i++){JSONObject person=find("members",ids.optString(i));if(person!=null)body.append(person.optString("name")).append(g.optString("ownerId").equals(ids.optString(i))?"  ·  모임장":"").append("\n");}
                info("멤버",body.toString().trim());
            });
            if(uid.equals(g.optString("ownerId")))option(page,"userround","가입 신청 관리",null,()->go("requests"));
        }
    }
    private void withdraw(JSONObject g){
        new AlertDialog.Builder(this).setTitle("가입 신청을 취소할까요?").setNegativeButton("닫기",null).setPositiveButton("신청 취소",(dialog,i)->{
            JSONObject x=pending(g);if(x!=null){put(x,"status","WITHDRAWN");save();refresh();}
        }).show();
    }
    private boolean editable(JSONObject a){
        JSONObject g=find("groups",a.optString("groupId"));
        return joined(g)&&(g.optString("ownerId").equals(uid)||a.optString("leadId").equals(uid)||has(a.optJSONArray("editorIds"),uid)||has(g.optJSONArray("managerIds"),uid));
    }
    private void activity(String id){
        JSONObject item=find("activities",id);JSONObject g=item==null?null:find("groups",item.optString("groupId"));
        if(g==null||!joined(g)&&!"PUBLIC".equals(g.optString("visibility"))){back();return;}
        boolean member=joined(g);
        boolean expired=!upcoming(item);
        LinearLayout page=scroll(screen("약속 상세",true));
        if(!expired&&editable(item))header.addView(link("수정",RED,()->go("edit:"+id)));
        gap(page,6);String cover=thumbnail(item);
        if(!cover.isEmpty()){page.addView(photo(cover,420,17),MATCH,dp(152));gap(page,16);}
        TextView small=txt(topicForActivity(item)+"  ›",13,RED,true);tappable(small,()->go("group:"+g.optString("id")));page.addView(small,MATCH,WRAP);gap(page,7);
        page.addView(txt(clean(item.optString("title")),23,INK,true));gap(page,9);
        if(!item.optString("description").isEmpty()){page.addView(txt(item.optString("description"),14,GRAY,false));gap(page,12);}
        TextView date=txt(when(item),15,INK,true);withIcon(date,"calendardays",GRAY,18);pad(date,0,6);page.addView(date);gap(page,6);
        boolean mapped=hasPoint(item);
        String point=item.optString("meetingPoint");
        if(mapped){
            LinearLayout card=row();card.setBackground(bg(LIGHT,15));pad(card,13,13);
            card.addView(icon("mappin",22,CORAL));gap(card,10);LinearLayout addr=col();addr.addView(txt(point,15,INK,true));
            if(!item.optString("address").isEmpty()){gap(addr,5);addr.addView(txt(item.optString("address"),12,GRAY,false));}
            card.addView(addr,fill());gap(card,8);TextView map=badge("길찾기",WHITE,INK);map.setMinHeight(dp(39));card.addView(map);
            tappable(card,()->map(item,point));page.addView(card,MATCH,WRAP);
        }else{
            TextView venue=txt(point.isEmpty()?"장소 미정":point,15,INK,true);withIcon(venue,"mappin",GRAY,18);page.addView(venue);
            if(!expired&&editable(item))page.addView(link("만날 장소 고르기  ›",RED,()->go("edit:"+id)));
        }
        gap(page,16);
        if(!member){
            page.addView(btn("모임 소개와 가입 방법 보기",true,()->go("group:"+g.optString("id"))),MATCH,WRAP);return;
        }
        JSONObject attendees=obj(item,"participants");String current=attendees.optString(uid);
        int count=0;Iterator<String> people=attendees.keys();while(people.hasNext())if("JOINED".equals(attendees.optString(people.next())))count++;
        if(!expired){
            page.addView(txt("참석 "+count+"명"+(item.optInt("capacity")>0?"  /  정원 "+item.optInt("capacity")+"명":""),14,INK,true));gap(page,9);
            LinearLayout choices=row();String[] values={"JOINED","MAYBE","DECLINED"};String[] labels={"참석","미정","불참"};
            for(int i=0;i<3;i++){
                String status=values[i];boolean full=item.optInt("capacity")>0&&count>=item.optInt("capacity")&&!current.equals("JOINED");
                TextView c=chip(labels[i],current.equals(status),()->{
                    if(full&&status.equals("JOINED")){toast("약속 정원이 찼어요.");return;}
                    put(attendees,uid,status);put(item,"participants",attendees);save();refresh();
                });
                if(i!=0)gap(choices,7);choices.addView(c,fill());
            }
            page.addView(choices,MATCH,WRAP);gap(page,14);
        }
        TextView chat=btn("약속 대화방",true,()->go("talk:"+id));withIcon(chat,"messagecircle",WHITE,18);page.addView(chat,MATCH,WRAP);
        for(JSONObject notice:rows("notices"))if(id.equals(notice.optString("activityId"))){
            gap(page,9);option(page,"bell",notice.optString("title"),notice.optString("body"),()->info(notice.optString("title"),notice.optString("body")));
        }
        JSONArray days=obj(item,"journey").optJSONArray("days");
        if(days!=null)for(JSONObject day:rows(days)){
            JSONArray stops=day.optJSONArray("places");if(stops==null||stops.length()==0)continue;
            line(page);section(page,"DAY "+day.optInt("day")+"  ·  "+day.optString("title"),null,null);
            for(JSONObject p:rows(stops)){JSONObject full=find("places",p.optString("id"));if(full!=null)placeRow(page,full);}
        }
        if(expired&&!"ACTIVITY".equals(g.optString("spaceType")))option(page,"star","모임 후기와 사진 보기",null,()->go("board:"+g.optString("id")));
        for(JSONObject task:rows("tasks"))if(id.equals(task.optString("activityId"))){
            String text=task.optString("title");CheckBox box=new CheckBox(this);box.setText(text);box.setTextColor(INK);box.setTextSize(14);box.setChecked(task.optBoolean("completed"));
            box.setOnCheckedChangeListener((button,checked)->{put(task,"completed",checked);save();});page.addView(box,MATCH,WRAP);
        }
    }
    private boolean hasPoint(JSONObject row){
        double lat=row.optDouble("lat",0),lng=row.optDouble("lng",0);return lat>0&&lat<90&&lng>0&&lng<180;
    }
    private void map(JSONObject place,String name){
        if(!hasPoint(place)){toast("지도 위치가 등록되지 않았어요.");return;}
        MeetingMap.open(this,name,place.optDouble("lat"),place.optDouble("lng"));
    }
    private JSONArray bookmarks(){
        if(!state.has("savedPlaces"))put(state,"savedPlaces",new JSONArray());return state.optJSONArray("savedPlaces");
    }
    private void togglePlace(String id){
        JSONArray saved=bookmarks();boolean exists=has(saved,id);
        if(exists){for(int i=0;i<saved.length();i++)if(id.equals(saved.optString(i))){saved.remove(i);break;}}
        else saved.put(id);
        save();toast(exists?"저장 목록에서 뺐어요.":"마이의 저장한 장소에 담았어요.");
    }
    private void placeRow(LinearLayout page,JSONObject p){
        String id=p.optString("id");LinearLayout r=row();pad(r,0,11);
        r.addView(photo(p.optString("image"),70,13));gap(r,12);
        LinearLayout text=col();text.addView(txt(placeLabel(p.optString("kind"))+"  ·  "+p.optString("area"),12,GRAY,false));gap(text,4);
        text.addView(limit(txt(p.optString("name"),16,INK,true),2));gap(text,4);
        text.addView(limit(txt(p.optString("description"),13,GRAY,false),1));
        r.addView(text,fill());gap(r,4);
        ImageView b=action(has(bookmarks(),id)?"circlecheck":"bookmark",has(bookmarks(),id)?"저장 취소":"장소 저장",()->{});
        if(has(bookmarks(),id))b.setColorFilter(RED);b.setOnClickListener(v->{
            togglePlace(id);if(route.equals("saved")){refresh();return;}
            boolean kept=has(bookmarks(),id);b.setImageDrawable(iconDraw(kept?"circlecheck":"bookmark",kept?RED:INK,22));b.setContentDescription(kept?"저장 취소":"장소 저장");
        });r.addView(b);tappable(r,()->go("place:"+id));page.addView(r,MATCH,WRAP);
    }
    private void place(String id){
        JSONObject p=find("places",id);if(p==null){back();return;}
        LinearLayout page=scroll(screen("장소 상세",true));
        header.addView(action("share2","장소 공유",()->share(p.optString("name"),p.optString("address")+"\nhttps://map.kakao.com/link/map/"+Uri.encode(p.optString("name"))+","+p.optString("lat")+","+p.optString("lng"))));
        gap(page,6);
        if(!p.optString("image").isEmpty()){page.addView(photo(p.optString("image"),430,16),MATCH,dp(211));gap(page,8);
            if(!p.optString("imageCredit").isEmpty())page.addView(txt(p.optString("imageCredit"),11,GRAY,false));gap(page,9);}
        page.addView(txt(placeLabel(p.optString("kind"))+"  ·  "+p.optString("area"),13,RED,true));gap(page,7);page.addView(txt(p.optString("name"),23,INK,true));gap(page,9);
        page.addView(txt(p.optString("address"),14,GRAY,false));gap(page,15);page.addView(txt(p.optString("description"),15,INK,false));gap(page,20);
        LinearLayout actions=row();boolean saved=has(bookmarks(),id);
        TextView b=btn(saved?"저장됨":"장소 저장",false,()->{togglePlace(id);refresh();});withIcon(b,saved?"circlecheck":"bookmark",saved?RED:INK,17);
        actions.addView(b,fill());gap(actions,9);TextView nav=btn("길찾기",true,()->map(p,p.optString("name")));withIcon(nav,"navigation",WHITE,17);actions.addView(nav,fill());page.addView(actions,MATCH,WRAP);
        gap(page,10);page.addView(btn("약속에 사용하기",false,()->chooseAppointment(p)),MATCH,WRAP);
        gap(page,12);
        for(JSONObject post:rows("posts"))for(JSONObject rating:rows(post.optJSONArray("placeRatings")))if(rating.optString("placeId").equals(id)&&joined(find("groups",post.optString("groupId")))){
            option(page,"star",rating.optInt("rating")+"점  ·  "+post.optString("title"),clean(post.optString("body").split("\n")[0]),()->go("board:"+post.optString("groupId")));
        }
    }
    private void chooseAppointment(JSONObject place){
        List<JSONObject> items=events("",true);items.removeIf(a->!editable(a));
        ArrayList<String> labels=new ArrayList<>();labels.add("+ 새 약속 만들기");
        for(JSONObject x:items)labels.add(clean(x.optString("title"))+"  ·  "+when(x));
        new AlertDialog.Builder(this).setTitle("어느 약속에 쓸까요?").setItems(labels.toArray(new String[0]),(d,i)->{
            String id=place.optString("id");go(i==0?"new::"+id:"edit:"+items.get(i-1).optString("id")+":"+id);
        }).show();
    }
    private void savedPlaces(){
        LinearLayout page=scroll(screen("저장한 장소",true));header.addView(action("search","장소 추천",()->go("places")));
        JSONArray ids=bookmarks();for(int i=ids.length()-1;i>=0;i--){
            JSONObject p=find("places",ids.optString(i));if(p!=null){placeRow(page,p);line(page);}
        }
        if(ids.length()==0){gap(page,24);page.addView(txt("마음에 드는 장소를 저장하면 약속을 만들 때 다시 쓸 수 있어요.",15,GRAY,false));gap(page,18);}
        page.addView(btn("장소 추천받기",false,()->go("places")),MATCH,WRAP);
    }

    private void profile(){
        LinearLayout page=scroll(screen("마이",false));
        gap(page,12);LinearLayout card=row();card.setBackground(bg(LIGHT,16));pad(card,17,17);
        ImageView logo=icon("launcher",48,0);logo.setBackground(bg(CORAL,16));logo.setClipToOutline(true);card.addView(logo);gap(card,14);
        LinearLayout who=col();who.addView(txt(state.optString("viewerName"),18,INK,true));gap(who,5);who.addView(txt(review.optString("email"),13,GRAY,false));card.addView(who,fill());
        card.addView(badge("체험",RED,BLUSH));page.addView(card,MATCH,WRAP);gap(page,15);
        option(page,"mappin","내 동네 설정",(prefs.getString("region","")+" "+prefs.getString("district","")).trim(),()->pickRegion(true));
        option(page,"calendarcheck","내 약속",null,()->go("calendar"));
        option(page,"sparkles","AI 장소 추천",null,()->go("places"));
        option(page,"bookmark","저장한 장소  "+bookmarks().length(),null,()->go("saved"));
        option(page,"users","가입 신청 관리",null,()->go("requests"));
        line(page);
        option(page,"clipboardlist","앱 정보 및 출처","모이민 1.0  ·  Android 체험판",()->go("licenses"));
        option(page,"logout","로그아웃","이 기기에 저장한 내용은 유지돼요.",()->{
            prefs.edit().putBoolean("signed",false).apply();history.clear();route="login";search="";placeSearch="";topic="";placeKind="";mineKind="";refresh();
        });
        gap(page,8);page.addView(txt("지금은 이 기기의 예시 계정으로 사용하고 있어요. 모임 가입, 대화, 글, 약속은 실제 회원이나 웹 계정에 전달되지 않아요.",13,GRAY,false));
    }
    private void requests(){
        LinearLayout page=scroll(screen("가입 신청 관리",true));int count=0;
        for(JSONObject x:rows("applications")){
            if(!"PENDING".equals(x.optString("status")))continue;
            JSONObject g=find("groups",x.optString("groupId"));if(g==null)continue;
            if(uid.equals(x.optString("userId"))){option(page,"clock",g.optString("name"),"승인 대기 중",()->go("group:"+g.optString("id")));count++;}
            else if(uid.equals(g.optString("ownerId"))&&joined(g)){
                String applicant=x.optString("userId");JSONObject person=find("members",applicant);if(person==null)continue;
                gap(page,14);page.addView(txt(g.optString("name"),13,GRAY,false));gap(page,6);
                page.addView(txt(person.optString("name"),17,INK,true));gap(page,10);
                LinearLayout tools=row();tools.addView(btn("거절",false,()->{put(x,"status","REJECTED");save();refresh();}),fill());gap(tools,10);
                tools.addView(btn("승인",true,()->{put(x,"status","APPROVED");if(!has(g.optJSONArray("memberIds"),applicant))g.optJSONArray("memberIds").put(applicant);save();refresh();toast("멤버로 추가했어요.");}),fill());
                page.addView(tools,MATCH,WRAP);gap(page,14);line(page);count++;
            }
        }
        if(count==0){gap(page,20);page.addView(txt("대기 중인 가입 신청이 없어요.",15,GRAY,false));}
    }
    private void credits(){
        LinearLayout page=scroll(screen("앱 정보 및 출처",true));
        section(page,"모이민 1.0",null,null);page.addView(txt("Android 체험판  ·  모임과 글은 예시 데이터입니다. 지도와 길찾기는 인터넷에 연결해야 사용할 수 있어요. 길찾기를 요청하면 현 위치와 목적지 좌표가 경로 서버와 지도 서비스로 전송됩니다.",14,GRAY,false));
        option(page,"clipboardlist","Lucide 아이콘",null,()->license("lucide-license.txt"));
        option(page,"sparkles","한국어 검색 모델","kekeappa/kor-static-embedding-64",()->license("semantic-search/NOTICE.md","semantic-search/LICENSE.txt"));
        option(page,"image","사진 출처","모임 대표 이미지는 활동을 설명하기 위한 예시입니다.",()->{
            StringBuilder text=new StringBuilder();
            for(JSONObject x:rows("photoSources"))text.append(x.optString("title")).append("\n").append(x.optString("author")).append(" · ").append(x.optString("owner")).append("\n").append(x.optString("sourceUrl")).append("\n\n");
            for(JSONObject p:rows("places"))if(!p.optString("imageCredit").isEmpty())text.append(p.optString("name")).append("\n").append(p.optString("imageCredit")).append("\n").append(p.optString("imageSourceUrl")).append("\n\n");
            info("사진 출처",text.toString());
        });
    }
    private void license(String... files){
        StringBuilder body=new StringBuilder();
        try{for(String file:files)body.append(new String(KoreanSearch.read(getAssets().open(file)),StandardCharsets.UTF_8)).append("\n");info("라이선스",body.toString());}
        catch(IOException err){toast("라이선스를 불러오지 못했어요.");}
    }
    private void info(String title,String body){new AlertDialog.Builder(this).setTitle(title).setMessage(body).setPositiveButton("확인",null).show();}
    private void share(String name,String text){
        Intent send=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,name+"\n"+text).putExtra(Intent.EXTRA_SUBJECT,name);
        try{startActivity(Intent.createChooser(send,"공유하기"));}catch(ActivityNotFoundException e){toast("공유할 앱이 없어요.");}
    }
}
