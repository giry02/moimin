package kr.moimin.android;

import android.app.AlertDialog;
import android.content.*;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.text.*;
import android.util.LruCache;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import org.json.*;
import static kr.moimin.android.MainActivity.*;
import static kr.moimin.android.NativeUi.*;

/** Account-only UI. No server groups, feed entries or chat messages are written into the offline fixture. */
final class SharedRooms {
    private static final String RPC="/api/rpc/moimin_";
    private static final Pattern PHOTO_PATH=Pattern.compile("/api/media/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}");
    private static final Pattern ROOM_PART=Pattern.compile("[a-zA-Z0-9_-]{1,128}");
    private static final String[] REASONS={"욕설·괴롭힘","광고·도배","개인정보 노출","부적절한 사진·내용","기타"};
    private final MainActivity a;
    private final NativeAccount.Session user;
    private final Community gestures;
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final ExecutorService requests=Executors.newSingleThreadExecutor();
    private final ExecutorService events=Executors.newSingleThreadExecutor();
    private final ExecutorService images=new ThreadPoolExecutor(2,2,0,TimeUnit.MILLISECONDS,new ArrayBlockingQueue<>(24));
    private final LruCache<String,Bitmap> avatarPhotos=new LruCache<>(32);
    private volatile int streamEpoch, screen;
    private volatile HttpURLConnection stream;
    private volatile boolean visible;
    private String gid="", aid="", route="";
    private Runnable refresh;
    private boolean busy, writing;
    private int homeKind, mineKind, inboxKind;
    private boolean pastSchedule, pastCalendar, unreadAlertsOnly;
    private int oneOffView;
    private String nextAlertMessage="";
    private JSONObject nextPushNotice;
    private String discoveryRegion="", discoveryTopic="";
    private static final int PICK_ATTACHMENT=4277;
    private Consumer<Uri> picked;
    private boolean scheduled;
    private final Runnable invalidate=()->{ scheduled=false; if(visible && refresh!=null) refresh.run(); };
    private interface Work<T> { T call() throws Exception; }
    SharedRooms(MainActivity activity,NativeAccount.Session session,Community community){
        a=activity; user=session; gestures=community;
    }

    void start(){
        visible=true;
        int epoch=++streamEpoch;
        events.execute(()->listen(epoch));
        if(epoch>1)changed();
    }
    void stop(){
        visible=false;streamEpoch++;scheduled=false;ui.removeCallbacks(invalidate);
        HttpURLConnection old=stream;
        if(old!=null) old.disconnect();
    }
    void destroy(){stop();screen++;requests.shutdownNow();images.shutdownNow();events.shutdownNow();avatarPhotos.evictAll();ui.removeCallbacksAndMessages(null);}
    private boolean live(int epoch){return visible && epoch==streamEpoch && user==NativeAccount.current;}
    private void changed(){
        if(scheduled)return;scheduled=true;
        ui.postDelayed(invalidate,350);
    }
    private void expire(){
        if(NativeAccount.current!=user||a.isDestroyed())return;
        NativeAccount.invalidate(a.getApplicationContext(), user);
        a.toast("로그인이 만료됐어요. 다시 로그인해 주세요.");a.recreate();
    }
    private void listen(int epoch){
        int wait=1500;
        while(live(epoch)){
            HttpURLConnection http=null;
            try{
                http=user.get("/api/events?actorId="+user.id,"text/event-stream");stream=http;
                http.setReadTimeout(42000);
                int status=http.getResponseCode();
                if(status==401){ui.post(this::expire);return;}
                if(status!=200||!http.getContentType().startsWith("text/event-stream"))throw new IOException();
                if(!live(epoch))return;
                // Close the snapshot/subscribe race on each connection, including a reconnect.
                ui.post(()->{if(live(epoch))changed();});
                try(BufferedReader in=new BufferedReader(new InputStreamReader(http.getInputStream(),StandardCharsets.UTF_8))){
                    String line;
                    while(live(epoch) && (line=in.readLine())!=null){
                        if(!line.startsWith("data:"))continue;
                        wait=1500;
                        JSONObject event=new JSONObject(line.substring(5).trim());
                        if("signed-out".equals(event.optString("kind"))){ui.post(()->{if(live(epoch))expire();});return;}
                        ui.post(()->{
                            if(!live(epoch) || (!gid.isEmpty() && event.has("groupId") && !gid.equals(event.optString("groupId"))))return;
                            String kind=event.optString("kind");
                            if(kind.equals("alert-read")&&!route.equals("shared-alerts"))return;
                            if(route.equals("shared-chat") && (kind.equals("post")||kind.equals("comment")||kind.equals("like")))return;
                            if(route.equals("shared-board") && (kind.equals("send")||kind.equals("delete-message")||kind.equals("message-reaction")))return;
                            if(route.equals("shared-chat") && kind.equals("send") && !aid.equals(event.optString("activityId")))return;
                            changed();
                        });
                    }
                }
            }catch(Exception unavailable){ /* Reconnect an interrupted stream with backoff. */ }
            finally{if(http!=null)http.disconnect();if(stream==http)stream=null;}
            int remaining=wait;
            while(live(epoch) && remaining>0){
                try{Thread.sleep(250);}catch(InterruptedException done){return;}
                remaining-=250;
            }
            wait=Math.min(30000,wait*2);
        }
    }
    private static JSONObject object(Object... kv){
        JSONObject obj=new JSONObject();
        for(int i=0;i<kv.length;i+=2)put(obj,(String)kv[i],kv[i+1]);
        return obj;
    }
    private static String key(){return UUID.randomUUID().toString();}
    private static JSONObject person(JSONObject group,String id){
        if(group!=null) for(JSONObject row:MainActivity.rows(group.optJSONArray("members")))if(id.equals(row.optString("id")))return row;
        return null;
    }
    private static String name(JSONObject group,String id){
        JSONObject member=person(group,id);
        return member==null?("former-member".equals(id)?"탈퇴한 회원":"모임원"):member.optString("name");
    }
    private boolean joined(JSONObject group){
        return person(group,user.id)!=null;
    }
    private static String when(JSONObject item){
        String day=item.optString("date"),hour=item.optString("startTime"),where=item.optString("meetingPoint");
        return (day.isEmpty()?"날짜 미정":displayDay(day))+(hour.isEmpty()?"":" "+hour)+(where.isEmpty()?"":" · "+where);
    }
    private static boolean upcoming(JSONObject item) {
        String endDate = item.optString("endDate");
        if (endDate.isEmpty()) endDate = item.optString("date");
        return "PLANNED".equals(item.optString("status"))
            && (endDate.isEmpty() || endDate.compareTo(MainActivity.today().toString()) >= 0);
    }
    private static String stamp(JSONObject item){
        try{return Instant.parse(item.optString("createdAt")).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("M.d HH:mm"));}
        catch(Exception invalid){return "";}
    }
    private void error(Exception exception){
        int status=exception instanceof NativeAccount.Failure?((NativeAccount.Failure)exception).status:0;
        if(status==401){expire();return;}
        a.toast(status==409?"내용이 변경됐어요. 다시 확인해 주세요.":status==403?"모임 권한을 확인해 주세요."
            :status==429?"잠시 후 다시 시도해 주세요.":status==400?"입력한 내용을 확인해 주세요.":"연결 상태를 확인하고 다시 시도해 주세요.");
    }
    private <T> void run(Work<T> task,Consumer<T> success,Consumer<Exception> failure){
        int frame=screen;
        requests.execute(()->{
            try{
                T data=task.call();
                ui.post(()->{if(screen==frame && user==NativeAccount.current && !a.isDestroyed())success.accept(data);});
            }catch(Exception ex){ui.post(()->{if(screen==frame && !a.isDestroyed())failure.accept(ex);});}
        });
    }
    private void write(String path,JSONObject body,Runnable done){
        write(path,body,done,()->{});
    }
    private void write(String path,JSONObject body,Runnable done,Runnable failed){
        if(writing){failed.run();return;}
        writing=true;
        run(()->(JSONObject)user.request(path,body), result->{
            writing=false;
            if(!result.optBoolean("ok")){a.toast("저장 결과를 확인할 수 없어요.");failed.run();return;}
            done.run();
        }, e->{writing=false;failed.run();error(e);});
    }
    private void command(String group,String action,JSONObject data,Runnable done){
        write(RPC+"group_command",object("p_group_id",group,"p_action",action,"p_data",data),done);
    }
    private SharedRoomTools sharedTools(String group,String activity) {
        return new SharedRoomTools(a,user.id,group,activity,(action,data,saved,failed) ->
            write(RPC+"workspace_command",object("p_group_id",group,"p_action",action,"p_data",data),
                ()->{saved.run();changed();},failed));
    }
    private static boolean roomWritable(JSONObject group,JSONObject activity) {
        if(group.optBoolean("archived") || activity==null && "ACTIVITY".equals(group.optString("spaceType")))return false;
        JSONObject temporary=group.optJSONObject("temporaryRoom");
        if(temporary!=null){
            if(!temporary.optString("closedAt").isEmpty())return false;
            String deadline=temporary.optString("expiresAt");
            if(!deadline.isEmpty()){
                try{if(!Instant.now().isBefore(Instant.parse(deadline)))return false;}
                catch(DateTimeException invalid){return false;}
            }
        }
        return activity==null || upcoming(activity);
    }
    private void report(JSONObject item,String kind){
        String target=item.optString("id"), group=gid;
        new AlertDialog.Builder(a).setTitle("신고 사유").setItems(REASONS,(d,i)->
            write("/api/reports",object("groupId",group,"targetType",kind,"targetId",target,"reason",REASONS[i]),()->a.toast("신고를 접수했어요."))).show();
    }
    private void confirm(String title,String button,Runnable yes){
        new AlertDialog.Builder(a).setTitle(title).setNegativeButton("취소",null).setPositiveButton(button,(d,i)->yes.run()).show();
    }
    private void note(LinearLayout page,String value){
        TextView t=a.txt(value,14,GRAY,false);a.pad(t,0,12);page.addView(t,MATCH,WRAP);
    }
    private void retry(LinearLayout page,Exception e){
        error(e);page.removeAllViews();
        note(page,"화면을 불러오지 못했어요.");
        page.addView(a.btn("다시 불러오기",false,a::refresh),MATCH,WRAP);
    }
    private JSONArray groups(String id) throws Exception{
        return (JSONArray)user.read(RPC+"group_feed",id.isEmpty()?object():object("p_group_id",id));
    }
    private JSONArray groupWithTools(String id) throws Exception{
        return (JSONArray)user.read(RPC+"group_feed",object("p_group_id",id,"p_room_tools",true));
    }
    private JSONObject workspace(String group,String activity) throws Exception{
        return (JSONObject)user.read(RPC+"workspace_feed",object("p_group_id",group,"p_activity_id",activity));
    }
    boolean present(String[] parts){
        screen++;scheduled=false;ui.removeCallbacks(invalidate);refresh=null;busy=writing=false;
        route=parts[0];gid=parts.length>1?parts[1]:"";aid=parts.length>2?parts[2]:"";
        if(route.equals("shared-chat")||route.equals("shared-board")){
            new Timeline(route.equals("shared-chat")).open();return true;
        }
        if (route.equals("shared-album")) {
            openAlbum(gid,aid);
            return true;
        }
        if (route.equals("shared-activity")||route.equals("shared-itinerary")) {
            openActivity(gid, aid, route.equals("shared-itinerary"));
            return true;
        }
        if (route.equals("shared-settlement")) { openLedger(gid, aid); return true; }
        if (route.equals("shared-applications")) {
            openApplications(gid);
            return true;
        }
        if(route.equals("find")){openDiscovery();return true;}
        if(route.equals("chats")){openInbox();return true;}
        if(route.equals("shared-alerts")){openAlerts();return true;}
        if(!Arrays.asList("mine","home","shared-calendar","shared-group","shared-schedule","shared-oneoffs").contains(route))return false;
        String title=route.equals("home")?"스팟인모임":route.equals("mine")?"내 모임":route.equals("shared-calendar")?"내 약속":route.equals("shared-oneoffs")?"일회성 모임":"모임";
        boolean back = !gid.isEmpty() || Arrays.asList("shared-calendar","shared-oneoffs").contains(route);
        LinearLayout body=a.screen(title,back);
        TextView heading=(TextView)a.header.getChildAt(back ? 1 : 0);
        LinearLayout nav=a.col();body.addView(nav,MATCH,WRAP);
        LinearLayout page=a.scroll(body);
        if(gid.isEmpty()){
            if(route.equals("mine"))a.header.addView(a.action("plus","모임 만들기",this::createGroup));
            if(route.equals("home")){
                String area=a.currentRegionLabel();
                TextView location=a.link(area.isEmpty()?"내 동네":area,GRAY,a::openRegionSettings);
                location.setMaxWidth(a.dp(88));a.limit(location,1);a.withIcon(location,"mappin",GRAY,15);
                a.header.addView(location);
            }
            if(route.equals("shared-oneoffs")) a.header.addView(a.action("plus","일회성 모임 만들기",this::createOneOff));
            if(!route.equals("shared-calendar")&&!route.equals("shared-oneoffs"))a.header.addView(a.action("menu","메뉴",a::openMenu));
        }
        note(page,"불러오는 중…");
        final String group=gid, screenRoute=route;
        refresh=()->{
            if(busy){changed();return;}
            busy=true;
            run(()->{
                JSONArray list=groups(group);
                boolean needEvents=screenRoute.equals("home")||screenRoute.equals("shared-calendar")||screenRoute.equals("shared-oneoffs")||(!group.isEmpty() && joined(list.optJSONObject(0)));
                return object("groups",list,"workspace",needEvents?workspace(group,""):object());
            },data->{
                busy=false;page.removeAllViews();
                JSONObject feed=MainActivity.obj(data,"workspace");
                List<JSONObject> clubs=MainActivity.rows(data.optJSONArray("groups"));
                List<JSONObject> appointments=MainActivity.rows(feed.optJSONArray("activities"));
                if(screenRoute.equals("home")) renderHome(page,clubs,appointments);
                else if(screenRoute.equals("mine")) renderMine(page,clubs);
                else if(screenRoute.equals("shared-calendar")) renderCalendar(page,clubs,appointments);
                else if(screenRoute.equals("shared-oneoffs")) renderOneOffs(page,clubs,appointments);
                else {
                    JSONObject club=clubs.isEmpty()?null:clubs.get(0);
                    nav.removeAllViews();
                    if(club==null){note(page,"지금은 볼 수 없는 모임이에요.");return;}
                    heading.setText(club.optString("name"));
                    if(joined(club))showRoomTabs(nav,group,"",screenRoute.equals("shared-schedule")?1:0);
                    if(screenRoute.equals("shared-schedule")&&joined(club))renderSchedule(page,club,appointments);
                    else detail(page,club,appointments,feed);
                }
            },ex->{busy=false;retry(page,ex);});
        };
        refresh.run();return true;
    }
    private static int kindIndex(JSONObject group) {
        if(group==null)return 3;
        String kind=group.optString("kind");
        return kind.equals("FAMILY")?1:kind.equals("FRIENDS")?2:3;
    }
    private static final String[] KIND_FILTERS={"전체","가족","친구","취미·여행"};
    private static final String[] TIME_FILTERS={"다가오는 약속","지난 약속"};
    private TextView selection(String label, boolean active, Runnable action) {
        TextView chip=a.chip(label,false,action);
        a.pad(chip,5,7);a.limit(chip,1);
        chip.setMinHeight(a.dp(44));
        chip.setTextColor(active?RED:GRAY);
        chip.setBackground(a.bg(active?BLUSH:LIGHT,14));
        chip.setSelected(active);
        return chip;
    }
    private void filters(LinearLayout page,String[] labels,int selected,Consumer<Integer> choose) {
        LinearLayout row=a.row();
        for(int i=0;i<labels.length;i++){
            if(i>0)a.gap(row,6);
            int index=i;
            row.addView(selection(labels[i],selected==i,()->choose.accept(index)),a.fill());
        }
        page.addView(row,MATCH,WRAP);
    }
    private void showRoomTabs(LinearLayout host,String group,String activity,int selected) {
        boolean event=!activity.isEmpty();
        String[] labels=event?new String[]{"일정","동선","글·후기","앨범","대화"}:new String[]{"홈","약속","게시판","앨범","대화"};
        String[] targets=event?new String[]{"shared-activity","shared-itinerary","shared-board","shared-album","shared-chat"}
            :new String[]{"shared-group","shared-schedule","shared-board","shared-album","shared-chat"};
        String scope=":"+group+(event?":"+activity:"");
        LinearLayout row=a.row();a.pad(row,8,0);
        for(int i=0;i<labels.length;i++){
            LinearLayout cell=a.col();
            TextView label=a.txt(labels[i],14,i==selected?RED:GRAY,i==selected);
            label.setGravity(Gravity.CENTER);
            cell.addView(label,MATCH,a.dp(42));
            View indicator=new View(a);indicator.setBackgroundColor(i==selected?RED:Color.TRANSPARENT);
            cell.addView(indicator,MATCH,a.dp(2));
            cell.setSelected(i==selected);
            String destination=targets[i]+scope;
            a.tappable(cell,()->a.selectSharedTab(destination));
            row.addView(cell,a.fill());
        }
        host.removeAllViews();host.addView(row,MATCH,WRAP);a.line(host);
    }
    private static Map<String,JSONObject> byId(List<JSONObject> rows) {
        Map<String,JSONObject> result=new HashMap<>();
        for(JSONObject item:rows)result.put(item.optString("id"),item);
        return result;
    }
    private List<JSONObject> orderedAppointments(List<JSONObject> source,boolean past) {
        List<JSONObject> selected=new ArrayList<>();
        for(JSONObject item:source)if(upcoming(item)!=past)selected.add(item);
        Comparator<JSONObject> chronological=Comparator.comparing(item->item.optString("date")+"T"+item.optString("startTime"));
        selected.sort(Comparator.<JSONObject,Boolean>comparing(item->item.optString("date").isEmpty())
            .thenComparing(past?chronological.reversed():chronological));
        return selected;
    }
    private static String appointmentState(JSONObject item) {
        return item.optString("status").equals("CANCELLED")?"취소된 약속":item.optString("status").equals("COMPLETED")?"완료된 약속":"";
    }
    private static String groupCaption(JSONObject club) {
        String area=club.optString("region");
        String district=MainActivity.obj(club,"discovery").optString("district");
        if(!district.isEmpty()&&!area.contains(district))area+=" "+district;
        return area.trim()+" · "+club.optInt("memberCount")+"명";
    }
    private void appointmentRow(LinearLayout page,JSONObject item,JSONObject club) {
        String group=item.optString("groupId"),id=item.optString("id");
        String status=appointmentState(item);
        String detail=(status.isEmpty()?"":status+" · ")+when(item);
        if(club!=null)detail=KIND_FILTERS[kindIndex(club)]+" · "+club.optString("name")+"\n"+detail;
        photoOption(page,item.optString("cover"),"calendardays",item.optString("title"),detail,()->a.go("shared-activity:"+group+":"+id));
    }
    private void renderHome(LinearLayout page,List<JSONObject> clubs,List<JSONObject> appointments) {
        page.removeAllViews();
        a.section(page,"내 약속","전체 일정",()->a.go("shared-calendar"));
        filters(page,KIND_FILTERS,homeKind,index->{homeKind=index;renderHome(page,clubs,appointments);});
        Map<String,JSONObject> groups=byId(clubs);
        int visible=0;
        for(JSONObject item:orderedAppointments(appointments,false)){
            JSONObject group=groups.get(item.optString("groupId"));
            if (group == null || "TRASH".equals(MainActivity.obj(group,"temporaryRoom").optString("disposition"))) continue;
            if(homeKind!=0&&kindIndex(group)!=homeKind)continue;
            if("DECLINED".equals(MainActivity.obj(item,"participants").optString(user.id)))continue;
            if(visible++==4)break;
            appointmentRow(page,item,group);
        }
        if(visible==0)note(page,"다가오는 약속이 없어요.");
        a.line(page);a.section(page,"가입한 모임","모임 찾기",()->a.go("find"));
        int joinedCount=0;
        for(JSONObject group:clubs)if(joined(group) && !isStandalone(group)){
            if(joinedCount++==3)break;
            groupRow(page,group,KIND_FILTERS[kindIndex(group)]+" · ");
        }
        if(joinedCount==0)note(page,"가입한 모임이 없어요.");
        if(joinedCount>3)page.addView(a.link("내 모임 모두 보기",RED,()->a.go("mine")),MATCH,WRAP);
        a.gap(page,12);
        page.addView(a.btn("새 모임 만들기",false,this::createGroup),MATCH,WRAP);
        page.addView(a.btn("일회성 모임",false,()->a.go("shared-oneoffs")),MATCH,WRAP);
    }
    private void groupRow(LinearLayout page,JSONObject club,String prefix) {
        photoOption(page,club.optString("cover"),"users",club.optString("name"),prefix+groupCaption(club),
            ()->a.go("shared-group:"+club.optString("id")));
    }
    private void renderMine(LinearLayout page,List<JSONObject> clubs) {
        page.removeAllViews();
        a.section(page,"가입한 모임",null,null);
        filters(page,KIND_FILTERS,mineKind,index->{mineKind=index;renderMine(page,clubs);});
        int count=0;
        for(JSONObject club:clubs)if(joined(club)&&!isStandalone(club)&&(mineKind==0||mineKind==kindIndex(club))){
            groupRow(page,club,KIND_FILTERS[kindIndex(club)]+" · ");count++;
        }
        if(count==0)note(page,"이 분류에 가입한 모임이 없어요.");
        a.gap(page,12);page.addView(a.btn("모임 찾기",false,()->a.go("find")),MATCH,WRAP);
    }
    private void renderCalendar(LinearLayout page,List<JSONObject> clubs,List<JSONObject> appointments) {
        page.removeAllViews();a.gap(page,12);
        filters(page,TIME_FILTERS,pastCalendar?1:0,index->{pastCalendar=index==1;renderCalendar(page,clubs,appointments);});
        Map<String,JSONObject> groups=byId(clubs);
        List<JSONObject> items=orderedAppointments(appointments,pastCalendar);
        if(items.isEmpty())note(page,pastCalendar?"지난 약속이 없어요.":"다가오는 약속이 없어요.");
        for(JSONObject item:items) {
            JSONObject club=groups.get(item.optString("groupId"));
            if(club!=null && !"TRASH".equals(MainActivity.obj(club,"temporaryRoom").optString("disposition"))) appointmentRow(page,item,club);
        }
    }
    private void renderSchedule(LinearLayout page, JSONObject club,List<JSONObject> appointments) {
        page.removeAllViews();
        a.section(page,"모임 약속","약속 만들기",()->appointment(club,null));
        filters(page,TIME_FILTERS,pastSchedule?1:0,index->{pastSchedule=index==1;renderSchedule(page,club,appointments);});
        List<JSONObject> items=orderedAppointments(appointments,pastSchedule);
        if(items.isEmpty())note(page,pastSchedule?"지난 약속이 없어요.":"다가오는 약속이 없어요.");
        for(JSONObject item:items)appointmentRow(page,item,null);
    }
    private void watch(EditText input,Runnable changed) {
        input.addTextChangedListener(new TextWatcher(){
            public void beforeTextChanged(CharSequence value,int start,int count,int after){}
            public void onTextChanged(CharSequence value,int start,int before,int count){changed.run();}
            public void afterTextChanged(Editable value){}
        });
    }
    private static String singleLine(String text) { return text.replaceAll("\\s+"," ").trim(); }
    private static boolean containsWords(String source,String query) {
        if(query.trim().isEmpty())return true;
        String lower=source.toLowerCase(Locale.ROOT);
        for(String term:query.toLowerCase(Locale.ROOT).trim().split("\\s+"))if(!lower.contains(term))return false;
        return true;
    }
    private void showText(String title,String body) {
        new AlertDialog.Builder(a).setTitle(title).setMessage(body).setPositiveButton("닫기",null).show();
    }
    private String topicLabel(JSONObject club) {
        JSONArray ids=MainActivity.obj(club,"discovery").optJSONArray("topics");
        if(ids==null||ids.length()==0)return KIND_FILTERS[kindIndex(club)];
        JSONObject topic=a.find("topics",ids.optString(0));
        return topic==null?KIND_FILTERS[kindIndex(club)]:topic.optString("label");
    }
    private void openDiscovery() {
        LinearLayout body=a.screen("모임 찾기",false);
        a.header.addView(a.action("plus","모임 만들기",this::createGroup));
        a.header.addView(a.action("menu","메뉴",a::openMenu));
        LinearLayout controls=a.col();a.pad(controls,16,8);body.addView(controls,MATCH,WRAP);
        EditText query=a.input("모임이나 관심사를 검색", "", 100);controls.addView(query,MATCH,WRAP);
        a.gap(controls,8);
        LinearLayout options=a.row();controls.addView(options,MATCH,WRAP);
        final List<JSONObject> clubs=new ArrayList<>();
        LinearLayout page=a.scroll(body);
        final int[] limit={30};
        final boolean[] loaded={false};
        TextView region=a.btn("전체 지역",false,()->{}),topic=a.btn("전체 관심사",false,()->{});
        a.limit(region,1);a.limit(topic,1);
        options.addView(region,a.fill());a.gap(options,8);options.addView(topic,a.fill());
        Runnable render=new Runnable(){ public void run(){
            if(!loaded[0])return;
            page.removeAllViews();
            region.setText((discoveryRegion.isEmpty()?"전체 지역":discoveryRegion)+"  ▾");
            JSONObject selectedTopic=a.find("topics",discoveryTopic);
            topic.setText((selectedTopic==null?"전체 관심사":selectedTopic.optString("label"))+"  ▾");
            final List<JSONObject> matches=new ArrayList<>();
            for(JSONObject club:clubs){
                JSONObject discovery=MainActivity.obj(club,"discovery");
                String area=groupCaption(club)+" "+discovery.optString("neighborhood");
                if(!discoveryRegion.isEmpty()&&!area.contains(discoveryRegion))continue;
                if(!discoveryTopic.isEmpty()&&!MainActivity.has(discovery.optJSONArray("topics"),discoveryTopic))continue;
                if(!containsWords(club.optString("name")+" "+club.optString("introduction")+" "+area+" "+topicLabel(club),query.getText().toString()))continue;
                matches.add(club);
            }
            a.section(page,"공개 모임 "+matches.size()+"개",null,null);
            if(matches.isEmpty())note(page,"이 조건에 맞는 모임이 없어요.");
            for(int i=0;i<Math.min(matches.size(),limit[0]);i++){
                JSONObject club=matches.get(i),discovery=MainActivity.obj(club,"discovery");
                String recruiting=joined(club)?"가입 중":!discovery.optString("recruitment").equals("OPEN")?"모집 쉬는 중"
                    :discovery.optString("joinMode").equals("DIRECT")?"바로 가입 가능":"승인제";
                String introduction=singleLine(club.optString("introduction"));
                if(introduction.length()>58)introduction=introduction.substring(0,58)+"…";
                photoOption(page,club.optString("cover"),"users",club.optString("name"),topicLabel(club)+" · "+groupCaption(club)+"\n"+recruiting
                    +(introduction.isEmpty()?"":" · "+introduction),()->a.go("shared-group:"+club.optString("id")));
                a.line(page);
            }
            if(matches.size()>limit[0])page.addView(a.link("모임 더 보기",RED,()->{limit[0]+=30;run();}),MATCH,WRAP);
        }};
        region.setOnClickListener(v->{
            TreeSet<String> areas=new TreeSet<>();
            for(JSONObject club:clubs)if(!club.optString("region").isEmpty())areas.add(club.optString("region"));
            List<String> labels=new ArrayList<>();labels.add("전체 지역");labels.addAll(areas);
            new AlertDialog.Builder(a).setTitle("지역 선택").setItems(labels.toArray(new String[0]),(dialog,index)->{
                discoveryRegion=index==0?"":labels.get(index);limit[0]=30;render.run();
            }).setNegativeButton("닫기",null).show();
        });
        topic.setOnClickListener(v->{
            List<JSONObject> topics=a.rows("topics");List<String> labels=new ArrayList<>();labels.add("전체 관심사");
            for(JSONObject item:topics) labels.add(item.optString("label"));
            new AlertDialog.Builder(a).setTitle("관심사 선택").setItems(labels.toArray(new String[0]),(dialog,index)->{
                discoveryTopic=index==0?"":topics.get(index-1).optString("id");limit[0]=30;render.run();
            }).setNegativeButton("닫기",null).show();
        });
        watch(query,()->{limit[0]=30;render.run();});
        note(page,"불러오는 중…");
        refresh=()->{
            if(busy){changed();return;}
            busy=true;run(()->groups(""),rows->{
                busy=false;loaded[0]=true;clubs.clear();
                for(JSONObject club:MainActivity.rows(rows))if(club.optBoolean("published"))clubs.add(club);
                render.run();
            },ex->{busy=false;retry(page,ex);});
        };
        refresh.run();
    }
    private static final class Conversation {
        final JSONObject club,activity,message;
        final int unread;
        Conversation(JSONObject club,JSONObject activity,JSONObject message){
            this.club=club;this.activity=activity;this.message=message;
            unread=(activity==null?club:activity).optInt("unread");
        }
        String title(){return (activity==null?club:activity).optString(activity==null?"name":"title");}
        String updated(){return message==null?"":message.optString("createdAt");}
        String preview(){
            if(message==null)return "아직 대화가 없어요.";
            if(message.optBoolean("deleted"))return "삭제된 메시지";
            String text=singleLine(message.optString("body"));
            return text.isEmpty()&&message.has("stickerId")?"이모티콘":text;
        }
    }
    private void openInbox() {
        LinearLayout body=a.screen("대화함",false);
        a.header.addView(a.action("bell","대화 알림",()->a.go("shared-alerts")));
        a.header.addView(a.action("menu","메뉴",a::openMenu));
        LinearLayout controls=a.col();a.pad(controls,16,8);body.addView(controls,MATCH,WRAP);
        EditText query=a.input("모임·약속 이름 검색","",100);controls.addView(query,MATCH,WRAP);a.gap(controls,8);
        LinearLayout picker=a.col();controls.addView(picker,MATCH,WRAP);
        LinearLayout page=a.scroll(body);
        final List<Conversation> rooms=new ArrayList<>();
        final boolean[] loaded={false};
        Runnable render=()->{
            if(!loaded[0])return;
            page.removeAllViews();int visible=0;
            for(Conversation chat:rooms){
                boolean event=chat.activity!=null;
                if(inboxKind==1&&event||inboxKind==2&&!event||inboxKind==3&&chat.unread==0)continue;
                if(!containsWords(chat.title()+" "+chat.club.optString("name"),query.getText().toString()))continue;
                String scope=event?chat.club.optString("name")+" · 약속":"모임 전체";
                String last=chat.preview();
                if(last.length()>80)last=last.substring(0,80)+"…";
                if(chat.message!=null) scope+=" · "+stamp(chat.message);
                String unreadLabel=chat.unread==0?"":chat.unread>=100?"99+":String.valueOf(chat.unread);
                String path=event?chat.activity.optString("cover",chat.club.optString("cover")):chat.club.optString("cover");
                String target="shared-chat:"+chat.club.optString("id")+(event?":"+chat.activity.optString("id"):"");
                photoOption(page,path,"messagecircle",chat.title(),scope+"\n"+last,unreadLabel,()->a.go(target));
                a.line(page);visible++;
            }
            if(visible==0)note(page,(inboxKind==3?"안 읽은 대화가 없어요.":"이 조건에 해당하는 대화가 없어요."));
        };
        String[] choices={"전체","모임","약속·여행","안 읽음"};
        optionsForInbox(picker,choices,render);
        watch(query,render);
        note(page,"불러오는 중…");
        refresh=()->{
            if(busy){changed();return;}
            busy=true;
            run(()->object("groups",groups(""),"workspace",workspace("","")),result->{
                busy=false;loaded[0]=true;rooms.clear();
                Map<String,JSONObject> clubs=new HashMap<>();
                for(JSONObject club:MainActivity.rows(result.optJSONArray("groups")))if(joined(club)){
                    clubs.put(club.optString("id"),club);
                    List<JSONObject> preview=MainActivity.rows(club.optJSONArray("messages"));
                    rooms.add(new Conversation(club,null,preview.isEmpty()?null:preview.get(preview.size()-1)));
                }
                JSONObject feed=MainActivity.obj(result,"workspace");
                Map<String,JSONObject> messages=new HashMap<>();
                for(JSONObject item:MainActivity.rows(feed.optJSONArray("previews")))messages.put(item.optString("roomId"),item);
                for(JSONObject item:MainActivity.rows(feed.optJSONArray("activities"))){
                    JSONObject club=clubs.get(item.optString("groupId"));
                    if(club!=null)rooms.add(new Conversation(club,item,messages.get("activity:"+item.optString("id"))));
                }
                rooms.sort(Comparator.comparing(Conversation::updated).reversed().thenComparing(Conversation::title));
                render.run();
            },ex->{busy=false;retry(page,ex);});
        };
        refresh.run();
    }
    private JSONArray alertFeed() throws Exception {
        return (JSONArray)user.read(RPC+"alert_feed",object());
    }
    private void openAlerts(){
        LinearLayout body=a.screen("대화 알림",true);
        LinearLayout page=a.scroll(body);
        note(page,"불러오는 중…");
        refresh=()->{
            if(busy){changed();return;}
            busy=true;
            run(()->object("items",alertFeed(),"reads",user.read(RPC+"alert_reads",object())),result->{
                busy=false;
                renderAlerts(page,MainActivity.rows(result.optJSONArray("items")),result.optJSONArray("reads"));
            },ex->{busy=false;retry(page,ex);});
        };
        refresh.run();
    }
    void openPushDestination(JSONObject source) {
        String group=source.optString("groupId"), activity=source.optString("activityId");
        String id=source.optString("entryId");
        if (!ROOM_PART.matcher(group).matches() || !id.matches("[a-zA-Z0-9_-]{1,128}")
            || (!activity.isEmpty() && !ROOM_PART.matcher(activity).matches())) return;
        String destination="shared-chat:"+group+(activity.isEmpty()?"":":"+activity);
        if (route.equals("shared-chat") && gid.equals(group) && aid.equals(activity) && source.optBoolean("notice")) {
            showText(source.optString("title","공지"),source.optString("body"));
            return;
        }
        nextAlertMessage=source.optBoolean("notice")?"":id;
        nextPushNotice=source.optBoolean("notice")?source:null;
        if (route.equals("shared-chat") && gid.equals(group) && aid.equals(activity)) a.refresh();
        else a.go(destination);
    }
    private void renderAlerts(LinearLayout page,List<JSONObject> items,JSONArray reads){
        Set<String> marked=new HashSet<>();
        if(reads!=null)for(int i=0;i<reads.length();i++)marked.add(reads.optString(i));
        JSONArray unread=new JSONArray();
        for(JSONObject item:items)if(!marked.contains(item.optString("id")))unread.put(item.optString("id"));
        page.removeAllViews();
        a.gap(page,8);
        a.section(page,"알림",unread.length()==0?null:"모두 읽음",()->write(RPC+"alert_mark_read",object("p_alert_ids",unread),this::changed));
        if (NativePush.available(a)) {
            a.option(page,"bell","시스템 알림 설정","휴대폰에 새 대화와 공지 알림 받기",()->NativePush.showSettings(a));
        }
        filters(page,new String[]{"전체","안 읽음"},unreadAlertsOnly?1:0,index->{
            unreadAlertsOnly=index==1;
            renderAlerts(page,items,reads);
        });
        int count=0;
        for(JSONObject item:items){
            boolean seen=marked.contains(item.optString("id"));
            if(unreadAlertsOnly&&seen)continue;
            String type=item.optString("type");
            String title=item.optString("title");
            if(!type.equals("NOTICE")&&!item.optString("senderName").isEmpty())title=item.optString("senderName")+" · "+title;
            photoOption(page,"",type.equals("NOTICE")?"bell":"messagecircle",title,
                item.optString("roomTitle")+" · "+stamp(item)+(seen?"":" · 안 읽음")+"\n"+item.optString("preview"),
                ()->openAlert(item.optString("id")));
            a.line(page);
            count++;
        }
        if(count==0)note(page,unreadAlertsOnly?"읽지 않은 알림이 없어요.":"도착한 알림이 없어요.");
    }
    private void openAlert(String marker){
        if(writing)return;
        writing=true;
        run(()->{
            JSONObject item=null;
            for(JSONObject candidate:MainActivity.rows(alertFeed()))if(marker.equals(candidate.optString("id"))){item=candidate;break;}
            if(item==null)throw new NativeAccount.Failure(404);
            String group=item.optString("groupId"),activity=item.optString("activityId"),notice=item.optString("noticeId");
            if(!ROOM_PART.matcher(group).matches()||!activity.isEmpty()&&!ROOM_PART.matcher(activity).matches()
                ||!joined(groups(group).optJSONObject(0)))throw new NativeAccount.Failure(403);
            JSONObject post=null;
            if(!notice.isEmpty()){
                for(JSONObject candidate:MainActivity.rows(workspace(group,activity).optJSONArray("posts")))
                    if(notice.equals(candidate.optString("id"))&&"NOTICE".equals(candidate.optString("category"))
                        &&activity.equals(candidate.optString("activityId"))){post=candidate;break;}
            }
            JSONObject saved=(JSONObject)user.request(RPC+"alert_mark_read",object("p_alert_ids",new JSONArray().put(marker)));
            if(!saved.optBoolean("ok"))throw new IOException();
            return object("item",item,"post",post);
        },result->{
            writing=false;
            JSONObject item=result.optJSONObject("item"),post=result.optJSONObject("post");
            String activity=item.optString("activityId");
            String destination="shared-chat:"+item.optString("groupId")+(activity.isEmpty()?"":":"+activity);
            if(item.optString("type").equals("NOTICE")){
                changed();
                new AlertDialog.Builder(a).setTitle(post==null?"모임·약속 공지":post.optString("title"))
                    .setMessage(post==null?item.optString("preview"):post.optString("body"))
                    .setNegativeButton("닫기",null).setPositiveButton("대화 보기",(dialog,which)->a.go(destination)).show();
            }else{
                nextAlertMessage=item.optString("messageId");
                a.go(destination);
            }
        },ex->{
            writing=false;
            if(ex instanceof NativeAccount.Failure&&((NativeAccount.Failure)ex).status==404){
                a.toast("볼 수 있는 알림인지 다시 확인해 주세요.");
                changed();
            }else error(ex);
        });
    }
    private void optionsForInbox(LinearLayout row,String[] labels,Runnable render) {
        row.removeAllViews();
        filters(row,labels,inboxKind,index->{inboxKind=index;optionsForInbox(row,labels,render);render.run();});
    }
    private void detail(LinearLayout page,JSONObject group,List<JSONObject> appointments,JSONObject feed){
        String id=group.optString("id");boolean owner=user.id.equals(group.optString("ownerId"));
        a.gap(page,10);note(page,KIND_FILTERS[kindIndex(group)]+" · "+groupCaption(group));
        addCover(page,group.optString("cover"),"모임 대표 사진");
        page.addView(a.txt(group.optString("introduction"),15,INK,false));a.gap(page,14);
        if(!joined(group)){
            JSONObject discovery=group.optJSONObject("discovery");
            boolean pending=false;
            for(JSONObject row:MainActivity.rows(group.optJSONArray("applications")))if(user.id.equals(row.optString("userId"))&&"PENDING".equals(row.optString("status")))pending=true;
            if(pending)page.addView(a.btn("가입 신청 취소",false,()->command(id,"withdraw",object(),this::changed)),MATCH,WRAP);
            else if(discovery!=null && "OPEN".equals(discovery.optString("recruitment"))){
                String mode=discovery.optString("joinMode"),label="DIRECT".equals(mode)?"바로 가입":"가입 신청";
                page.addView(a.btn(label,true,()->confirm(group.optString("name")+" · "+label+"할까요?",label,()->command(id,"join",
                    object("revision",group.optInt("revision"),"joinMode",mode,"nickname",user.name),this::changed))),MATCH,WRAP);
            }else note(page,"지금은 새 멤버 모집을 쉬고 있어요.");
            return;
        }
        for(JSONObject post:MainActivity.rows(feed.optJSONArray("posts")))if(post.optString("category").equals("NOTICE")&&post.optString("activityId").isEmpty()){
            a.option(page,"bell",post.optString("title"),"모임 공지",()->showText(post.optString("title"),post.optString("body")));
            break;
        }
        a.gap(page,8);a.section(page,"다가오는 약속","전체 일정",()->a.selectSharedTab("shared-schedule:"+id));
        List<JSONObject> next=orderedAppointments(appointments,false);
        for(int i=0;i<Math.min(2,next.size());i++)appointmentRow(page,next.get(i),null);
        if(next.isEmpty())note(page,"다가오는 약속이 없어요.");
        page.addView(a.btn("모임 대화",false,()->a.selectSharedTab("shared-chat:"+id)),MATCH,WRAP);
        a.option(page,"wallet","모임 정산","예산·지출·예치금",()->a.go("shared-settlement:"+id));
        a.line(page);
        if (owner) {
            int pending = 0;
            for (JSONObject request : MainActivity.rows(group.optJSONArray("applications"))) {
                if ("PENDING".equals(request.optString("status"))) pending++;
            }
            a.option(page, "users", "가입 신청 관리", pending == 0 ? "승인·거절 기록 보기" : "승인 대기 " + pending + "건",
                    () -> a.go("shared-applications:" + id));
        }
        a.section(page,"멤버",null,null);
        String kind=group.optString("kind");
        boolean multiProfile=kind.equals("HOBBY")||kind.equals("GUIDE");
        for(JSONObject member:MainActivity.rows(group.optJSONArray("members")))memberRow(page,id,group.optString("ownerId"),member,multiProfile);
        if(!owner)page.addView(a.btn("모임 탈퇴",false,()->confirm("이 모임을 나갈까요?","탈퇴",()->command(id,"leave",object(),()->a.go("mine")))),MATCH,WRAP);
    }
    private void memberRow(LinearLayout page,String groupId,String ownerId,JSONObject member,boolean multiProfile) {
        String uid=member.optString("id");
        boolean mine=user.id.equals(uid);
        boolean canEdit=mine && multiProfile;
        boolean canTransfer=user.id.equals(ownerId) && !mine;
        String displayName=member.optString("name");
        String label=displayName+(uid.equals(ownerId)?" · 모임장":"");
        LinearLayout row=a.row();
        a.pad(row,0,8);
        addAvatar(row,member,36,false);
        a.gap(row,10);
        LinearLayout text=a.col();
        text.addView(a.txt(label,15,INK,true));
        if(canEdit||canTransfer) {
            a.gap(text,3);
            text.addView(a.txt(canEdit?"내 프로필 사진 변경":"모임장 넘기기",13,GRAY,false));
            Runnable open=canEdit?()->editAvatar(groupId,member.optString("avatar"))
                :()->confirm(displayName+"님에게 모임장을 넘길까요?","넘기기",()->command(groupId,"transfer",object("userId",uid),this::changed));
            a.tappable(row,open);
        }
        row.addView(text,a.fill());
        if(canEdit||canTransfer)row.addView(a.icon("chevronright",17,MID));
        page.addView(row,MATCH,WRAP);
    }
    private void editAvatar(String groupId,String currentPhoto) {
        String[] actions=currentPhoto.isEmpty()?new String[]{"사진 고르기"}:new String[]{"다른 사진 고르기","기본 프로필로 바꾸기"};
        new AlertDialog.Builder(a).setTitle("이 모임의 내 프로필 사진").setItems(actions,(dialog,index)->{
            if(index==1) {
                command(groupId,"avatar",object("url",""),this::changed);
                return;
            }
            chooseImage(uri->run(()->encodePhoto(uri),url->command(groupId,"avatar",object("url",url),this::changed),
                ex->a.toast("5MB 이하의 JPG·PNG·WebP 사진을 선택해 주세요.")));
        }).setNegativeButton("닫기",null).show();
    }
    private void openAlbum(String groupId,String activityId) {
        LinearLayout body=a.screen("앨범",true);
        TextView heading=(TextView)a.header.getChildAt(1);
        LinearLayout nav=a.col();body.addView(nav,MATCH,WRAP);
        LinearLayout page = a.scroll(body);
        note(page, "불러오는 중…");
        refresh = () -> {
            if (busy) { changed(); return; }
            busy = true;
            run(() -> {
                JSONObject club = groups(groupId).optJSONObject(0);
                if (club == null || !joined(club)) throw new NativeAccount.Failure(403);
                JSONObject feed=workspace(groupId,activityId);
                JSONObject event=activityId.isEmpty()?null:feed.getJSONArray("activities").optJSONObject(0);
                if(!activityId.isEmpty()&&event==null)throw new NativeAccount.Failure(403);
                return object("club", club, "event",event,"media",feed.getJSONArray("media"));
            }, data -> {
                busy = false;
                page.removeAllViews();
                JSONObject club = data.optJSONObject("club");
                JSONObject event=data.optJSONObject("event");
                heading.setText(event==null?club.optString("name"):event.optString("title"));
                showRoomTabs(nav,groupId,activityId,3);
                boolean writable=event==null||!event.optString("status").equals("CANCELLED");
                a.section(page,"공유 사진",writable?"사진 올리기":null,()->addAlbumPhoto(groupId,activityId));
                List<JSONObject> photos = MainActivity.rows(data.optJSONArray("media"));
                Collections.reverse(photos);
                int width=a.getResources().getDisplayMetrics().widthPixels;
                int height=Math.min((width-a.dp(48))/3,a.dp(180));
                LinearLayout row=null;
                for(int i=0;i<photos.size();i++){
                    JSONObject photo=photos.get(i);
                    String caption = photo.optString("caption");
                    int count = MainActivity.rows(photo.optJSONArray("comments")).size();
                    if(i%3==0){row=a.row();page.addView(row,MATCH,WRAP);a.gap(page,6);}else a.gap(row,6);
                    FrameLayout tile=new FrameLayout(a);
                    String label=(caption.isEmpty()?"앨범 사진":caption)+" · 댓글 "+count;
                    tile.setContentDescription(label);
                    ImageView image=photoView(ImageView.ScaleType.CENTER_CROP,9,null);
                    tile.addView(image,new FrameLayout.LayoutParams(MATCH,MATCH));
                    String path=photo.optString("url");
                    if(PHOTO_PATH.matcher(path).matches())loadVisiblePhoto(image,path,height,()->true,false);
                    TextView comments=a.badge("댓글 "+count,WHITE,0xc9352c27);
                    comments.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    FrameLayout.LayoutParams marker=new FrameLayout.LayoutParams(WRAP,WRAP,Gravity.BOTTOM|Gravity.END);
                    marker.setMargins(0,0,a.dp(5),a.dp(5));tile.addView(comments,marker);
                    a.tappable(tile,()->showPhotos("앨범 사진",new JSONArray().put(photo),
                        ()->comments(club,groupId,photo,"album-comment",this::changed,writable)));
                    row.addView(tile,new LinearLayout.LayoutParams(0,height,1));
                }
                if(row!=null)for(int i=photos.size()%3;i>0&&i<3;i++){a.gap(row,6);row.addView(new Space(a),new LinearLayout.LayoutParams(0,height,1));}
                if (photos.isEmpty()) note(page, "아직 공유 사진이 없어요.");
            }, ex -> { busy = false; retry(page, ex); });
        };
        refresh.run();
    }
    private void addAlbumPhoto(String groupId,String activityId) {
        chooseImage(uri -> {
            a.toast("사진 준비 중…");
            run(() -> encodePhoto(uri), url -> {
                LinearLayout fields = form();
                EditText caption = field(fields, "사진 설명 (선택)", 300);
                editor("앨범 사진 올리기", "올리기", fields, dialog ->
                    command(groupId, "album-photo", object("url",url,"caption",caption.getText().toString().trim(),"activityId",activityId),
                        () -> { dialog.dismiss(); changed(); }));
            }, err -> a.toast("5MB 이하의 JPG·PNG·WebP 사진을 선택해 주세요."));
        });
    }
    private void chooseImage(Consumer<Uri> onPick) {
        picked = onPick;
        try {
            a.startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).setType("image/*")
                .addCategory(Intent.CATEGORY_OPENABLE), PICK_ATTACHMENT);
        } catch (ActivityNotFoundException missing) {
            picked = null;
            a.toast("사진을 선택할 앱이 없어요.");
        }
    }
    private void comments(JSONObject club, String groupId, JSONObject item, String action, Runnable done) {
        comments(club,groupId,item,action,done,true);
    }
    private void comments(JSONObject club,String groupId,JSONObject item,String action,Runnable done,boolean writable) {
        LinearLayout fields = form();
        for (JSONObject comment : MainActivity.rows(item.optJSONArray("comments"))) {
            String uid = comment.optString("authorId");
            String text = comment.optString("body", "삭제된 댓글");
            TextView line = a.txt((comment.has("parentId") ? "↳ " : "") + name(club, uid) + "  " + text, 14, INK, false);
            a.pad(line, 0, 12);
            fields.addView(line);
            if (!user.id.equals(uid) && !"former-member".equals(uid)) {
                fields.addView(a.link("신고", GRAY, () -> report(comment, "COMMENT")));
            }
        }
        if(!writable){
            ScrollView scroll=new ScrollView(a);scroll.addView(fields,MATCH,WRAP);
            new AlertDialog.Builder(a).setTitle("댓글").setView(scroll).setPositiveButton("닫기",null).show();return;
        }
        EditText copy = field(fields, "댓글 입력", 1000);
        editor("댓글", "등록", fields, dialog -> {
            String value = copy.getText().toString().trim();
            if (value.isEmpty()) { copy.setError("댓글을 입력해 주세요."); return; }
            command(groupId, action, object("postId",item.optString("id"),"id",key(),"body",value,"activityId",item.optString("activityId")),
                () -> { dialog.dismiss(); done.run(); });
        });
    }
    private void photoOption(LinearLayout page, String path, String icon, String title, String description, Runnable open) {
        photoOption(page, path, icon, title, description, "", open);
    }
    private void photoOption(LinearLayout page, String path, String icon, String title, String description, String unread, Runnable open) {
        boolean hasPhoto = PHOTO_PATH.matcher(path).matches();
        LinearLayout row = a.row();
        a.pad(row, 0, 8);
        ImageView thumbnail = photoView(ImageView.ScaleType.CENTER_CROP, 9, null);
        if (!hasPhoto) thumbnail.setImageDrawable(a.iconDraw(icon, GRAY, 22));
        row.addView(thumbnail, a.dp(54), a.dp(54));
        a.gap(row, 12);
        LinearLayout text = a.col();
        text.addView(a.limit(a.txt(title, 15, INK, true), 2));
        if (!description.isEmpty()) {
            a.gap(text, 4);
            text.addView(a.limit(a.txt(description, 13, GRAY, false), 3));
        }
        row.addView(text, a.fill());
        a.gap(row, 8);
        if (unread.isEmpty()) row.addView(a.icon("chevronright", 17, MID));
        else {
            TextView count = a.badge(unread, RED, BLUSH);
            count.setContentDescription("안 읽은 메시지 " + unread + "개");
            row.addView(count, WRAP, WRAP);
        }
        a.tappable(row, open);
        page.addView(row, MATCH, WRAP);
        if (hasPhoto) loadVisiblePhoto(thumbnail, path, a.dp(54), () -> true, false);
    }
    private ImageView addCover(LinearLayout page, String path, String description) {
        if (!PHOTO_PATH.matcher(path).matches()) return null;
        ImageView picture = photoView(ImageView.ScaleType.CENTER_CROP, 12, description);
        page.addView(picture, MATCH, a.dp(152));
        a.gap(page, 12);
        loadVisiblePhoto(picture, path, Math.min(1200, a.getResources().getDisplayMetrics().widthPixels), () -> true, false);
        return picture;
    }
    private ImageView photoView(ImageView.ScaleType scale, int radius, String description) {
        ImageView picture = new ImageView(a);
        picture.setScaleType(ImageView.ScaleType.CENTER);
        picture.setImageDrawable(a.iconDraw("image", GRAY, 22));
        picture.setBackground(a.bg(0xffedece9, radius));
        picture.setClipToOutline(true);
        picture.setTag(scale);
        if (description == null) picture.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        else picture.setContentDescription(description);
        return picture;
    }
    private void addAvatar(LinearLayout row,JSONObject member,int size,boolean announce) {
        String path=member==null?"":member.optString("avatar");
        boolean hasPhoto=PHOTO_PATH.matcher(path).matches();
        String description=announce&&hasPhoto?member.optString("name")+" 프로필 사진":null;
        ImageView picture=photoView(ImageView.ScaleType.CENTER_CROP,size/2,description);
        picture.setImageDrawable(a.iconDraw("userround",GRAY,17));
        row.addView(picture,a.dp(size),a.dp(size));
        if(hasPhoto)loadVisiblePhoto(picture,path,a.dp(size),()->true,false,avatarPhotos);
    }
    private void loadVisiblePhoto(ImageView picture, String path, int target, BooleanSupplier open, boolean showFailure) {
        loadVisiblePhoto(picture,path,target,open,showFailure,null);
    }
    private void loadVisiblePhoto(ImageView picture,String path,int target,BooleanSupplier open,boolean showFailure,LruCache<String,Bitmap> cache) {
        final int frame = screen;
        final Rect bounds = new Rect();
        class VisiblePhoto implements View.OnAttachStateChangeListener, ViewTreeObserver.OnPreDrawListener {
            private ViewTreeObserver observer;
            private boolean submitted;

            @Override public void onViewAttachedToWindow(View view) {
                if (submitted) return;
                observer = view.getViewTreeObserver();
                observer.addOnPreDrawListener(this);
            }
            @Override public void onViewDetachedFromWindow(View view) { unobserve(); }

            private void unobserve() {
                if (observer != null && observer.isAlive()) observer.removeOnPreDrawListener(this);
                observer = null;
            }
            private boolean current() {
                return screen == frame && NativeAccount.current == user && picture.isAttachedToWindow() && open.getAsBoolean();
            }
            @Override public boolean onPreDraw() {
                if (!current() || !picture.getGlobalVisibleRect(bounds)) return true;
                try {
                    images.execute(() -> {
                        if (screen != frame || NativeAccount.current != user) return;
                        try {
                            String cacheKey=path+"@"+target;
                            Bitmap cached=cache==null?null:cache.get(cacheKey);
                            Bitmap bitmap=cached==null?readPhoto(path,target):cached;
                            if(cache!=null && cached==null)cache.put(cacheKey,bitmap);
                            ui.post(() -> {
                                if (!current()) return;
                                picture.setScaleType((ImageView.ScaleType) picture.getTag());
                                picture.setImageBitmap(bitmap);
                            });
                        } catch (IOException ex) {
                            if (showFailure) ui.post(() -> {
                                if (current()) a.toast("사진을 불러오지 못했어요.");
                            });
                        }
                    });
                    submitted = true;
                    unobserve();
                    picture.removeOnAttachStateChangeListener(this);
                } catch (RejectedExecutionException full) {
                    if (!images.isShutdown()) picture.postInvalidateDelayed(100);
                }
                return true;
            }
        }
        VisiblePhoto request = new VisiblePhoto();
        picture.addOnAttachStateChangeListener(request);
        if (picture.isAttachedToWindow()) request.onViewAttachedToWindow(picture);
    }
    private void showPhotos(String title, JSONArray photos, Runnable onComments) {
        LinearLayout content = form();
        ScrollView scroll = new ScrollView(a);
        scroll.addView(content, MATCH, WRAP);
        AlertDialog.Builder builder = new AlertDialog.Builder(a).setTitle(title).setView(scroll).setPositiveButton("닫기", null);
        if (onComments != null) builder.setNeutralButton("댓글", (dialog, which) -> onComments.run());
        AlertDialog viewer = builder.show();
        for (JSONObject row : MainActivity.rows(photos)) {
            String path = row.optString("url");
            if (!PHOTO_PATH.matcher(path).matches()) continue;
            String caption = row.optString("caption");
            ImageView picture = photoView(ImageView.ScaleType.FIT_CENTER, 10, caption.isEmpty() ? "첨부 사진" : caption);
            content.addView(picture, MATCH, a.dp(260));
            if (!caption.isEmpty()) note(content, caption);
            loadVisiblePhoto(picture, path, 1600, viewer::isShowing, true);
        }
    }
    private Bitmap readPhoto(String path, int target) throws IOException {
        HttpURLConnection http = user.get(path, "image/*");
        try {
            if (http.getResponseCode() != 200) throw new IOException();
            String type = http.getContentType();
            if (type == null || !type.startsWith("image/")) throw new IOException();
            try (InputStream in = http.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    if (bytes.size() + count > 5 * 1024 * 1024) throw new IOException();
                    bytes.write(buffer, 0, count);
                }
                byte[] raw = bytes.toByteArray();
                BitmapFactory.Options options = new BitmapFactory.Options();
                options.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(raw, 0, raw.length, options);
                if (options.outWidth <= 0 || options.outHeight <= 0
                    || (long) options.outHeight * options.outWidth > 80_000_000L) throw new IOException();
                options.inJustDecodeBounds = false;
                options.inSampleSize = 1;
                while (Math.max(options.outWidth, options.outHeight) / options.inSampleSize >= target * 2) options.inSampleSize *= 2;
                Bitmap bitmap = BitmapFactory.decodeByteArray(raw, 0, raw.length, options);
                if (bitmap == null) throw new IOException();
                return bitmap;
            }
        } finally {
            http.disconnect();
        }
    }
    private void openApplications(String groupId) {
        LinearLayout page = a.scroll(a.screen("가입 신청 관리", true));
        note(page, "불러오는 중…");
        boolean[] processed = {false};
        refresh = () -> {
            if (busy) { changed(); return; }
            busy = true;
            run(() -> {
                JSONObject group = groups(groupId).optJSONObject(0);
                if (group == null || !user.id.equals(group.optString("ownerId"))) throw new NativeAccount.Failure(403);
                return MainActivity.rows(group.optJSONArray("applications"));
            }, requests -> {
                busy = false;
                showApplications(page, groupId, requests, processed);
            }, error -> {
                busy = false;
                if (error instanceof NativeAccount.Failure && ((NativeAccount.Failure) error).status == 403) {
                    page.removeAllViews();
                    note(page, "모임장만 가입 신청을 관리할 수 있어요.");
                } else retry(page, error);
            });
        };
        refresh.run();
    }

    private void showApplications(LinearLayout page, String groupId, List<JSONObject> requests, boolean[] processed) {
        page.removeAllViews();
        a.gap(page, 14);
        int pending = 0;
        for (JSONObject request : requests) if ("PENDING".equals(request.optString("status"))) pending++;
        LinearLayout filters = a.row();
        filters.addView(a.chip("승인 대기 " + pending, !processed[0], () -> {
            processed[0] = false;
            showApplications(page, groupId, requests, processed);
        }), a.fill());
        a.gap(filters, 8);
        filters.addView(a.chip("처리 완료", processed[0], () -> {
            processed[0] = true;
            showApplications(page, groupId, requests, processed);
        }), a.fill());
        page.addView(filters, MATCH, WRAP);
        a.gap(page, 8);
        int count = 0;
        for (JSONObject request : requests) {
            String status = request.optString("status");
            String label;
            if ("PENDING".equals(status) && !processed[0]) label = "가입 신청";
            else if ("APPROVED".equals(status) && processed[0]) label = "가입 승인";
            else if ("DECLINED".equals(status) && processed[0]) label = "신청 거절";
            else continue;
            count++;
            String applicant = request.optString("name");
            String message = request.optString("message");
            if (processed[0]) {
                note(page, applicant + " · " + label);
            } else {
                a.option(page, "userround", applicant + " · " + label, message,
                        () -> new AlertDialog.Builder(a).setTitle(applicant + "님의 가입 신청")
                                .setItems(new String[]{"승인", "거절"}, (dialog, index) ->
                                        command(groupId, index == 0 ? "approve" : "decline", object("userId", request.optString("userId")), () -> {
                                            processed[0] = true;
                                            changed();
                                        }))
                                .setNegativeButton("닫기", null)
                                .show());
            }
            a.line(page);
        }
        if (count == 0) note(page, processed[0] ? "아직 처리한 신청이 없어요." : "기다리는 가입 신청이 없어요.");
    }

    private void openActivity(String groupId,String activityId,boolean itinerary) {
        LinearLayout body=a.screen("약속",true);
        SharedRoomTools tools=sharedTools(groupId,activityId);
        TextView heading=(TextView)a.header.getChildAt(1);
        LinearLayout nav=a.col();body.addView(nav,MATCH,WRAP);
        LinearLayout page = a.scroll(body);
        note(page, "불러오는 중…");
        refresh = () -> {
            if (busy) {
                changed();
                return;
            }
            busy = true;
            run(() -> {
                JSONObject club = groups(groupId).optJSONObject(0);
                if (club == null || !joined(club)) throw new NativeAccount.Failure(403);
                JSONObject feed=workspace(groupId,activityId);
                JSONArray activities=feed.optJSONArray("activities");
                JSONObject event = activities == null ? null : activities.optJSONObject(0);
                if (event == null || !activityId.equals(event.optString("id"))) throw new NativeAccount.Failure(404);
                return object("club",club,"event",event,"toolFeed",feed);
            }, result -> {
                busy = false;
                page.removeAllViews();
                JSONObject club=result.optJSONObject("club"),event=result.optJSONObject("event");
                heading.setText(event.optString("title"));
                showRoomTabs(nav,groupId,activityId,itinerary?1:0);
                if(itinerary)activityRoute(page,event);
                else {
                    activityDetail(page,club,event);
                    tools.update(club,event,result.optJSONObject("toolFeed"),roomWritable(club,event));
                    appToolLink(page,tools);
                }
            }, ex -> {
                busy = false;
                int status = ex instanceof NativeAccount.Failure ? ((NativeAccount.Failure) ex).status : 0;
                if (status == 403 || status == 404) {
                    page.removeAllViews();
                    note(page, "지금은 볼 수 없는 약속이에요.");
                    page.addView(a.btn("내 모임으로", false, () -> a.go("mine")), MATCH, WRAP);
                } else {
                    retry(page, ex);
                }
            });
        };
        refresh.run();
    }

    private void activityDetail(LinearLayout page, JSONObject club, JSONObject event) {
        String groupId = club.optString("id");
        String activityId = event.optString("id");
        String date = event.optString("date");
        String endDate = event.optString("endDate");
        String time = event.optString("startTime");
        String endTime = event.optString("endTime");
        String dateLabel = date.isEmpty() ? "날짜 미정" : displayDay(date);
        if (!time.isEmpty()) dateLabel += " " + time;
        if (!endDate.isEmpty() && !endDate.equals(date)) dateLabel += " ~ " + displayDay(endDate);
        if (!endTime.isEmpty()) dateLabel += " " + (endDate.isEmpty() || endDate.equals(date) ? "– " : "") + endTime;
        a.gap(page,12);
        LinearLayout header=a.col();a.pad(header,14,10);header.setBackground(a.border(WHITE,13));
        page.addView(header,MATCH,WRAP);
        if (!isStandalone(club)) {
            TextView context=a.link(club.optString("name")+"  ›",GRAY,()->a.go("shared-group:"+groupId));
            context.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);header.addView(context,MATCH,WRAP);
        }
        TextView schedule = a.txt(dateLabel, 17, INK, true);
        a.withIcon(schedule, "calendardays", GRAY, 18);
        a.pad(schedule, 0, 8);
        header.addView(schedule, MATCH, WRAP);

        JSONObject venue = a.find("places", event.optString("venuePlaceId"));
        String meetingPoint = event.optString("meetingPoint");
        if (meetingPoint.isEmpty() && venue != null) meetingPoint = venue.optString("name");
        String stopName=meetingPoint.replaceFirst("\\s*·\\s*(?:[01]?\\d|2[0-3]):[0-5]\\d$", "").trim();
        boolean seededExit=venue==null&&event.optString("venuePlaceId").isEmpty()&&Double.isNaN(event.optDouble("lat"))
            && groupId.equals("sample-family-busan")&&activityId.equals("sample-family-next")&&stopName.equals("부산역 2번 출구");
        final String destination = stopName.isEmpty() ? "장소 미정" : stopName;
        double lat=venue!=null?venue.optDouble("lat"):seededExit?35.11500762086877:event.optDouble("lat");
        double lng=venue!=null?venue.optDouble("lng"):seededExit?129.0410821453515:event.optDouble("lng");
        boolean located = lat > 0 && lat < 90 && lng > 0 && lng < 180;
        if (located) {
            a.option(header, "mappin", destination, "길찾기",
                () -> MeetingMap.open(a, destination, lat, lng));
        } else {
            TextView place = a.txt(destination, 15, INK, false);
            a.withIcon(place, "mappin", GRAY, 18);
            a.pad(place, 0, 8);
            header.addView(place, MATCH, WRAP);
        }
        String phase=appointmentState(event);
        if(!phase.isEmpty())header.addView(a.badge(phase,RED,BLUSH),WRAP,WRAP);
        a.gap(page, 8);
        a.line(page);

        JSONObject participants = MainActivity.obj(event, "participants");
        int attending = 0;
        for (Iterator<String> entries = participants.keys(); entries.hasNext(); ) {
            if ("JOINED".equals(participants.optString(entries.next()))) attending++;
        }
        int capacity = event.optInt("capacity");
        a.section(page, "참석 " + attending + "명" + (capacity > 0 ? " / " + capacity + "명" : ""), null, null);
        if (upcoming(event)) {
            String selected = participants.optString(user.id);
            boolean full = capacity > 0 && attending >= capacity && !"JOINED".equals(selected);
            LinearLayout choices = a.row();
            String[] values = {"JOINED", "MAYBE", "DECLINED"};
            String[] labels = {"참석", "미정", "불참"};
            for (int i = 0; i < values.length; i++) {
                String status = values[i];
                TextView option = selection(labels[i], selected.equals(status), () -> {
                    if ("JOINED".equals(status) && full) {
                        a.toast("약속 정원이 찼어요.");
                        return;
                    }
                    command(groupId, "rsvp", object("activityId", activityId, "status", status), this::changed);
                });
                option.setMinHeight(a.dp(44));
                if (i > 0) a.gap(choices, 8);
                choices.addView(option, a.fill());
            }
            page.addView(choices, MATCH, WRAP);
        } else {
            note(page, "CANCELLED".equals(event.optString("status")) ? "취소된 약속이에요." : "지난 약속이에요.");
        }
        a.gap(page, 16);
        page.addView(a.btn("약속 대화방",true,()->a.selectSharedTab("shared-chat:"+groupId+":"+activityId)),MATCH,WRAP);
        a.gap(page,12);addCover(page,event.optString("cover"),"약속 대표 사진");
        String memo=event.optString("description");if(!memo.isEmpty())note(page,memo);
        a.option(page,"wallet","비용 정산","예산·지출·예치금",()->a.go("shared-settlement:"+groupId+":"+activityId));
        JSONObject temporary=club.optJSONObject("temporaryRoom");
        if (temporary != null && user.id.equals(club.optString("ownerId"))) {
            boolean archived=club.optBoolean("archived"),trashed="TRASH".equals(temporary.optString("disposition"));
            if (!archived && upcoming(event)) a.option(page,"share2","약속 초대","초대 링크를 보낼 수 있어요.",()->inviteOneOff(club,event));
            if (!trashed) a.option(page,"clock","종료·기록 관리",archived ? "보관된 기록" : "보관 또는 휴지통 이동",()->endOneOff(club,event));
        }
    }
    private void appToolLink(LinearLayout page,SharedRoomTools tools){
        a.gap(page,8);
        a.option(page,"clipboardlist","투표와 준비","후보를 고르고 할 일을 나눠요.",()->tools.open(null));
    }
    private static String displayDay(String value) {
        try{return LocalDate.parse(value).format(DateTimeFormatter.ofPattern("M월 d일 (E)",Locale.KOREAN));}
        catch(DateTimeException invalid){return value;}
    }
    private void activityRoute(LinearLayout page,JSONObject event) {
        List<JSONObject> days=MainActivity.rows(MainActivity.obj(event,"journey").optJSONArray("days"));
        a.section(page,"일자별 방문 동선",null,null);
        if(days.isEmpty()){note(page,"이 약속에 등록한 방문 동선이 없어요.");return;}
        for(int i=0;i<days.size();i++){
            JSONObject day=days.get(i);int number=day.optInt("day",i+1);
            String label="DAY "+number;
            String title=day.optString("title");
            a.section(page,label+(title.isEmpty()?"":" · "+title),null,null);
            String date=day.optString("date");if(!date.isEmpty())note(page,displayDay(date));
            JSONArray positions=new JSONArray();int index=0;
            for(JSONObject place:MainActivity.rows(day.optJSONArray("places"))){
                String placeId=place.optString("id");JSONObject catalog=a.find("places",placeId);
                JSONObject stop=catalog==null?place:catalog;
                String name=stop.optString("name");
                double lat=stop.optDouble("lat"),lng=stop.optDouble("lng");
                boolean located=lat>=32&&lat<=40&&lng>=123&&lng<=133;
                if(located)positions.put(stop);
                String titleLine=(++index)+". "+name;
                String address=stop.optString("address");
                if(located) a.option(page,"mappin",titleLine,address,()->MeetingMap.open(a,name,lat,lng));
                else note(page,titleLine+(address.isEmpty()?"":" · "+address));
            }
            if(positions.length()>0)page.addView(a.btn(label+" 동선 지도",false,
                ()->MeetingMap.openDay(a,label+" 동선",positions)),MATCH,WRAP);
            else if(index==0)note(page,"등록한 방문 장소가 없어요.");
            a.gap(page,12);a.line(page);
        }
    }
    private static boolean isStandalone(JSONObject group) {
        return group != null && "ACTIVITY".equals(group.optString("spaceType"));
    }

    private void openLedger(String group, String activity) {
        LinearLayout page = a.scroll(a.screen("비용 정산",true));
        note(page,"비용 정산을 불러오는 중…");
        refresh = () -> {
            if (busy) { changed(); return; }
            busy = true;
            run(() -> (JSONObject)user.read(RPC+"settlement_ledger",object("p_group_id",group,"p_activity_id",activity)), data -> {
                busy = false;
                page.removeAllViews();
                SharedMeetingLedger ledger = new SharedMeetingLedger(a, data,
                    (action,saved) -> command(group,"settlement",object("activityId",activity,"revision",data.optInt("revision"),"change",action),
                        () -> { saved.run(); changed(); }),
                    callback -> chooseImage(uri -> run(() -> encodePhoto(uri,200000),callback,ex -> a.toast("300KB 이내의 영수증 사진을 만들지 못했어요."))),
                    this::editor, receipt -> showPhotos("영수증",new JSONArray().put(receipt),null));
                ledger.show(page);
            }, ex -> { busy = false; retry(page,ex); });
        };
        refresh.run();
    }

    private void renderOneOffs(LinearLayout page, List<JSONObject> clubs,List<JSONObject> appointments) {
        page.removeAllViews();
        filters(page,new String[]{"진행 중","보관함","휴지통"},oneOffView,tab->{oneOffView=tab;renderOneOffs(page,clubs,appointments);});
        Map<String,JSONObject> groups = byId(clubs);
        int count=0;
        for (JSONObject item : appointments) {
            JSONObject club = groups.get(item.optString("groupId"));
            if (club == null || club.optJSONObject("temporaryRoom") == null) continue;
            JSONObject room = club.optJSONObject("temporaryRoom");
            int view = "TRASH".equals(room.optString("disposition")) ? 2 : club.optBoolean("archived") ? 1 : 0;
            if (view != oneOffView) continue;
            count++;
            if (view == 2) a.option(page,"clock",item.optString("title"),"보관함으로 복원",() ->
                confirm("보관함으로 복원할까요?","복원",() -> command(club.optString("id"),"restore-temporary",
                    object("activityId",item.optString("id"),"revision",item.optInt("revision")),()->{oneOffView=1;changed();})));
            else appointmentRow(page,item,club);
        }
        if (count==0) note(page,"이 상태의 일회성 모임이 없어요.");
        if(oneOffView==0) {
            page.addView(a.btn("일회성 모임 만들기",true,this::createOneOff),MATCH,WRAP);
            page.addView(a.btn("초대 링크로 들어가기",false,this::acceptOneOff),MATCH,WRAP);
        }
    }

    private void createOneOff() {
        LinearLayout fields=form();
        EditText title=field(fields,"모임 이름",80),region=field(fields,"지역",100),memo=field(fields,"안내",2000);
        String[] purposes={"DINNER","BUSINESS","GATHERING"};
        Spinner purpose=new Spinner(a);
        purpose.setContentDescription("일회성 모임 용도");
        purpose.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_spinner_dropdown_item,new String[]{"회식·식사","고객 미팅","지인 만남"}));
        fields.addView(purpose,MATCH,a.dp(48));
        EditText day=field(fields,"날짜 선택 (선택)",10);
        day.setFocusable(false);
        LocalDate today=MainActivity.today();
        day.setOnClickListener(v->new android.app.DatePickerDialog(a,(p,y,m,d)->day.setText(LocalDate.of(y,m+1,d).toString()),today.getYear(),today.getMonthValue()-1,today.getDayOfMonth()).show());
        TextView expiry=a.txt("자동 종료 안 함",14,GRAY,false);
        fields.addView(expiry,MATCH,WRAP);
        Instant[] deadline={null};
        fields.addView(a.btn("자동 종료 시간 선택",false,()->new android.app.DatePickerDialog(a,(p,y,m,d)->
            new android.app.TimePickerDialog(a,(clock,h,min)->{
                LocalDateTime end=LocalDate.of(y,m+1,d).atTime(h,min);
                deadline[0]=end.atZone(ZoneId.of("Asia/Seoul")).toInstant();
                expiry.setText(end.format(DateTimeFormatter.ofPattern("M월 d일 HH:mm"))+" · 한국 시간");
            },21,0,true).show(),today.getYear(),today.getMonthValue()-1,today.getDayOfMonth()).show()),MATCH,WRAP);
        fields.addView(a.btn("자동 종료 해제",false,()->{deadline[0]=null;expiry.setText("자동 종료 안 함");}),MATCH,WRAP);
        String group=key(),activity=key();
        editor("일회성 모임","만들기",fields,dialog->{
            String name=title.getText().toString().trim(),area=region.getText().toString().trim(),date=day.getText().toString();
            String description=memo.getText().toString().trim(), type=purposes[purpose.getSelectedItemPosition()];
            if (name.isEmpty()) { title.setError("모임 이름을 입력해 주세요."); return; }
            JSONObject options=object("title",name,"purpose",type,"date",date,"description",description);
            if (deadline[0]!=null) {
                if (!deadline[0].isAfter(Instant.now()) || !date.isEmpty() && !deadline[0].isAfter(LocalDate.parse(date).atStartOfDay(ZoneId.of("Asia/Seoul")).toInstant())) {
                    a.toast("자동 종료는 약속 시작 이후로 정해 주세요.");return;
                }
                put(options,"expiresAt",deadline[0].toString());
            }
            command(group,"create-standalone",object("region",area,
                "temporary",options,
                "appointment",object("id",activity,"title",name,"kind","MEETUP","date",date,"endDate",date,"description",description)),
                ()->{dialog.dismiss();a.go("shared-activity:"+group+":"+activity);});
        });
    }

    private void inviteOneOff(JSONObject club,JSONObject event) {
        String group=club.optString("id"), activity=event.optString("id"), token=key().replace("-","")+key().replace("-","");
        command(group,"create-invite",object("activityId",activity,"token",token),() -> {
            String link=user.origin+"/#group-invite-server-"+group+"-"+token;
            Intent send=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,link);
            a.startActivity(Intent.createChooser(send,"약속 초대 링크 공유"));
        });
    }

    private void acceptOneOff() {
        LinearLayout fields=form();
        EditText link=field(fields,"받은 초대 링크",500);
        editor("초대 링크 확인","확인",fields,dialog -> {
            Uri uri=Uri.parse(link.getText().toString().trim());
            Uri origin=Uri.parse(user.origin);
            String fragment=uri.getFragment();
            java.util.regex.Matcher match=Pattern.compile("group-invite-server-([a-zA-Z0-9_-]{1,128})-([a-f0-9]{64})")
                .matcher(fragment==null?"":fragment);
            if (!Objects.equals(uri.getScheme(),origin.getScheme()) || !Objects.equals(uri.getEncodedAuthority(),origin.getEncodedAuthority())
                || !match.matches()) { link.setError("이 서버에서 받은 모임 초대 링크를 입력해 주세요."); return; }
            String group=match.group(1),token=match.group(2);
            run(()->(JSONObject)user.read(RPC+"group_invite",object("p_group_id",group,"p_token",token)),data -> {
                String activity=data.optString("activityId");
                Runnable open=()->{dialog.dismiss();a.go(activity.isEmpty()?"shared-group:"+group:"shared-activity:"+group+":"+activity);};
                if(data.optBoolean("alreadyMember")) { open.run(); return; }
                if(data.optBoolean("used")) { link.setError("이미 사용한 초대 링크예요."); return; }
                confirm(data.optString("name")+"에 참여할까요?","초대 수락",()->command(group,"accept-invite",object("token",token),open));
            }, this::error);
        });
    }

    private void endOneOff(JSONObject club,JSONObject event) {
        String[] labels=club.optBoolean("archived")?new String[]{"휴지통으로 이동"}:new String[]{"종료하고 보관","종료하고 휴지통으로"};
        new AlertDialog.Builder(a).setTitle("일회성 모임 기록").setItems(labels,(dialog,which) -> {
            String disposition=labels[which].contains("휴지통")?"TRASH":"ARCHIVE";
            confirm(labels[which]+"할까요?","확인",()->command(club.optString("id"),"close-temporary",
                object("activityId",event.optString("id"),"revision",event.optInt("revision"),"disposition",disposition),()->{
                    if("TRASH".equals(disposition)) {oneOffView=2;a.go("shared-oneoffs");}
                    else changed();
                }));
        }).show();
    }

    private LinearLayout form(){LinearLayout form=a.col();a.pad(form,21,8);return form;}
    private EditText field(LinearLayout form,String hint,int max){
        EditText input=a.input(hint,"",max);input.setContentDescription(hint);form.addView(input,MATCH,WRAP);a.gap(form,8);return input;
    }
    private AlertDialog editor(String title,String submit,LinearLayout fields,Consumer<AlertDialog> save){
        ScrollView scroll=new ScrollView(a);scroll.addView(fields,MATCH,WRAP);
        AlertDialog dialog=new AlertDialog.Builder(a).setTitle(title).setView(scroll).setNegativeButton("취소",null).setPositiveButton(submit,null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->save.accept(dialog));
        return dialog;
    }
    private void createGroup(){
        LinearLayout fields=form();EditText title=field(fields,"모임 이름",100),region=field(fields,"지역",100),intro=field(fields,"모임 소개",5000);
        CheckBox approval=new CheckBox(a);approval.setText("가입 신청 후 승인");fields.addView(approval);
        List<JSONObject> topics=a.rows("topics");ArrayList<String> labels=new ArrayList<>();
        for(JSONObject topic:topics)labels.add(topic.optString("label"));
        Spinner category=new Spinner(a);category.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_spinner_dropdown_item,labels));fields.addView(category,MATCH,a.dp(48));
        note(fields,"선택한 지역과 소개를 공개하고 멤버를 모집해요.");
        String id=key();
        editor("공개 모임 만들기","등록",fields,dialog->{
            for(EditText field:new EditText[]{title,region,intro})if(field.getText().toString().trim().isEmpty()){field.setError("입력해 주세요.");return;}
            JSONObject discovery=object("topics",new JSONArray().put(topics.get(category.getSelectedItemPosition()).optString("id")),
                "joinMode",approval.isChecked()?"APPROVAL":"DIRECT","style","NEIGHBORHOOD","recruitment","OPEN","district","","welcome","","joinGuide","");
            command(id,"publish",object("revision",0,"name",title.getText().toString().trim(),"kind","HOBBY","region",region.getText().toString().trim(),
                "introduction",intro.getText().toString().trim(),"discovery",discovery,"nickname",user.name,"cover","","publicActivities",new JSONArray()),
                ()->{dialog.dismiss();a.go("shared-group:"+id);});
        });
    }
    void offerPlace(JSONObject place){
        run(()->groups(""),list->{
            ArrayList<JSONObject> joined=new ArrayList<>();ArrayList<String> names=new ArrayList<>();
            for(JSONObject group:MainActivity.rows(list))if(joined(group)){joined.add(group);names.add(group.optString("name"));}
            if(names.isEmpty()){a.toast("먼저 모임에 가입해 주세요.");return;}
            new AlertDialog.Builder(a).setTitle("약속을 만들 모임").setItems(names.toArray(new String[0]),(d,i)->appointment(joined.get(i),place)).show();
        },this::error);
    }
    private void appointment(JSONObject group,JSONObject place){
        LinearLayout fields=form();EditText title=field(fields,"약속 이름",180),day=field(fields,"날짜 선택 (선택)",10),time=field(fields,"시간 선택 (선택)",5),where=field(fields,"장소",300);
        day.setFocusable(false);time.setFocusable(false);
        LocalDate today=MainActivity.today();
        day.setOnClickListener(v->new android.app.DatePickerDialog(a,(p,y,m,d)->day.setText(LocalDate.of(y,m+1,d).toString()),today.getYear(),today.getMonthValue()-1,today.getDayOfMonth()).show());
        time.setOnClickListener(v->new android.app.TimePickerDialog(a,(p,h,m)->time.setText(String.format(Locale.ROOT,"%02d:%02d",h,m)),18,0,true).show());
        if(place!=null){where.setText(place.optString("name"));where.setEnabled(false);}
        String id=key();
        editor("약속 만들기","등록",fields,dialog->{
            if(title.getText().toString().trim().isEmpty()){title.setError("약속 이름을 입력해 주세요.");return;}
            JSONObject data=object("id",id,"title",title.getText().toString().trim(),"meetingPoint",where.getText().toString().trim(),"date",day.getText().toString());
            if(time.length()>0)put(data,"startTime",time.getText().toString());
            if(place!=null)put(data,"venuePlaceId",place.optString("id"));
            String club=group.optString("id");
            command(club,"create-appointment",data,()->{dialog.dismiss();a.go("shared-activity:"+club+":"+id);});
        });
    }
    void result(int requestCode,int resultCode,Intent data){
        if(requestCode!=PICK_ATTACHMENT || picked==null)return;
        Consumer<Uri> callback=picked;picked=null;
        Uri uri=data==null?null:data.getData();
        if(resultCode==android.app.Activity.RESULT_OK && uri!=null && "content".equals(uri.getScheme())) callback.accept(uri);
    }
    private String encodePhoto(Uri uri)throws Exception { return encodePhoto(uri,768*1024); }
    private String encodePhoto(Uri uri,int limit)throws Exception{
        try(InputStream source=a.getContentResolver().openInputStream(uri);ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
            byte[] block=new byte[16384];int count;
            while((count=source.read(block))!=-1){if(bytes.size()+count>5*1024*1024)throw new IOException();bytes.write(block,0,count);}
            byte[] raw=bytes.toByteArray();
            BitmapFactory.Options opts=new BitmapFactory.Options();opts.inJustDecodeBounds=true;
            BitmapFactory.decodeByteArray(raw,0,raw.length,opts);
            if(opts.outWidth<=0||opts.outHeight<=0||(long)opts.outWidth*opts.outHeight>80000000L
                    || !Arrays.asList("image/jpeg","image/png","image/webp").contains(opts.outMimeType))throw new IOException();
            opts.inJustDecodeBounds=false;opts.inSampleSize=1;
            while(Math.max(opts.outWidth,opts.outHeight)/opts.inSampleSize>1600)opts.inSampleSize*=2;
            Bitmap bitmap=BitmapFactory.decodeByteArray(raw,0,raw.length,opts);
            if(bitmap==null)throw new IOException();
            try{
                for(int quality:new int[]{84,70,55,40}){
                    bytes.reset();
                    if(bitmap.compress(Bitmap.CompressFormat.JPEG,quality,bytes)&&bytes.size()<=limit)
                        return "data:image/jpeg;base64,"+android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP);
                }
            }finally{bitmap.recycle();}
            throw new IOException();
        }
    }

    private final class Timeline {
        private final String[] postTypes={"전체","공지","이야기","질문","후기"};
        private final String[] postCodes={"","NOTICE","FREE","QUESTION","REVIEW"};
        private final boolean chat;
        private final String group=gid,activity=aid;
        private final SharedRoomTools tools=sharedTools(group,activity);
        private JSONObject club,event;
        private JSONArray items=new JSONArray();
        private boolean more;
        private EditText input,filter;
        private ListView list;
        private TextView info,reply,heading,readOnly;
        private LinearLayout composer,roomNav,quickBar,boardFilters;
        private View composeAction;
        private int postCategory,unread;
        private boolean writable, showLatest;
        private String replyTo="",before="",lastRead="";
        private final ArrayList<String> pages=new ArrayList<>();
        private final Runnable drawSearch=()->render(false);
        private final Runnable readLatest=()->markLatest();
        private String alertMessage;
        private JSONObject pushNotice;
        Timeline(boolean isChat){
            chat=isChat;
            alertMessage=isChat?nextAlertMessage:"";
            if (isChat) {
                nextAlertMessage="";
                pushNotice=nextPushNotice;
                nextPushNotice=null;
            }
        }
        void open(){
            LinearLayout body=a.screen(chat?"대화":"게시판",true);
            heading=(TextView)a.header.getChildAt(1);
            roomNav=a.col();body.addView(roomNav,MATCH,WRAP);
            filter=a.input("이 페이지에서 최근 30일 검색","",80);filter.setVisibility(View.GONE);
            a.header.addView(a.action("search",chat?"대화 검색":"게시판 검색",()->{
                boolean show=filter.getVisibility()==View.GONE;filter.setVisibility(show?View.VISIBLE:View.GONE);
                if(show)focus(filter);else{filter.setText("");a.dismissKeys();}
            }));
            if(chat){
                a.header.addView(a.action("clipboardlist","대화 정리",this::summary));
                quickBar=a.row();a.pad(quickBar,12,0);quickBar.setVisibility(View.GONE);body.addView(quickBar,MATCH,WRAP);
                quickBar.addView(a.link("공지",INK,this::notices),a.fill());
                quickBar.addView(a.link("일정",INK,()->a.selectSharedTab(destination(activity.isEmpty()?"shared-schedule":"shared-activity"))),a.fill());
                quickBar.addView(a.link("자료",INK,this::resources),a.fill());
                quickBar.addView(a.link("투표·준비",INK,()->tools.open(null)),a.fill());
            }else{
                composeAction=a.action("plus","글쓰기",this::compose);a.header.addView(composeAction);
                boardFilters=a.col();a.pad(boardFilters,12,8);boardFilters.setVisibility(View.GONE);body.addView(boardFilters,MATCH,WRAP);
                showPostFilters();
            }
            body.addView(filter,MATCH,WRAP);
            filter.addTextChangedListener(new TextWatcher(){
                public void beforeTextChanged(CharSequence s,int start,int count,int after){}
                public void onTextChanged(CharSequence s,int start,int before,int count){
                    ui.removeCallbacks(drawSearch);ui.postDelayed(drawSearch,280);
                }
                public void afterTextChanged(Editable value){}
            });
            info=a.txt("불러오는 중…",13,GRAY,false);a.pad(info,16,10);body.addView(info,MATCH,WRAP);
            list=new ListView(a);list.setStackFromBottom(chat);list.setDivider(null);a.pad(list,14,5);body.addView(list,a.rest());
            reply=a.link("",RED,()->{});reply.setVisibility(View.GONE);body.addView(reply,MATCH,WRAP);
            reply.setOnClickListener(v->{reply.setVisibility(View.GONE);replyTo="";});
            if(chat){
                composer=a.row();
                composer.setGravity(Gravity.BOTTOM);
                composer.setBaselineAligned(false);
                composer.setVisibility(View.GONE);
                a.pad(composer,12,9);
                body.addView(composer,MATCH,WRAP);
                input=a.input("메시지 입력","",4000);
                input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
                input.setTextSize(16);
                input.setMinHeight(a.dp(60));
                input.setMaxLines(4);
                input.setHorizontallyScrolling(false);
                input.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                input.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI);
                input.setBackground(a.border(WHITE,16));
                composer.addView(input,a.fill());
                a.gap(composer,8);
                composer.addView(a.chatSendButton(input,this::send),WRAP,WRAP);
                readOnly=a.txt("종료된 약속의 대화는 읽을 수 있어요.",13,GRAY,false);
                a.pad(readOnly,14,12);
                readOnly.setVisibility(View.GONE);
                body.addView(readOnly,MATCH,WRAP);
                list.setOnScrollListener(new AbsListView.OnScrollListener(){
                    public void onScrollStateChanged(AbsListView view,int status){}
                    public void onScroll(AbsListView view,int first,int count,int total){
                        ui.removeCallbacks(readLatest);ui.postDelayed(readLatest,300);
                    }
                });
                list.addOnLayoutChangeListener((view,left,top,right,bottom,oldLeft,oldTop,oldRight,oldBottom)->{
                    if(club!=null){
                        int display=(input.hasFocus()||filter.hasFocus())&&body.getHeight()<a.dp(410)?View.GONE:View.VISIBLE;
                        if(roomNav.getVisibility()!=display)roomNav.setVisibility(display);
                        if(quickBar.getVisibility()!=display)quickBar.setVisibility(display);
                    }
                    if (oldRight<=oldLeft || list.getCount()==0 || !before.isEmpty() || filter.length()>0) return;
                    boolean resized=right-left!=oldRight-oldLeft;
                    boolean keyboardOpened=input.hasFocus() && bottom-top<oldBottom-oldTop;
                    if (resized || keyboardOpened) {
                        list.post(() -> {
                            if (list.isAttachedToWindow() && before.isEmpty() && filter.length()==0) {
                                list.setSelection(list.getCount()-1);
                            }
                        });
                    }
                });
            }
            refresh=this::load;load();
        }
        private String destination(String target){return target+":"+group+(activity.isEmpty()?"":":"+activity);}
        private boolean canWriteBoard(){return event==null||!event.optString("status").equals("CANCELLED");}
        private void showPostFilters(){
            boardFilters.removeAllViews();filters(boardFilters,postTypes,postCategory,index->{postCategory=index;showPostFilters();render(false);});
        }
        private void markLatest(){
            if(!visible||busy||unread<1||!list.isAttachedToWindow()||!before.isEmpty()||filter.length()>0||items.length()==0)return;
            if(list.getLastVisiblePosition()!=list.getCount()-1||list.getChildCount()==0)return;
            View bottom=list.getChildAt(list.getChildCount()-1);
            if(bottom.getBottom()>list.getHeight()-list.getPaddingBottom()+a.dp(3))return;
            JSONObject latest=items.optJSONObject(items.length()-1);
            String id=latest==null?"":latest.optString("id");
            if(id.isEmpty()||id.equals(lastRead))return;
            lastRead=id;
            run(()->(JSONObject)user.request(RPC+"group_command",object("p_group_id",group,"p_action","mark-read",
                "p_data",object("activityId",activity,"messageId",id))),ok->{if(ok.optBoolean("ok"))unread=0;},ex->{lastRead="";});
        }
        private void notices(){
            if(club==null)return;
            run(()->workspace(group,activity),feed->{
                StringBuilder text=new StringBuilder();
                for(JSONObject post:MainActivity.rows(feed.optJSONArray("posts")))if(post.optString("category").equals("NOTICE")
                    && !post.optBoolean("deleted") && post.optString("activityId").equals(activity)){
                    if(text.length()>0)text.append("\n\n");
                    text.append(post.optString("title")).append("\n").append(post.optString("body"));
                }
                showText("최근 공지",text.length()==0?"이 방에 올라온 최근 공지가 없어요.":text.toString());
            },SharedRooms.this::error);
        }
        private void resources(){
            new AlertDialog.Builder(a).setTitle("대화방 자료").setItems(new String[]{"공유 사진","관련 게시글"},
                (dialog,index)->a.selectSharedTab(destination(index==0?"shared-album":"shared-board"))).setNegativeButton("닫기",null).show();
        }
        private void summary(){
            String[] headings={"날짜·장소","준비·예약","확인할 이야기"};
            String[][] words={{"날짜","시간","요일","장소","출구","시청","공원","역에서"},
                {"준비","예약","준비물","챙겨","사진","우산","입금"},{"확인","정리","후보","결정","연락"}};
            List<JSONObject> recent=MainActivity.rows(items);Collections.reverse(recent);
            StringBuilder summary=new StringBuilder("현재 열린 대화에서 조건에 맞는 문장을 모았어요.");
            for(int i=0;i<headings.length;i++){
                StringBuilder lines=new StringBuilder();int count=0;
                for(JSONObject message:recent){
                    if(message.optBoolean("deleted"))continue;
                    String text=singleLine(message.optString("body"));
                    boolean matched=false;for(String word:words[i])if(text.contains(word)){matched=true;break;}
                    if(!matched)continue;
                    lines.append("\n· ").append(name(club,message.optString("authorId"))).append("  ")
                        .append(text.length()>110?text.substring(0,110)+"…":text);
                    if(++count==3)break;
                }
                if(count>0)summary.append("\n\n").append(headings[i]).append(lines);
            }
            showText("현재 대화 정리",summary.indexOf("\n")<0?"현재 열린 대화에 일정·준비 관련 문장이 없어요.":summary.toString());
        }
        void load(){
            if(busy){changed();return;}
            busy=true;
            final String cursor=before;
            run(()->{
                JSONArray clubs=chat&&activity.isEmpty()?groupWithTools(group):groups(group);
                JSONObject detail=clubs.optJSONObject(0);
                if(detail==null || !joined(detail))throw new NativeAccount.Failure(403);
                JSONObject feed=!chat||!activity.isEmpty()?workspace(group,activity):detail;
                JSONArray entries;
                String kind=chat?"messages":"posts";
                boolean more;
                if(cursor.isEmpty()){entries=feed.getJSONArray(kind);more=entries.length()==30;}
                else{
                    JSONObject page=(JSONObject)user.request(RPC+"history",object("p_group_id",group,"p_activity_id",activity,
                        "p_kind",kind,"p_before",cursor,"p_limit",30));
                    entries=page.getJSONArray("items");more=page.optBoolean("hasMore");
                }
                JSONObject event=activity.isEmpty()?null:feed.getJSONArray("activities").optJSONObject(0);
                if(!activity.isEmpty()&&event==null)throw new NativeAccount.Failure(403);
                JSONObject toolFeed=chat&&activity.isEmpty()?detail.optJSONObject("roomTools"):feed;
                return object("club",detail,"event",event,"entries",entries,"more",more,"toolFeed",toolFeed);
            },out->{
                busy=false;
                if(!cursor.equals(before)){load();return;}
                club=out.optJSONObject("club");
                event=out.optJSONObject("event");
                heading.setText(event!=null?event.optString("title"):club.optString("name"));
                if(roomNav.getChildCount()==0)showRoomTabs(roomNav,group,activity,chat?4:2);
                if(chat)quickBar.setVisibility(View.VISIBLE);
                else{
                    boardFilters.setVisibility(View.VISIBLE);
                    composeAction.setVisibility(canWriteBoard()?View.VISIBLE:View.GONE);
                }
                info.setVisibility(View.GONE);
                JSONArray next=out.optJSONArray("entries");
                if(next.length()==0 && !cursor.isEmpty()){
                    before=pages.isEmpty()?"":pages.remove(pages.size()-1);
                    a.toast("더 이전 기록이 없어요.");load();return;
                }
                boolean atEnd=list.getAdapter()==null||list.getLastVisiblePosition()>=list.getCount()-2;
                items=next;more=out.optBoolean("more");
                if (chat) {
                    unread=(event==null?club:event).optInt("unread");
                    boolean canSend=roomWritable(club,event);
                    tools.update(club,event,out.optJSONObject("toolFeed"),canSend);
                    if(writable && !canSend) {
                        a.dismissKeys();
                        reply.performClick();
                    }
                    writable=canSend;
                    composer.setVisibility(writable?View.VISIBLE:View.GONE);
                    readOnly.setVisibility(writable?View.GONE:View.VISIBLE);
                }
                render(chat && (showLatest || atEnd) && cursor.isEmpty());
                if (pushNotice!=null) {
                    showText(pushNotice.optString("title","공지"),pushNotice.optString("body"));
                    pushNotice=null;
                }
                if (cursor.isEmpty()) showLatest=false;
            },ex->{
                busy=false;error(ex);
                if(ex instanceof NativeAccount.Failure && ((NativeAccount.Failure)ex).status==403){a.go("mine");return;}
                info.setVisibility(View.VISIBLE);
                info.setText("연결을 확인한 뒤 눌러서 다시 불러오세요.");
                info.setOnClickListener(v->load());
            });
        }
        private void render(boolean end){
            if(list==null||!list.isAttachedToWindow())return;
            String query=filter.getText().toString().trim().toLowerCase(Locale.ROOT);
            ArrayList<JSONObject> visible=new ArrayList<>();
            Instant cutoff=Instant.now().minusSeconds(30L*24*60*60);
            for(JSONObject item:MainActivity.rows(items)){
                if(!chat&&postCategory!=0&&!postCodes[postCategory].equals(item.optString("category")))continue;
                if(!query.isEmpty()){
                    try{if(Instant.parse(item.optString("createdAt")).isBefore(cutoff))continue;}catch(Exception invalid){continue;}
                    String searchable=item.optString("body")+" "+item.optString("title")+" "+name(club,item.optString("authorId"));
                    if(!searchable.toLowerCase(Locale.ROOT).contains(query))continue;
                }
                visible.add(item);
            }
            if(!chat)visible.sort(Comparator.comparing(item->!item.optString("category").equals("NOTICE")));
            int last=list.getFirstVisiblePosition(),offset=list.getChildCount()>0?list.getChildAt(0).getTop()-list.getPaddingTop():0;
            int controls=more||!before.isEmpty()?1:0;
            list.setAdapter(new BaseAdapter(){
                public int getCount(){return Math.max(visible.size(),1)+controls;}
                public Object getItem(int index){return index;}
                public long getItemId(int index){return index;}
                public View getView(int index,View old,ViewGroup parent){
                    if(controls==1 && index==(chat?0:getCount()-1)){
                        LinearLayout row=a.row();
                        if(more)row.addView(a.link("이전 기록",INK,()->{
                            if(busy||items.length()==0)return;
                            pages.add(before);before=items.optJSONObject(chat?0:items.length()-1).optString("id");
                            filter.setText("");load();
                        }),a.fill());
                        if(!before.isEmpty()){
                            row.addView(a.link("다음 기록",INK,()->{
                                if(busy)return;before=pages.isEmpty()?"":pages.remove(pages.size()-1);filter.setText("");load();
                            }),a.fill());
                            row.addView(a.link("최신 보기",INK,()->{before="";showLatest=true;pages.clear();filter.setText("");load();}),a.fill());
                        }
                        return row;
                    }
                    if(visible.isEmpty()){TextView empty=a.txt(!query.isEmpty()||!chat&&postCategory!=0?"이 페이지에 일치하는 결과가 없어요."
                        :chat?"첫 대화를 시작해 보세요.":"첫 글을 남겨 보세요.",14,GRAY,false);a.pad(empty,4,16);return empty;}
                    JSONObject item=visible.get(index-(chat?controls:0));
                    return chat?bubble(item):post(item);
                }
            });
            int alertIndex=-1;
            if(chat&&!alertMessage.isEmpty()&&!visible.isEmpty()){
                for(int i=0;i<visible.size();i++)if(alertMessage.equals(visible.get(i).optString("id"))){alertIndex=i+controls;break;}
                alertMessage="";
            }
            if(alertIndex>=0)list.setSelectionFromTop(alertIndex,a.dp(8));
            else if(end)list.setSelection(list.getCount()-1);
            else if(query.isEmpty() && last>0)list.setSelectionFromTop(Math.min(last,list.getCount()-1),offset);
            if(chat){ui.removeCallbacks(readLatest);ui.postDelayed(readLatest,350);}
        }
        private View bubble(JSONObject message){
            String author=message.optString("authorId");
            boolean mine=author.equals(user.id),deleted=message.optBoolean("deleted");
            LinearLayout frame=a.row();
            frame.setGravity(Gravity.TOP);
            frame.setPadding(a.dp(mine?40:0),a.dp(6),a.dp(mine?0:32),a.dp(6));
            if(!mine){addAvatar(frame,person(club,author),34,true);a.gap(frame,8);}
            LinearLayout row=a.col();row.setGravity(mine?Gravity.END:Gravity.START);
            frame.addView(row,a.fill());
            if(!mine){row.addView(a.txt(name(club,author),12,GRAY,true));a.gap(row,4);}
            String body=deleted?"삭제된 메시지":message.optString("body");
            if(body.isEmpty()&&message.has("stickerId"))body="이모티콘";
            LinearLayout content=a.col();a.pad(content,12,9);content.setBackground(a.chatBubble(mine));
            String replyId=message.optString("replyToMessageId");
            if(!replyId.isEmpty()) {
                JSONObject origin=message.optJSONObject("replyPreview");
                if (origin==null) {
                    for (JSONObject candidate:MainActivity.rows(items)) {
                        if (candidate.optString("id").equals(replyId)) { origin=candidate; break; }
                    }
                }
                if (origin==null) a.addChatQuote(content,"","원문을 볼 수 없어요.",mine);
                else if (origin.optBoolean("deleted")) a.addChatQuote(content,"","삭제된 메시지예요.",mine);
                else {
                    String by=origin.optString("authorId");
                    String original=origin.optString("text",origin.optString("body"));
                    if (original.isEmpty() && origin.has("stickerId")) original="이모티콘";
                    a.addChatQuote(content,by.equals(user.id)?"나":name(club,by),original,mine);
                }
            }
            JSONObject toolReference=deleted?null:message.optJSONObject("entity");
            String toolTitle=tools.title(toolReference);
            if(toolTitle.isEmpty())content.addView(a.txt(body,15,INK,false));
            else {
                content.addView(a.limit(a.txt(toolTitle,15,INK,true),3),WRAP,WRAP);
                content.addView(a.link("열기",TEAL,()->tools.open(toolReference)),WRAP,WRAP);
            }
            row.addView(content,WRAP,WRAP);
            a.gap(row,3);
            row.addView(a.txt(stamp(message),11,GRAY,false),WRAP,WRAP);
            if(!deleted){
                Runnable replyAction=()->{
                    replyTo=message.optString("id");
                    reply.setText("답장 취소 ×   "+name(club,author)+" · "+message.optString("body"));
                    a.limit(reply,2);
                    reply.setVisibility(View.VISIBLE);
                    focus(input);
                };
                String moreAction=mine?"삭제":"신고";
                Runnable manage=()->{
                    if(mine) confirm("메시지를 삭제할까요?","삭제",
                            ()->command(group,"delete-message",object("activityId",activity,"id",message.optString("id")),this::load));
                    else report(message,"MESSAGE");
                };
                Runnable options=()->new AlertDialog.Builder(a)
                        .setItems(writable?new String[]{"답장",moreAction}:new String[]{moreAction},(d,i)->{
                            if(writable && i==0)replyAction.run();else manage.run();
                        }).show();
                a.tappable(content,options);
                if(writable)gestures.offerSwipeReply(content,replyAction);
            }
            return frame;
        }
        private View post(JSONObject post){
            LinearLayout row=a.col();a.pad(row,1,12);
            int kind=Arrays.asList(postCodes).indexOf(post.optString("category"));
            if(kind>0)row.addView(a.badge(postTypes[kind],kind==1?RED:GRAY,kind==1?BLUSH:LIGHT),WRAP,WRAP);
            a.gap(row,5);row.addView(a.txt(post.optString("title"),17,INK,true));a.gap(row,8);
            LinearLayout head=a.row();
            addAvatar(head,person(club,post.optString("authorId")),32,false);
            a.gap(head,8);
            head.addView(a.txt(name(club,post.optString("authorId"))+" · "+stamp(post),12,GRAY,true),a.fill());
            if(!post.optBoolean("deleted")&&!post.optString("authorId").equals(user.id))head.addView(a.link("신고",GRAY,()->report(post,"POST")));
            row.addView(head,MATCH,WRAP);a.gap(row,6);
            String text=post.optString("body");
            TextView message=a.txt(text,14,INK,false);row.addView(message,MATCH,WRAP);
            if(text.length()>140||text.split("\n",5).length>4){
                final boolean[] expanded={false};a.limit(message,4);
                TextView disclosure=a.link("본문 펼치기",TEAL,()->{});row.addView(disclosure,WRAP,WRAP);
                disclosure.setOnClickListener(v->{expanded[0]=!expanded[0];message.setMaxLines(expanded[0]?Integer.MAX_VALUE:4);
                    disclosure.setText(expanded[0]?"본문 접기":"본문 펼치기");});
            }
            for(JSONObject rating:MainActivity.rows(post.optJSONArray("placeRatings")))note(row,rating.optString("placeName")+"  ★ "+rating.optInt("rating"));
            if(post.optInt("photoCount")>0){
                JSONObject preview=post.optJSONObject("previewPhoto");
                if(preview!=null) {
                    ImageView thumbnail=addCover(row,preview.optString("url"),"첨부 사진 미리보기");
                    if(thumbnail!=null) a.tappable(thumbnail,()->photos(post));
                }
                row.addView(a.link("사진 "+post.optInt("photoCount")+"장 보기",TEAL,()->photos(post)));
            }
            if(!post.optBoolean("deleted")){
                LinearLayout buttons=a.row();
                JSONArray likes=post.optJSONArray("likes");
                boolean liked=MainActivity.has(likes,user.id);
                if(canWriteBoard())buttons.addView(a.link((liked?"♥ ":"♡ ")+(likes==null?0:likes.length()),liked?RED:GRAY,
                    ()->command(group,"like",object("postId",post.optString("id"),"selected",!liked,"activityId",post.optString("activityId")),this::load)));
                buttons.addView(a.link("댓글 "+MainActivity.rows(post.optJSONArray("comments")).size(),INK,()->comments(post)));row.addView(buttons,MATCH,WRAP);
            }
            a.line(row);return row;
        }
        private void comments(JSONObject item) {
            SharedRooms.this.comments(club,group,item,"comment",this::load,canWriteBoard());
        }
        private void photos(JSONObject post) {
            run(() -> (JSONArray) user.request(RPC + "board_photos", object("p_group_id", group, "p_post_id", post.optString("id"))),
                rows -> showPhotos("첨부 사진", rows, null), SharedRooms.this::error);
        }
        private void focus(EditText field){
            field.requestFocus();
            field.post(()->a.getSystemService(android.view.inputmethod.InputMethodManager.class)
                    .showSoftInput(field,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT));
        }
        private void send(){
            if(!writable)return;
            String text=input.getText().toString().trim();
            if(text.isEmpty()){input.setError("메시지를 입력해 주세요.");return;}
            JSONObject data=object("id",key(),"body",text,"activityId",activity);
            if(!replyTo.isEmpty())put(data,"replyTo",replyTo);
            command(group,"send",data,()->{
                if(input.getText().toString().trim().equals(text))input.setText("");
                reply.performClick();filter.setText("");before="";showLatest=true;pages.clear();load();
            });
        }
        private void compose(){
            if(club==null||!canWriteBoard())return;
            LinearLayout fields=form();EditText title=field(fields,"제목",180),body=field(fields,"내용",12000);
            body.setSingleLine(false);body.setMinLines(4);body.setMaxLines(8);body.setGravity(Gravity.TOP);
            boolean notice=user.id.equals(club.optString("ownerId"))||event!=null&&user.id.equals(event.optString("leadId"));
            String[] labels=notice?new String[]{"이야기","질문","후기","공지"}:new String[]{"이야기","질문","후기"};
            String[] categories={"FREE","QUESTION","REVIEW","NOTICE"};
            Spinner category=new Spinner(a);
            category.setContentDescription("게시글 분류");
            category.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_spinner_dropdown_item,labels));
            category.setSelection(activity.isEmpty()?0:2);fields.addView(category,MATCH,a.dp(44));a.gap(fields,8);
            String[] attachment={null};
            TextView choose=a.btn("사진 추가",false,()->{});fields.addView(choose,MATCH,WRAP);
            choose.setOnClickListener(v->{
                if(attachment[0]!=null){attachment[0]=null;choose.setText("사진 추가");return;}
                chooseImage(uri -> {
                    choose.setText("사진 준비 중…");choose.setEnabled(false);
                    run(()->encodePhoto(uri),data->{attachment[0]=data;choose.setEnabled(true);choose.setText("첨부 사진 빼기");},
                        err->{choose.setEnabled(true);choose.setText("사진 추가");a.toast("5MB 이하의 JPG·PNG·WebP 사진을 선택해 주세요.");});
                });
            });
            AlertDialog edit=editor("글쓰기","게시하기",fields,dialog->{
                if(!choose.isEnabled()){a.toast("사진을 준비하고 있어요.");return;}
                if(title.length()==0||body.length()==0){a.toast("제목과 내용을 입력해 주세요.");return;}
                if(!canWriteBoard()){a.toast("지금은 게시글을 등록할 수 없어요.");return;}
                String selected=categories[category.getSelectedItemPosition()];
                JSONObject data=object("id",key(),"title",title.getText().toString().trim(),"body",body.getText().toString().trim(),"category",selected,"activityId",activity);
                if(attachment[0]!=null) put(data,"attachments",new JSONArray().put(object("id",key(),"url",attachment[0],"caption",title.getText().toString())));
                command(group,"post",data,()->{dialog.dismiss();before="";pages.clear();load();});
            });
            edit.setOnDismissListener(d->{picked=null;attachment[0]=null;});
        }
    }
}
