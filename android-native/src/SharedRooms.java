package kr.moimin.android;

import android.app.AlertDialog;
import android.content.*;
import android.content.res.ColorStateList;
import android.graphics.*;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.text.*;
import android.util.LruCache;
import android.view.*;
import android.view.accessibility.AccessibilityNodeInfo;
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
    private final ExecutorService knowledgeRequests=Executors.newSingleThreadExecutor();
    private final ExecutorService events=Executors.newSingleThreadExecutor();
    private final ExecutorService images=new ThreadPoolExecutor(2,2,0,TimeUnit.MILLISECONDS,new ArrayBlockingQueue<>(24));
    private final LruCache<String,Bitmap> avatarPhotos=new LruCache<>(32);
    private volatile int streamEpoch, screen;
    private volatile HttpURLConnection stream;
    private volatile boolean visible;
    private String gid="", aid="", route="";
    private Runnable refresh;
    private boolean busy, writing;
    private LinearLayout writeProgress, editorFields;
    private AlertDialog activeEditor;
    private TextView pendingButton;
    private CharSequence pendingButtonLabel;
    private int homeKind, mineKind, mineSort, inboxKind;
    private boolean pastSchedule, pastCalendar, unreadAlertsOnly;
    private boolean homeExpanded;
    private String homeRecruitRegion="",homeRecruitTopic="";
    private int oneOffView;
    private String nextAlertMessage="",nextKnowledgePost="";
    private String nextReviewRoute="",nextReviewPlace="";
    private JSONObject nextPushNotice;
    private String discoveryRegion="", discoveryTopic="";
    private static final int PICK_ATTACHMENT=4277, PICK_RECEIPT_CAMERA=4278;
    private Consumer<Uri> picked;
    private Uri receiptCapture;
    private AlertDialog albumVideoViewer;
    private boolean scheduled;
    private final Runnable invalidate=()->{ scheduled=false; if(visible && refresh!=null) refresh.run(); };
    private interface Work<T> { T call() throws Exception; }
    SharedRooms(MainActivity activity,NativeAccount.Session session,Community community){
        a=activity; user=session; gestures=community;
    }
    void applyArea(String area){homeRecruitRegion=discoveryRegion=area;}

    void start(){
        visible=true;
        int epoch=++streamEpoch;
        events.execute(()->listen(epoch));
        if(epoch>1)changed();
    }
    void stop(){
        visible=false;streamEpoch++;scheduled=false;ui.removeCallbacks(invalidate);
        if(albumVideoViewer!=null){albumVideoViewer.dismiss();albumVideoViewer=null;}
        HttpURLConnection old=stream;
        if(old!=null) old.disconnect();
    }
    void destroy(){stop();screen++;clearWriteFeedback();requests.shutdownNow();knowledgeRequests.shutdownNow();images.shutdownNow();events.shutdownNow();avatarPhotos.evictAll();ui.removeCallbacksAndMessages(null);}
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
                        if("connected".equals(event.optString("kind")))continue;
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
    private void beginWriting(String label){
        writing=true;
        writeProgress=NativeUi.loadingRow(a,label);
        if(activeEditor!=null&&activeEditor.isShowing()){
            pendingButton=activeEditor.getButton(AlertDialog.BUTTON_POSITIVE);
            if(pendingButton!=null){
                pendingButtonLabel=pendingButton.getText();
                pendingButton.setEnabled(false);pendingButton.setText("처리 중…");
            }
            editorFields.addView(writeProgress,MATCH,WRAP);
        }else if(a.header!=null&&a.header.getParent() instanceof LinearLayout){
            LinearLayout root=(LinearLayout)a.header.getParent();
            root.addView(writeProgress,Math.min(root.indexOfChild(a.header)+2,root.getChildCount()),new LinearLayout.LayoutParams(MATCH,WRAP));
        }
    }
    private void clearWriteFeedback(){
        if(writeProgress!=null&&writeProgress.getParent() instanceof ViewGroup)
            ((ViewGroup)writeProgress.getParent()).removeView(writeProgress);
        if(pendingButton!=null){pendingButton.setText(pendingButtonLabel);pendingButton.setEnabled(true);}
        writeProgress=null;pendingButton=null;pendingButtonLabel=null;
    }
    private void finishWriting(){writing=false;clearWriteFeedback();}
    private <T> void requestWithFeedback(String label,Work<T> task,Consumer<T> success,Consumer<Exception> failure){
        if(writing)return;
        beginWriting(label);
        run(task,data->{finishWriting();success.accept(data);},ex->{finishWriting();failure.accept(ex);});
    }
    private void write(String path,JSONObject body,Runnable done){
        write(path,body,done,()->{});
    }
    private void write(String path,JSONObject body,Runnable done,Runnable failed){
        if(writing){failed.run();return;}
        beginWriting("처리 중…");
        run(()->(JSONObject)user.request(path,body), result->{
            finishWriting();
            if(!result.optBoolean("ok")){a.toast("저장 결과를 확인할 수 없어요.");failed.run();return;}
            done.run();
        }, e->{finishWriting();failed.run();error(e);});
    }
    private void command(String group,String action,JSONObject data,Runnable done){
        write(RPC+"group_command",object("p_group_id",group,"p_action",action,"p_data",data),done);
    }
    private SharedRoomTools sharedTools(String group,String activity) {
        return new SharedRoomTools(a,user.id,group,activity,(action,data,saved,failed) ->
            write(RPC+"workspace_command",object("p_group_id",group,"p_action",action,"p_data",data),
                ()->{saved.run();changed();},failed),new SharedRoomTools.PhotoAccess(){
                    @Override public void choose(Runnable preparing,Consumer<String> selected,Runnable failed){
                        chooseImage(uri->{preparing.run();run(()->encodePhoto(uri),selected,ex->failed.run());});
                    }
                    @Override public void display(ImageView view,String path,BooleanSupplier open){
                        if(!PHOTO_PATH.matcher(path).matches())return;
                        view.setTag(ImageView.ScaleType.CENTER_CROP);
                        view.setScaleType(ImageView.ScaleType.CENTER);
                        view.setImageDrawable(a.iconDraw("image",GRAY,22));
                        loadVisiblePhoto(view,path,800,open,true);
                    }
                });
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
        NativeDialogs.builder(a).setTitle("신고 사유").setItems(REASONS,(d,i)->
            write("/api/reports",object("groupId",group,"targetType",kind,"targetId",target,"reason",REASONS[i]),()->a.toast("신고를 접수했어요."))).show();
    }
    private void confirm(String title,String button,Runnable yes){
        NativeDialogs.builder(a).setTitle(title).setNegativeButton("취소",null).setPositiveButton(button,(d,i)->yes.run()).show();
    }
    private void note(LinearLayout page,String value){
        TextView t=a.txt(value,14,GRAY,false);a.pad(t,0,12);page.addView(t,MATCH,WRAP);
    }
    private void loading(LinearLayout page,String message){
        page.addView(NativeUi.loadingRow(a,message),MATCH,WRAP);
    }
    private void retry(LinearLayout page,Exception e,boolean[] loaded){
        error(e);
        int status=e instanceof NativeAccount.Failure?((NativeAccount.Failure)e).status:0;
        if(loaded[0]&&status!=401&&status!=403&&status!=404)return;
        loaded[0]=false;page.removeAllViews();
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
        clearWriteFeedback();activeEditor=null;editorFields=null;
        route=parts[0];gid=parts.length>1?parts[1]:"";aid=parts.length>2?parts[2]:"";
        if(!nextReviewRoute.equals(route+":"+gid+(aid.isEmpty()?"":":"+aid))){nextReviewRoute="";nextReviewPlace="";}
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
        if(route.equals("shared-discovery-ai")){openDiscoveryAi();return true;}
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
        loading(page,gid.isEmpty()?"모임과 약속을 불러오는 중…":"모임 정보를 불러오는 중…");
        final boolean[] loaded={false};
        final String group=gid, screenRoute=route;
        refresh=()->{
            if(busy){changed();return;}
            busy=true;
            run(()->{
                JSONArray list=groups(group);
                boolean needEvents=screenRoute.equals("home")||screenRoute.equals("mine")||screenRoute.equals("shared-calendar")||screenRoute.equals("shared-oneoffs")||(!group.isEmpty() && joined(list.optJSONObject(0)));
                return object("groups",list,"workspace",needEvents?workspace(group,""):object());
            },data->{
                busy=false;loaded[0]=true;page.removeAllViews();
                JSONObject feed=MainActivity.obj(data,"workspace");
                List<JSONObject> clubs=MainActivity.rows(data.optJSONArray("groups"));
                List<JSONObject> appointments=MainActivity.rows(feed.optJSONArray("activities"));
                if(screenRoute.equals("home")) renderHome(page,clubs,appointments);
                else if(screenRoute.equals("mine")) renderMine(page,clubs,appointments);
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
            },ex->{busy=false;retry(page,ex,loaded);});
        };
        refresh.run();return true;
    }
    private static int kindIndex(JSONObject group) {
        if(group==null)return 3;
        String kind=group.optString("kind");
        return kind.equals("FAMILY")?1:kind.equals("FRIENDS")?2:3;
    }
    private static final String[] KIND_FILTERS={"전체","가족","친구","취미·여행"};
    private static final String[] HOME_KINDS={"전체","가족","친구","모임","개인","일회성"};
    private static final int[] HOME_KIND_FILL={0,0xfff2e8e3,0xffe9edf5,0xffe9eee9,0xffede8f1,0xfff4eddb};
    private static final int[] HOME_KIND_INK={0,0xff724435,0xff40577a,0xff36584c,0xff594366,0xff664e25};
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
        LinearLayout row=a.row();row.setPadding(a.dp(16),0,a.dp(16),a.dp(5));
        for(int i=0;i<labels.length;i++){
            if(i>0)a.gap(row,8);
            LinearLayout cell=a.col();
            TextView label=a.txt(labels[i],14,i==selected?INK:GRAY,i==selected);
            label.setGravity(Gravity.CENTER);a.limit(label,2);
            int labelHeight=a.dp(42);
            if(a.getResources().getConfiguration().fontScale>1.15f)labelHeight=Math.max(labelHeight,label.getLineHeight()*2+a.dp(4));
            cell.addView(label,MATCH,labelHeight);
            View indicator=new View(a);indicator.setBackground(a.bg(i==selected?INK:Color.TRANSPARENT,2));
            LinearLayout.LayoutParams underline=a.lp(MATCH,a.dp(2));
            underline.leftMargin=a.dp(4);underline.rightMargin=a.dp(4);
            cell.addView(indicator,underline);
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
        String date=item.optString("date"),time=item.optString("startTime"),place=item.optString("meetingPoint");
        String detail=(status.isEmpty()?"":status+" · ")+(date.isEmpty()?"날짜 미정":displayDay(date))+(time.isEmpty()?"":" "+time);
        if(!place.isEmpty())detail+="\n"+place;
        if(club!=null)detail=KIND_FILTERS[kindIndex(club)]+" · "+club.optString("name")+"\n"+detail;
        photoOption(page,item.optString("cover"),"calendardays",item.optString("title"),detail,()->a.go("shared-activity:"+group+":"+id));
    }
    private static int homeKind(JSONObject club) {
        if (isStandalone(club)) return club.optJSONObject("temporaryRoom") == null ? 4 : 5;
        return kindIndex(club);
    }
    private void homeAppointmentRow(LinearLayout parent,JSONObject item,JSONObject club) {
        LinearLayout button=a.row();button.setMinimumHeight(a.dp(64));a.pad(button,0,8);
        LinearLayout day=a.col();day.setGravity(Gravity.CENTER);day.setBackground(a.bg(PAPER,9));
        day.setMinimumHeight(a.dp(44));a.pad(day,3,4);
        String raw=item.optString("date");
        if(raw.isEmpty())day.addView(a.icon("calendardays",20,GRAY));
        else try {
            LocalDate start=LocalDate.parse(raw),today=MainActivity.today();
            String end=item.optString("endDate",raw);
            if(!start.isAfter(today)&&(raw.equals(today.toString())||end.compareTo(today.toString())>=0))day.addView(a.txt("오늘",14,INK,true),WRAP,WRAP);
            else {
                day.addView(a.txt(start.getMonthValue()+"월",11,GRAY,false),WRAP,WRAP);
                day.addView(a.txt(Integer.toString(start.getDayOfMonth()),15,INK,true),WRAP,WRAP);
            }
        } catch(DateTimeException invalid) { day.addView(a.icon("calendardays",20,GRAY)); }
        int dateWidth=a.getResources().getConfiguration().fontScale>1.2f?52:44;
        button.addView(day,a.dp(dateWidth),WRAP);a.gap(button,8);
        LinearLayout copy=a.col(),tags=a.row();
        int kind=homeKind(club);
        TextView badge=a.txt(HOME_KINDS[kind],12,HOME_KIND_INK[kind],true);
        badge.setBackground(a.bg(HOME_KIND_FILL[kind],4));a.pad(badge,6,1);tags.addView(badge);a.gap(tags,8);
        String own=MainActivity.obj(item,"participants").optString(user.id);
        String status=own.equals("JOINED")?"참석":own.equals("MAYBE")?"참석 미정":user.id.equals(item.optString("leadId"))?"내가 잡은 약속":"응답 전";
        tags.addView(a.limit(a.txt(status,12,GRAY,false),2),a.fill());
        copy.addView(tags,MATCH,WRAP);a.gap(copy,2);
        copy.addView(a.limit(a.txt(item.optString("title"),15,INK,true),2),MATCH,WRAP);
        String endDate=item.optString("endDate"),startTime=item.optString("startTime");
        String datePattern="M/d(E)";
        String date=raw.isEmpty()?"날짜 미정":displayDay(raw,datePattern)+(endDate.isEmpty()||raw.equals(endDate)?"":" ~ "+displayDay(endDate,datePattern));
        String context=isStandalone(club)?"":club.optString("name")+" · ";
        a.gap(copy,3);copy.addView(a.limit(a.txt(context+date+(startTime.isEmpty()?"":"\u00a0·\u00a0"+startTime),12,GRAY,false),2),MATCH,WRAP);
        button.addView(copy,a.fill());a.gap(button,8);button.addView(a.icon("chevronright",17,GRAY));
        a.tappable(button,()->a.go("shared-activity:"+club.optString("id")+":"+item.optString("id")));
        parent.addView(button,MATCH,WRAP);
    }
    private void renderHome(LinearLayout page,List<JSONObject> clubs,List<JSONObject> appointments) {
        page.removeAllViews();a.gap(page,12);
        LinearLayout card=a.col();card.setBackground(a.border(WHITE,14));card.setPadding(a.dp(12),a.dp(8),a.dp(12),a.dp(8));
        LinearLayout heading=a.row();heading.addView(a.txt("내 약속",18,INK,true),a.fill());
        TextView calendar=a.link("캘린더",INK,()->a.go("shared-calendar"));a.withIcon(calendar,"calendardays",INK,16);
        heading.addView(calendar);card.addView(heading,MATCH,WRAP);a.gap(card,4);
        int columns=a.getResources().getConfiguration().screenWidthDp<=355
            ||a.getResources().getConfiguration().fontScale>1.15f?3:HOME_KINDS.length;
        for(int start=0;start<HOME_KINDS.length;start+=columns){
            if(start>0)a.gap(card,4);
            LinearLayout filters=a.row();
            for(int index=start;index<start+columns;index++){
                if(index>start)a.gap(filters,4);
                final int kind=index;boolean active=homeKind==kind;
                TextView filter=a.limit(a.txt(HOME_KINDS[kind],12,active?WHITE:INK,true),2);
                filter.setGravity(Gravity.CENTER);filter.setMinHeight(a.dp(44));filter.setSelected(active);filter.setBackground(a.bg(active?INK:LIGHT,9));
                a.tappable(filter,()->{homeKind=kind;homeExpanded=false;renderHome(page,clubs,appointments);});filters.addView(filter,a.fill());
            }
            card.addView(filters,MATCH,WRAP);
        }
        a.gap(card,4);
        Map<String,JSONObject> groups=byId(clubs);
        List<JSONObject> upcoming=new ArrayList<>();
        for(JSONObject item:orderedAppointments(appointments,false)){
            JSONObject group=groups.get(item.optString("groupId"));
            if (group == null || "TRASH".equals(MainActivity.obj(group,"temporaryRoom").optString("disposition"))) continue;
            if(homeKind!=0&&homeKind(group)!=homeKind)continue;
            if("DECLINED".equals(MainActivity.obj(item,"participants").optString(user.id)))continue;
            upcoming.add(item);
        }
        for(int index=0;index<Math.min(upcoming.size(),homeExpanded?upcoming.size():3);index++){
            if(index>0)a.line(card);
            JSONObject item=upcoming.get(index);homeAppointmentRow(card,item,groups.get(item.optString("groupId")));
        }
        if(upcoming.isEmpty()){
            TextView empty=a.txt(homeKind==0?"다가오는 약속이나 날짜 미정인 약속이 없어요.":"표시할 "+HOME_KINDS[homeKind]+" 약속이 없어요.",14,GRAY,false);
            a.pad(empty,0,12);card.addView(empty,MATCH,WRAP);
        }
        if(upcoming.size()>3){
            a.line(card);card.addView(a.link(homeExpanded?"약속 목록 접기":"약속 "+upcoming.size()+"개 모두 보기",INK,()->{homeExpanded=!homeExpanded;renderHome(page,clubs,appointments);}),MATCH,WRAP);
        }
        a.line(card);
        TextView oneOff=a.link("일회성 약속 만들기",INK,this::createOneOff);a.withIcon(oneOff,"plus",INK,16);
        oneOff.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);card.addView(oneOff,MATCH,WRAP);
        page.addView(card,MATCH,WRAP);a.gap(page,16);
        LinearLayout actions=a.row();
        TextView make=a.btn("모임 만들기",true,this::createGroup);a.withIcon(make,"plus",WHITE,16);make.setTextSize(14);
        make.setMinHeight(a.dp(48));
        actions.addView(make,new LinearLayout.LayoutParams(0,WRAP,1.5f));a.gap(actions,8);
        TextView find=a.btn("모임 찾기",false,()->a.go("find"));find.setTextSize(14);
        find.setMinHeight(a.dp(48));
        a.withTrailingIcon(find,"arrowright",INK,16);
        actions.addView(find,a.fill());page.addView(actions,MATCH,WRAP);a.gap(page,16);
        renderHomeRecruiting(page,clubs,appointments);
        a.line(page);a.section(page,"가입한 모임","모임 찾기",()->a.go("find"));
        int joinedCount=0;
        for(JSONObject group:clubs)if(joined(group) && !isStandalone(group)){
            if(joinedCount++==3)break;
            groupRow(page,group,KIND_FILTERS[kindIndex(group)]+" · ");
        }
        if(joinedCount==0)note(page,"가입한 모임이 없어요.");
        if(joinedCount>3)page.addView(a.link("내 모임 모두 보기",RED,()->a.go("mine")),MATCH,WRAP);
        a.gap(page,12);
        page.addView(a.btn("일회성 모임",false,()->a.go("shared-oneoffs")),MATCH,WRAP);
    }
    private void renderHomeRecruiting(LinearLayout page,List<JSONObject> clubs,List<JSONObject> appointments) {
        List<JSONObject> recruiting=new ArrayList<>();
        for(JSONObject club:clubs) {
            if(!club.optBoolean("published")||club.optBoolean("archived")||isStandalone(club)||joined(club)
                    ||!"OPEN".equals(MainActivity.obj(club,"discovery").optString("recruitment"))) continue;
            if(!NativeAreas.matches(club,homeRecruitRegion))continue;
            if(!homeRecruitTopic.isEmpty()&&!MainActivity.has(MainActivity.obj(club,"discovery").optJSONArray("topics"),homeRecruitTopic))continue;
            recruiting.add(club);
        }
        a.line(page);
        Runnable explore=()->{discoveryRegion=homeRecruitRegion;discoveryTopic=homeRecruitTopic;a.go("find");};
        a.section(page,"공개 모임 추천","모임 찾기",explore);
        TextView region=a.btn((homeRecruitRegion.isEmpty()?"전체 지역":homeRecruitRegion)+"  ▾",false,()->{
            a.showRegionChoices(clubs,"공개 모임 지역",area->{
                homeRecruitRegion=area;renderHome(page,clubs,appointments);
            });
        });
        region.setTextSize(13);a.withIcon(region,"mappin",INK,15);page.addView(region,WRAP,WRAP);
        a.gap(page,8);
        discoveryShortcuts(page,homeRecruitTopic,
            ()->selectDiscoveryTopic(id->{homeRecruitTopic=id;renderHome(page,clubs,appointments);}),
            id->{homeRecruitTopic=homeRecruitTopic.equals(id)?"":id;renderHome(page,clubs,appointments);});
        Map<String,PublicEvent> nextByClub=new HashMap<>();List<PublicEvent> events=new ArrayList<>();LocalDate today=MainActivity.today();
        for(JSONObject club:recruiting){
            List<PublicEvent> upcoming=publicDiscoveryEvents(club,today);
            if(!upcoming.isEmpty()){nextByClub.put(club.optString("id"),upcoming.get(0));events.addAll(upcoming);}
        }
        recruiting.sort(Comparator.comparing(club->{PublicEvent next=nextByClub.get(club.optString("id"));return next==null?"9999-12-31":next.timeKey();}));
        events.sort(Comparator.comparing(PublicEvent::timeKey));
        for(int i=0;i<Math.min(3,recruiting.size());i++){
            JSONObject club=recruiting.get(i);homeDiscoveryRow(page,club,nextByClub.get(club.optString("id")));
        }
        if(recruiting.isEmpty())note(page,"이 지역과 관심사에 모집 중인 공개 모임이 없어요.");
        if(!events.isEmpty()){
            a.gap(page,8);a.section(page,"다가오는 번개·정모",null,null);
            LinearLayout upcoming=a.col();upcoming.setBackground(a.border(WHITE,10));a.pad(upcoming,10,0);
            showPublicEvents(upcoming,events,1,null);page.addView(upcoming,MATCH,WRAP);
        }
        a.gap(page,12);page.addView(a.btn("현재 조건의 모임 더 보기",true,explore),MATCH,WRAP);
        a.gap(page,20);
    }
    private void homeDiscoveryRow(LinearLayout page,JSONObject club,PublicEvent next){
        LinearLayout row=a.row();a.pad(row,0,12);row.addView(discoveryPhoto(club,56),a.dp(56),a.dp(56));a.gap(row,12);
        LinearLayout copy=a.col();copy.addView(a.limit(a.txt(discoveryName(club),15,INK,true),2),MATCH,WRAP);a.gap(copy,4);
        copy.addView(a.limit(a.txt(discoveryMeta(club),12,GRAY,false),1),MATCH,WRAP);
        if(next!=null){
            TextView schedule=a.limit(a.txt(publicEventWhen(next)+" · "+next.activity.optString("title"),11,GRAY,false),1);
            a.withIcon(schedule,"calendardays",GRAY,12);a.gap(copy,4);copy.addView(schedule,MATCH,WRAP);
        }
        row.addView(copy,a.fill());a.gap(row,8);
        TextView status=a.txt(discoveryJoinLabel(club),11,GRAY,false);status.setMaxWidth(a.dp(72));status.setGravity(Gravity.END|Gravity.CENTER_VERTICAL);
        row.addView(status,WRAP,WRAP);
        a.tappable(row,()->a.go("shared-group:"+club.optString("id")));page.addView(row,MATCH,WRAP);a.line(page);
    }
    private void groupRow(LinearLayout page,JSONObject club,String prefix) {
        photoOption(page,club.optString("cover"),"users",club.optString("name"),prefix+groupCaption(club),
            ()->a.go("shared-group:"+club.optString("id")));
    }
    private static final String[] DIRECTORY_FILTERS={"전체","가족","친구","취미","가이드"};
    private static final String[] DIRECTORY_SECTIONS={"전체","가족","친구","취미·지역","가이드","기타"};
    private static final String[] DIRECTORY_SORTS={"종류별","다음 약속순","안 읽은 순","이름순"};
    private static int directoryKind(JSONObject club) {
        switch(club.optString("kind")) {
            case "FAMILY":return 1;
            case "FRIENDS":return 2;
            case "HOBBY":return 3;
            case "GUIDE":return 4;
            default:return 5;
        }
    }
    private void renderMine(LinearLayout page,List<JSONObject> clubs,List<JSONObject> appointments) {
        page.removeAllViews();a.gap(page,12);
        List<JSONObject> mine=new ArrayList<>();
        int[] counts=new int[DIRECTORY_SECTIONS.length];
        for(JSONObject club:clubs) {
            if(!joined(club)||isStandalone(club)||club.optBoolean("archived"))continue;
            mine.add(club);counts[0]++;counts[directoryKind(club)]++;
        }
        Map<String,JSONObject> next=new HashMap<>();
        Map<String,Integer> unread=new HashMap<>();
        for(JSONObject event:orderedAppointments(appointments,false)) {
            if(!event.optString("date").isEmpty())next.putIfAbsent(event.optString("groupId"),event);
        }
        for(JSONObject event:appointments)unread.merge(event.optString("groupId"),Math.max(0,event.optInt("unread")),Integer::sum);

        LinearLayout oneOff=a.col();oneOff.setBackground(a.border(WHITE,12));a.pad(oneOff,12,0);
        a.option(oneOff,"calendardays","회식·고객 미팅은 일회성으로","이번 만남만 준비하고, 끝나면 기록을 선택해요.",()->a.go("shared-oneoffs"));
        page.addView(oneOff,MATCH,WRAP);a.gap(page,16);
        LinearLayout filters=a.row();
        for(int i=0;i<DIRECTORY_FILTERS.length;i++) {
            if(i>0)a.gap(filters,4);
            final int kind=i;boolean active=mineKind==kind;
            TextView item=a.link(DIRECTORY_FILTERS[i]+" "+counts[i],active?WHITE:INK,()->{
                mineKind=kind;renderMine(page,clubs,appointments);
            });
            item.setTextSize(12);a.pad(item,2,7);a.limit(item,2);item.setSelected(active);
            item.setContentDescription(DIRECTORY_FILTERS[i]+" 모임 "+counts[i]+"개");
            item.setBackground(active?a.bg(INK,11):a.border(PAPER,11));filters.addView(item,a.fill());
        }
        page.addView(filters,MATCH,WRAP);a.gap(page,12);
        LinearLayout tools=a.row();
        addDirectoryShortcut(tools,"users","초대",()->NativeDialogs.builder(a).setTitle("초대와 가입")
            .setItems(new String[]{"가입 신청 관리","초대 링크로 들어가기"},(dialog,index)->{
                if(index==0)a.go("requests");else acceptOneOff();
            }).setNegativeButton("닫기",null).show());
        addDirectoryShortcut(tools,"calendardays","일정",()->a.go("shared-calendar"));
        addDirectoryShortcut(tools,"messagecircle","대화",()->a.go("chats"));
        TextView sort=a.btn(DIRECTORY_SORTS[mineSort],false,()->NativeDialogs.builder(a).setTitle("내 모임 정렬")
                .setSingleChoiceItems(DIRECTORY_SORTS,mineSort,(dialog,selected)->{
                    dialog.dismiss();mineSort=selected;renderMine(page,clubs,appointments);
                }).setNegativeButton("닫기",null).show());
        sort.setTextSize(13);a.withTrailingIcon(sort,"chevrondown",INK,14);
        a.gap(tools,8);tools.addView(sort,a.fill());
        page.addView(tools,MATCH,WRAP);a.gap(page,16);
        if(mineKind!=0)mine.removeIf(club->directoryKind(club)!=mineKind);
        Comparator<JSONObject> alphabetical=Comparator.comparing(club->club.optString("name"),java.text.Collator.getInstance(Locale.KOREAN));
        Comparator<JSONObject> byDate=Comparator.comparing((JSONObject club)->{
            JSONObject event=next.get(club.optString("id"));
            return event==null?"9999-99-99":event.optString("date")+"T"+event.optString("startTime","23:59");
        }).thenComparing(alphabetical);
        if(mineSort==0)mine.sort(Comparator.comparingInt(SharedRooms::directoryKind).thenComparing(byDate));
        else if(mineSort==1)mine.sort(byDate);
        else if(mineSort==2)mine.sort(Comparator.comparingInt((JSONObject club)->directoryUnread(club,unread)).reversed().thenComparing(byDate));
        else mine.sort(alphabetical);
        int lastKind=-1;
        for(JSONObject club:mine) {
            int kind=directoryKind(club);
            if(mineKind==0&&mineSort==0&&lastKind!=kind) {
                if(lastKind!=-1)a.gap(page,12);
                a.section(page,DIRECTORY_SECTIONS[kind]+"  "+counts[kind],null,null).setMinimumHeight(a.dp(36));lastKind=kind;
            }
            directoryRow(page,club,next.get(club.optString("id")),directoryUnread(club,unread));
            a.line(page);
        }
        if(mine.isEmpty())note(page,"이 분류에 가입한 모임이 없어요.");
        a.gap(page,16);page.addView(a.btn("모임 찾기",false,()->a.go("find")),MATCH,WRAP);
    }
    private void addDirectoryShortcut(LinearLayout parent,String iconName,String text,Runnable open) {
        LinearLayout button=a.col();button.setGravity(Gravity.CENTER);button.setMinimumHeight(a.dp(44));
        button.addView(a.icon(iconName,17,INK),a.dp(17),a.dp(17));a.gap(button,4);
        button.addView(a.txt(text,11,INK,true),WRAP,WRAP);a.tappable(button,open);
        parent.addView(button,a.dp(44),WRAP);
    }
    private static int directoryUnread(JSONObject club,Map<String,Integer> unread) {
        return Math.max(0,club.optInt("unread"))+unread.getOrDefault(club.optString("id"),0);
    }
    private void directoryRow(LinearLayout page,JSONObject club,JSONObject next,int unread) {
        LinearLayout row=a.row();row.setMinimumHeight(a.dp(88));a.pad(row,0,12);
        String path=club.optString("cover");boolean photo=PHOTO_PATH.matcher(path).matches();
        ImageView cover=photoView(ImageView.ScaleType.CENTER_CROP,10,null);
        if(photo)loadVisiblePhoto(cover,path,a.dp(64),()->true,false);
        else {cover.setScaleType(ImageView.ScaleType.CENTER);cover.setImageDrawable(a.iconDraw("users",GRAY,26));}
        row.addView(cover,a.dp(64),a.dp(64));a.gap(row,12);
        LinearLayout copy=a.col();
        String scope=DIRECTORY_SECTIONS[directoryKind(club)]+" · "+club.optString("region");
        copy.addView(a.limit(a.txt(scope,12,GRAY,false),1),MATCH,WRAP);a.gap(copy,4);
        copy.addView(a.limit(a.txt(club.optString("name"),16,INK,true),2),MATCH,WRAP);a.gap(copy,4);
        List<JSONObject> messages=MainActivity.rows(club.optJSONArray("messages"));
        JSONObject latest=messages.isEmpty()?null:messages.get(messages.size()-1);
        String preview=latest==null||latest.optBoolean("deleted")?"":singleLine(latest.optString("body"));
        if(!preview.isEmpty())preview=name(club,latest.optString("authorId"))+" · "+preview;
        else preview=singleLine(club.optString("introduction"));
        copy.addView(a.limit(a.txt(preview.isEmpty()?"아직 나눈 대화가 없어요.":preview,13,GRAY,false),1),MATCH,WRAP);
        if(next!=null) {
            TextView date=a.limit(a.txt(when(next)+" · "+next.optString("title"),12,GRAY,false),1);
            a.withIcon(date,"calendardays",GRAY,12);a.gap(copy,4);copy.addView(date,MATCH,WRAP);
        }
        row.addView(copy,a.fill());a.gap(row,8);
        if(unread>0) {
            TextView badge=a.badge(unread>99?"99+":String.valueOf(unread),WHITE,CORAL);
            badge.setContentDescription("안 읽은 대화 "+unread+"개");row.addView(badge,WRAP,WRAP);
        } else row.addView(a.icon("chevronright",17,GRAY));
        a.tappable(row,()->a.go("shared-group:"+club.optString("id")));page.addView(row,MATCH,WRAP);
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
        page.removeAllViews();a.gap(page,8);
        a.section(page,"모임 약속","약속 만들기",()->appointment(club,null));
        a.gap(page,4);
        filters(page,TIME_FILTERS,pastSchedule?1:0,index->{pastSchedule=index==1;renderSchedule(page,club,appointments);});
        a.gap(page,8);
        List<JSONObject> items=orderedAppointments(appointments,pastSchedule);
        if(items.isEmpty())note(page,pastSchedule?"지난 약속이 없어요.":"다가오는 약속이 없어요.");
        for(int i=0;i<items.size();i++){
            if(i>0)a.line(page);
            appointmentRow(page,items.get(i),null);
        }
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
        NativeDialogs.builder(a).setTitle(title).setMessage(body).setPositiveButton("닫기",null).show();
    }
    private String topicLabel(JSONObject club) {
        JSONArray ids=MainActivity.obj(club,"discovery").optJSONArray("topics");
        if(ids==null||ids.length()==0)return KIND_FILTERS[kindIndex(club)];
        JSONObject topic=a.find("topics",ids.optString(0));
        return topic==null?KIND_FILTERS[kindIndex(club)]:topic.optString("label");
    }
    private static final String[] DISCOVERY_TABS={"추천","전체 모임","번개·정모","새 모임"};
    private static final int DISCOVER=0, ALL_GROUPS=1, MEETUPS=2, NEW_GROUPS=3;
    private static final class PublicEvent {
        final JSONObject club,activity;
        final LocalDate day,end;
        PublicEvent(JSONObject club,JSONObject activity,LocalDate day,LocalDate end){
            this.club=club;this.activity=activity;this.day=day;this.end=end;
        }
        String time(){
            String value=activity.optString("startTime");
            return value.matches("([01]\\d|2[0-3]):[0-5]\\d")?value:"";
        }
        String timeKey(){String time=time();return day+"T"+(time.isEmpty()?"23:59:59":time);}
    }
    private static LocalDate publicDay(String value){
        if(value.length()!=10)return null;
        try{return LocalDate.parse(value);}catch(DateTimeException invalid){return null;}
    }
    private static Instant discoveryCreatedAt(JSONObject club,Instant now){
        try{
            Instant created=Instant.parse(club.optString("createdAt"));
            return created.isAfter(now)?Instant.MIN:created;
        }catch(DateTimeException invalid){return Instant.MIN;}
    }
    private static List<PublicEvent> publicDiscoveryEvents(JSONObject club,LocalDate today){
        List<PublicEvent> events=new ArrayList<>();
        for(JSONObject item:MainActivity.rows(club.optJSONArray("publicActivities"))){
            if(!"PLANNED".equals(item.optString("status"))||item.optString("id").isEmpty())continue;
            LocalDate day=publicDay(item.optString("date"));
            if(day==null)continue;
            LocalDate end=publicDay(item.optString("endDate"));
            if(end==null||end.isBefore(day))end=day;
            if(!end.isBefore(today))events.add(new PublicEvent(club,item,day,end));
        }
        events.sort(Comparator.comparing(PublicEvent::timeKey));
        return events;
    }
    private void discoveryTabs(LinearLayout parent,int selected,Consumer<Integer> choose){
        parent.removeAllViews();
        for(int i=0;i<DISCOVERY_TABS.length;i++){
            int tab=i;boolean active=tab==selected;
            LinearLayout cell=a.col();cell.setSelected(active);cell.setContentDescription(DISCOVERY_TABS[i]);
            TextView text=a.txt(DISCOVERY_TABS[i],13,active?INK:GRAY,active);text.setGravity(Gravity.CENTER);a.limit(text,2);
            text.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            int labelHeight=a.dp(42);
            if(a.getResources().getConfiguration().fontScale>1.15f)labelHeight=Math.max(labelHeight,text.getLineHeight()*2+a.dp(4));
            cell.addView(text,MATCH,labelHeight);
            View line=new View(a);line.setBackgroundColor(active?INK:LINE);cell.addView(line,MATCH,a.dp(active?2:1));
            a.tappable(cell,()->choose.accept(tab));parent.addView(cell,a.fill());
        }
    }
    private void openDiscovery() {
        LinearLayout body=a.screen("모임 찾기",false);
        a.header.addView(a.action("plus","모임 만들기",this::createGroup));
        a.header.addView(a.action("menu","메뉴",a::openMenu));
        LinearLayout controls=a.col();a.pad(controls,16,8);body.addView(controls,MATCH,WRAP);
        EditText query=a.input("모임이나 관심사를 검색", "", 100);
        query.setBackground(a.border(WHITE,12));a.pad(query,12,8);query.setMinHeight(a.dp(44));
        a.withIcon(query,"search",INK,18);query.setVisibility(View.GONE);
        LinearLayout options=a.row();controls.addView(options,MATCH,WRAP);
        controls.addView(query,MATCH,WRAP);a.gap(controls,8);
        LinearLayout ai=a.row();a.pad(ai,12,8);ai.setMinimumHeight(a.dp(44));ai.setBackground(a.border(WHITE,10));
        ai.addView(a.icon("sparkles",17,INK));a.gap(ai,8);ai.addView(a.txt("AI로 모임 찾기",14,INK,true),a.fill());
        ai.addView(a.icon("chevronright",16,GRAY));a.tappable(ai,()->a.go("shared-discovery-ai"));controls.addView(ai,MATCH,WRAP);
        LinearLayout tabs=a.row();a.gap(controls,6);controls.addView(tabs,MATCH,WRAP);
        final List<JSONObject> clubs=new ArrayList<>();
        LinearLayout page=a.scroll(body);
        final int[] limit={30}, selected={DISCOVER};
        final LocalDate[] selectedDay={null};
        final boolean[] loaded={false};
        TextView region=a.link("전체 지역",INK,()->{});
        a.limit(region,1);region.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);a.withIcon(region,"mappin",INK,16);
        View search=a.action("search","모임 검색",()->{});
        search.setOnClickListener(view->{
            boolean open=query.getVisibility()!=View.VISIBLE;
            query.setVisibility(open?View.VISIBLE:View.GONE);view.setContentDescription(open?"모임 검색 닫기":"모임 검색");
            if(open){
                query.requestFocus();query.post(()->{
                    android.view.inputmethod.InputMethodManager keyboard=a.getSystemService(android.view.inputmethod.InputMethodManager.class);
                    if(keyboard!=null)keyboard.showSoftInput(query,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
                });
            }
            else {query.setText("");a.dismissKeys();}
        });
        options.addView(region,a.fill());options.addView(search);
        Runnable render=new Runnable(){ public void run(){
            Consumer<Integer> switchTo=index->{selected[0]=index;limit[0]=30;run();if(page.getParent() instanceof ScrollView)((ScrollView)page.getParent()).scrollTo(0,0);};
            discoveryTabs(tabs,selected[0],switchTo);
            if(!loaded[0])return;
            page.removeAllViews();
            region.setText((discoveryRegion.isEmpty()?"전체 지역":discoveryRegion)+"  ▾");
            Runnable chooseTopic=()->selectDiscoveryTopic(id->{discoveryTopic=id;limit[0]=30;run();});
            if(selected[0]!=MEETUPS)discoveryShortcuts(page,discoveryTopic,chooseTopic,
                id->{discoveryTopic=discoveryTopic.equals(id)?"":id;limit[0]=30;run();});
            List<JSONObject> matches=new ArrayList<>();List<PublicEvent> events=new ArrayList<>();
            Map<String,PublicEvent> nextByClub=new HashMap<>();
            String terms=query.getText().toString();LocalDate today=MainActivity.today();Instant now=Instant.now();
            for(JSONObject club:clubs){
                JSONObject discovery=MainActivity.obj(club,"discovery");
                String area=groupCaption(club)+" "+discovery.optString("neighborhood");
                if(!NativeAreas.matches(club,discoveryRegion))continue;
                if(!discoveryTopic.isEmpty()&&!MainActivity.has(discovery.optJSONArray("topics"),discoveryTopic))continue;
                boolean groupMatch=containsWords(club.optString("name")+" "+club.optString("introduction")+" "+discovery.optString("welcome")+" "+area+" "+topicLabel(club),terms);
                List<PublicEvent> upcoming=publicDiscoveryEvents(club,today);
                upcoming.removeIf(event->!groupMatch&&!containsWords(event.activity.optString("title")+" "+event.activity.optString("description"),terms));
                if(!groupMatch&&upcoming.isEmpty())continue;
                matches.add(club);
                if(!upcoming.isEmpty())nextByClub.put(club.optString("id"),upcoming.get(0));
                events.addAll(upcoming);
            }
            matches.sort(Comparator.comparing(club->{PublicEvent next=nextByClub.get(club.optString("id"));return next==null?"9999-12-31":next.timeKey();}));
            events.sort(Comparator.comparing(PublicEvent::timeKey));
            Runnable more=()->{limit[0]+=30;run();};
            Runnable reset=()->{
                discoveryRegion="";discoveryTopic="";selectedDay[0]=null;limit[0]=30;
                if(query.length()>0)query.setText("");else run();
            };
            if(selected[0]==MEETUPS){
                discoveryDates(page,today,selectedDay[0],chosen->{selectedDay[0]=chosen;limit[0]=30;run();});
                LinearLayout interests=a.row();interests.setMinimumHeight(a.dp(44));
                JSONObject topic=a.find("topics",discoveryTopic);
                interests.addView(a.txt(topic==null?"전체 관심사":topic.optString("label"),14,INK,true),a.fill());
                interests.addView(a.txt("관심사 선택",13,GRAY,false));a.gap(interests,8);interests.addView(a.icon("chevrondown",16,GRAY));
                a.tappable(interests,chooseTopic);page.addView(interests,MATCH,WRAP);a.line(page);
                LocalDate day=selectedDay[0];
                if(day!=null)events.removeIf(event->event.day.isAfter(day)||event.end.isBefore(day));
                a.section(page,"다가오는 번개·정모 "+events.size()+"개",null,null);
                if(events.isEmpty())discoveryEmpty(page,"이 날짜·조건의 번개·정모가 없어요",reset);
                else showPublicEvents(page,events,limit[0],more,true);
            }else if(selected[0]==NEW_GROUPS){
                List<JSONObject> recent=recentDiscoveryGroups(matches,now);
                a.section(page,"새로 생긴 모임 "+recent.size()+"개",null,null);
                note(page,"등록일이 확인된 최근 30일 모임이에요.");
                if(recent.isEmpty())discoveryEmpty(page,"최근 등록일이 확인된 모임이 없어요",reset);
                else showDiscoveryGroups(page,recent,nextByClub,limit[0],more,false);
            }else if(selected[0]==DISCOVER&&terms.trim().isEmpty()&&discoveryTopic.isEmpty()){
                List<JSONObject> recommended=new ArrayList<>(matches);
                recommended.removeIf(club->!"OPEN".equals(MainActivity.obj(club,"discovery").optString("recruitment")));
                a.section(page,"지역·관심사 추천","더 보기",()->switchTo.accept(ALL_GROUPS));
                if(recommended.isEmpty())discoveryEmpty(page,"이 조건의 공개 모임을 기다리고 있어요",reset);
                else showDiscoveryGroups(page,recommended,nextByClub,3,null,true);
                if(!events.isEmpty()){
                    a.gap(page,12);a.section(page,"다가오는 번개·정모","더 보기",()->switchTo.accept(MEETUPS));
                    showPublicEvents(page,events,3,null);
                }
                List<JSONObject> recent=recentDiscoveryGroups(matches,now);
                if(!recent.isEmpty()){
                    a.gap(page,12);a.section(page,"새로 생긴 모임","더 보기",()->switchTo.accept(NEW_GROUPS));
                    showDiscoveryGroups(page,recent,nextByClub,2,null,false);
                }
                a.gap(page,12);page.addView(a.btn("현재 조건의 전체 모임 보기",true,()->switchTo.accept(ALL_GROUPS)),MATCH,WRAP);
            }else{
                a.section(page,"공개 모임 "+matches.size()+"개",null,null);
                if(matches.isEmpty())discoveryEmpty(page,"조건에 맞는 모임이 없어요",reset);
                else showDiscoveryGroups(page,matches,nextByClub,limit[0],more,false);
            }
        }};
        region.setOnClickListener(v->{
            a.showRegionChoices(clubs,"지역 선택",area->{discoveryRegion=area;limit[0]=30;render.run();});
        });
        watch(query,()->{limit[0]=30;render.run();});
        loading(page,"공개 모임을 불러오는 중…");
        render.run();
        refresh=()->{
            if(busy){changed();return;}
            busy=true;run(()->groups(""),rows->{
                busy=false;loaded[0]=true;clubs.clear();
                for(JSONObject club:MainActivity.rows(rows))if(club.optBoolean("published"))clubs.add(club);
                render.run();
            },ex->{busy=false;retry(page,ex,loaded);});
        };
        refresh.run();
    }
    private void selectDiscoveryTopic(Consumer<String> select){
        List<JSONObject> topics=a.rows("topics");List<String> labels=new ArrayList<>();labels.add("전체 관심사");
        for(JSONObject item:topics)labels.add(item.optString("label"));
        NativeDialogs.builder(a).setTitle("관심사 선택").setItems(labels.toArray(new String[0]),(dialog,index)->
            select.accept(index==0?"":topics.get(index-1).optString("id"))).setNegativeButton("닫기",null).show();
    }
    private void openDiscoveryAi(){
        LinearLayout page=a.scroll(a.screen("AI로 모임 찾기",true));
        a.header.addView(a.link("둘러보기",GRAY,a::back));a.gap(page,16);
        page.addView(a.txt("어떤 모임을 찾으세요?",15,INK,true));a.gap(page,6);
        LinearLayout form=a.row();
        EditText prompt=a.input("예: 서면에서 책 읽는 모임","",300);
        prompt.setBackground(a.border(WHITE,10));prompt.setImeOptions(EditorInfo.IME_ACTION_SEARCH);prompt.setMinHeight(a.dp(48));
        form.addView(prompt,a.fill());a.gap(form,8);
        TextView find=a.btn("찾기",true,()->{});find.setContentDescription("AI로 찾기");a.withIcon(find,"search",WHITE,16);find.setMinHeight(a.dp(48));
        form.addView(find,WRAP,WRAP);page.addView(form,MATCH,WRAP);a.gap(page,10);
        LinearLayout loadingStatus=a.col();
        loading(loadingStatus,"공개 모임을 불러오는 중…");page.addView(loadingStatus,MATCH,WRAP);
        TextView status=a.txt("",13,GRAY,false);status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setVisibility(View.GONE);page.addView(status,MATCH,WRAP);a.gap(page,8);
        Runnable loadedStatus=()->{loadingStatus.removeAllViews();status.setVisibility(View.VISIBLE);};
        LinearLayout examples=a.col();
        for(String example:new String[]{"서면에서 처음 가기 좋은 독서 모임","부산에서 바다 보며 사진 찍는 모임"}){
            TextView button=a.btn(example,false,()->prompt.setText(example));button.setTextSize(12);a.pad(button,10,6);
            examples.addView(button,WRAP,WRAP);a.gap(examples,5);
        }
        page.addView(examples,MATCH,WRAP);
        LinearLayout results=a.col();page.addView(results,MATCH,WRAP);
        List<JSONObject> clubs=new ArrayList<>();
        boolean[] loaded={false};int[] ticket={0};find.setEnabled(false);
        Runnable submit=()->{
            String sentence=prompt.getText().toString().trim();
            if(!loaded[0]||sentence.length()<2||!find.isEnabled())return;
            int request=++ticket[0];a.dismissKeys();find.setEnabled(false);
            results.removeAllViews();examples.setVisibility(View.GONE);status.setVisibility(View.GONE);
            loadingStatus.removeAllViews();loading(loadingStatus,"조건에 맞는 공개 모임을 찾는 중…");
            run(()->a.rankPublicGroups(sentence,clubs),matches->{
                if(request!=ticket[0])return;
                loadedStatus.run();find.setEnabled(true);
                if(matches.isEmpty()){
                    status.setText("조건에 맞는 공개 모임을 찾지 못했어요. 검색 조건을 줄여 보세요.");return;
                }
                status.setText("조건에 맞는 모임 "+matches.size()+"개");
                Map<String,PublicEvent> nextByClub=new HashMap<>();LocalDate today=MainActivity.today();
                for(JSONObject club:matches){
                    List<PublicEvent> events=publicDiscoveryEvents(club,today);
                    if(!events.isEmpty())nextByClub.put(club.optString("id"),events.get(0));
                }
                showDiscoveryGroups(results,matches,nextByClub,matches.size(),null,false);
            },failure->{
                if(request!=ticket[0])return;
                loadedStatus.run();find.setEnabled(true);examples.setVisibility(View.VISIBLE);
                status.setText("기기 내 AI 검색을 준비하지 못했어요. 다시 시도하거나 모임 찾기 검색을 이용해 주세요.");
            });
        };
        find.setOnClickListener(view->submit.run());
        prompt.setOnEditorActionListener((view,action,event)->{if(action!=EditorInfo.IME_ACTION_SEARCH)return false;submit.run();return true;});
        watch(prompt,()->{
            ticket[0]++;results.removeAllViews();examples.setVisibility(View.VISIBLE);
            find.setEnabled(loaded[0]&&prompt.getText().toString().trim().length()>=2);
            if(loaded[0]){loadedStatus.run();status.setText("기기 내 AI로 공개 모집 모임을 비교해요.");}
        });
        run(()->groups(""),data->{
            clubs.addAll(MainActivity.rows(data));loaded[0]=true;loadedStatus.run();
            find.setEnabled(prompt.getText().toString().trim().length()>=2);
            status.setText("기기 내 AI로 공개 모집 모임을 비교해요.");
        },failure->{loadedStatus.run();status.setText("공개 모임을 불러오지 못했어요. 연결을 확인하고 다시 열어 주세요.");});
    }
    private static List<JSONObject> recentDiscoveryGroups(List<JSONObject> groups,Instant now){
        List<JSONObject> recent=new ArrayList<>(groups);
        Instant earliest=now.minusSeconds(30L*86400);
        recent.removeIf(club->discoveryCreatedAt(club,now).isBefore(earliest));
        recent.sort(Comparator.<JSONObject,Instant>comparing(club->discoveryCreatedAt(club,now)).reversed());
        return recent;
    }
    private void discoveryEmpty(LinearLayout page,String title,Runnable reset){
        LinearLayout card=a.col();card.setGravity(Gravity.CENTER_HORIZONTAL);card.setBackground(a.border(PAPER,12));a.pad(card,16,22);
        card.addView(a.icon("search",26,INK));a.gap(card,8);
        TextView heading=a.txt(title,15,INK,true);heading.setGravity(Gravity.CENTER);card.addView(heading,MATCH,WRAP);a.gap(card,8);
        TextView note=a.txt("현재 조건을 하나씩 해제하거나 다른 지역을 찾아보세요.",13,GRAY,false);note.setGravity(Gravity.CENTER);card.addView(note,MATCH,WRAP);a.gap(card,10);
        card.addView(a.btn("조건 초기화",false,reset),WRAP,WRAP);page.addView(card,MATCH,WRAP);
    }
    private void discoveryDates(LinearLayout page,LocalDate today,LocalDate selected,Consumer<LocalDate> choose){
        a.gap(page,12);
        LinearLayout header=a.row();header.addView(a.txt("언제 만날까요?",16,INK,true),a.fill());
        header.addView(a.txt("오늘부터 7일",12,GRAY,false));page.addView(header,MATCH,WRAP);a.gap(page,10);
        int columns=Math.min(460,a.getResources().getConfiguration().screenWidthDp)-32<=331
            ||a.getResources().getConfiguration().fontScale>1.15f?4:7;
        for(int start=0;start<7;start+=columns){
            if(start>0)a.gap(page,4);
            LinearLayout dates=a.row();
            for(int i=start;i<start+columns;i++){
                if(i>start)a.gap(dates,4);
                if(i>=7){dates.addView(new Space(a),a.fill());continue;}
                LocalDate day=today.plusDays(i);boolean active=day.equals(selected);
                LinearLayout date=a.col();date.setMinimumHeight(a.dp(56));date.setGravity(Gravity.CENTER);
                date.setBackground(active?a.bg(INK,10):a.border(PAPER,10));date.setSelected(active);
                String label=i==0?"오늘":day.format(DateTimeFormatter.ofPattern("E",Locale.KOREAN));
                date.addView(a.txt(label,12,active?WHITE:GRAY,false),WRAP,WRAP);a.gap(date,3);
                date.addView(a.txt(Integer.toString(day.getDayOfMonth()),16,active?WHITE:INK,true),WRAP,WRAP);
                a.tappable(date,()->choose.accept(day));dates.addView(date,a.fill());
            }
            page.addView(dates,MATCH,WRAP);
        }
        a.gap(page,10);page.addView(a.txt("날짜 직접 선택",14,INK,false));a.gap(page,4);
        LinearLayout direct=a.row();
        TextView pick=a.btn(selected==null?"년 - 월 - 일":selected.toString(),false,()->{
            LocalDate initial=selected==null?today:selected;
            new android.app.DatePickerDialog(a,(picker,year,month,day)->choose.accept(LocalDate.of(year,month+1,day)),
                initial.getYear(),initial.getMonthValue()-1,initial.getDayOfMonth()).show();
        });
        pick.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);pick.setTextSize(14);pick.setContentDescription("날짜 직접 선택");
        a.withTrailingIcon(pick,"calendardays",INK,16);direct.addView(pick,a.fill());a.gap(direct,8);
        TextView clear=a.link("날짜 해제",selected==null?GRAY:INK,()->choose.accept(null));clear.setEnabled(selected!=null);if(selected==null)clear.setAlpha(.55f);
        direct.addView(clear,WRAP,WRAP);page.addView(direct,MATCH,WRAP);a.gap(page,12);a.line(page);
    }
    private String discoveryJoinLabel(JSONObject club){
        if(joined(club))return "가입 중";
        JSONObject discovery=MainActivity.obj(club,"discovery");
        if(!"OPEN".equals(discovery.optString("recruitment")))return "모집 휴식";
        for(JSONObject row:MainActivity.rows(club.optJSONArray("applications")))
            if(user.id.equals(row.optString("userId"))&&"PENDING".equals(row.optString("status")))return "승인 대기";
        return "DIRECT".equals(discovery.optString("joinMode"))?"바로 가입":"가입 신청";
    }
    private static boolean discoveryExample(JSONObject club){return !club.optString("sampleSourceId").isEmpty()||"EXAMPLE".equals(club.optString("sourceKind"));}
    private static String discoveryName(JSONObject club){return discoveryExample(club)?club.optString("name").replaceFirst("^\\[예시\\]\\s*",""):club.optString("name");}
    private String discoveryMeta(JSONObject club){
        JSONObject discovery=MainActivity.obj(club,"discovery");String area=club.optString("region");
        for(String key:new String[]{"district","neighborhood"}){
            String value=discovery.optString(key);if(!value.isEmpty()&&!area.contains(value))area+=" "+value;
        }
        return area.trim()+" · "+topicLabel(club)+" · "+club.optInt("memberCount")+"명";
    }
    private FrameLayout discoveryPhoto(JSONObject club,int size){
        FrameLayout holder=new FrameLayout(a);String cover=club.optString("cover");
        ImageView thumbnail=photoView(ImageView.ScaleType.CENTER_CROP,9,null);
        holder.addView(thumbnail,MATCH,MATCH);
        if(!PHOTO_PATH.matcher(cover).matches())thumbnail.setImageDrawable(a.iconDraw("users",GRAY,24));
        else loadVisiblePhoto(thumbnail,cover,a.dp(size),()->true,false);
        if(discoveryExample(club)){
            TextView example=a.txt("예시",10,GRAY,false);a.pad(example,3,1);example.setBackground(a.bg(WHITE,4));
            FrameLayout.LayoutParams corner=new FrameLayout.LayoutParams(WRAP,WRAP,Gravity.START|Gravity.BOTTOM);
            corner.setMargins(a.dp(3),0,0,a.dp(3));holder.addView(example,corner);
        }
        return holder;
    }
    private void joinDiscoveryGroup(JSONObject club,String label){
        String id=club.optString("id"),mode=MainActivity.obj(club,"discovery").optString("joinMode");
        confirm(discoveryName(club)+" · "+label+"할까요?",label,()->command(id,"join",
            object("revision",club.optInt("revision"),"joinMode",mode,"nickname",user.name),()->a.go("shared-group:"+id)));
    }
    private void showDiscoveryGroups(LinearLayout page,List<JSONObject> groups,Map<String,PublicEvent> nextByClub,int limit,Runnable more,boolean highlight){
        if(groups.isEmpty()){note(page,"이 조건에 맞는 공개 모임이 없어요.");return;}
        for(int i=0;i<Math.min(groups.size(),limit);i++){
            JSONObject club=groups.get(i);String id=club.optString("id");
            LinearLayout card=a.col();boolean featured=highlight&&i==0;
            if(featured)card.setBackground(a.border(WHITE,12));
            a.pad(card,featured?12:0,12);
            LinearLayout row=a.row();
            row.addView(discoveryPhoto(club,64),a.dp(64),a.dp(64));a.gap(row,12);
            LinearLayout copy=a.col();
            copy.addView(a.limit(a.txt(discoveryName(club),15,INK,true),2),MATCH,WRAP);a.gap(copy,4);
            String intro=singleLine(club.optString("introduction",MainActivity.obj(club,"discovery").optString("welcome")));
            if(!featured&&!intro.isEmpty()){copy.addView(a.limit(a.txt(intro,12,GRAY,false),2),MATCH,WRAP);a.gap(copy,4);}
            copy.addView(a.limit(a.txt(discoveryMeta(club),12,GRAY,false),1),MATCH,WRAP);
            if(featured&&!intro.isEmpty()){a.gap(copy,4);copy.addView(a.limit(a.txt(intro,12,GRAY,false),2),MATCH,WRAP);}
            row.addView(copy,a.fill());
            String status=discoveryJoinLabel(club);boolean actionable=status.equals("바로 가입")||status.equals("가입 신청");
            TextView join;
            if(actionable){
                join=a.btn(status,false,()->joinDiscoveryGroup(club,status));join.setTextSize(12);a.pad(join,8,6);
                a.withIcon(join,status.equals("바로 가입")?"userround":"clipboardlist",INK,15);
                join.setContentDescription(discoveryName(club)+" "+status);
            }else join=a.txt(status,12,GRAY,false);
            boolean stacked=actionable&&(a.getResources().getConfiguration().screenWidthDp<=350
                ||a.getResources().getConfiguration().fontScale>1.2f);
            if(stacked){
                row.setGravity(Gravity.TOP);a.gap(copy,8);copy.addView(join,WRAP,WRAP);
            }else{a.gap(row,8);row.addView(join,WRAP,WRAP);}
            a.tappable(row,()->a.go("shared-group:"+id));card.addView(row,MATCH,WRAP);
            PublicEvent next=nextByClub.get(id);
            if(next!=null){
                a.gap(card,8);LinearLayout schedule=a.row();schedule.setBackground(a.bg(LIGHT,8));a.pad(schedule,12,8);
                schedule.addView(a.icon("calendardays",16,GRAY));a.gap(schedule,8);
                LinearLayout label=a.col();label.addView(a.txt("TRIP".equals(next.activity.optString("kind"))?"다가오는 여행":"다가오는 번개·정모",11,GRAY,true));
                label.addView(a.limit(a.txt(publicEventWhen(next),11,GRAY,false),2),MATCH,WRAP);
                a.gap(label,4);label.addView(a.limit(a.txt(next.activity.optString("title"),13,INK,true),2),MATCH,WRAP);
                schedule.addView(label,a.fill());schedule.addView(a.icon("chevronright",15,GRAY));
                a.tappable(schedule,()->openPublicEvent(next));card.addView(schedule,MATCH,WRAP);
            }
            page.addView(card,MATCH,WRAP);
            if(featured)a.gap(page,4);else a.line(page);
        }
        if(more!=null&&groups.size()>limit)page.addView(a.link("모임 더 보기",INK,more),MATCH,WRAP);
    }
    private static String publicEventWhen(PublicEvent event){
        return displayDay(event.day.toString())+(event.end.equals(event.day)?"":" ~ "+displayDay(event.end.toString(),"M/d"))
            +(event.time().isEmpty()?" · 시각 미정":" · "+event.time());
    }
    private void openPublicEvent(PublicEvent event){
        String groupId=event.club.optString("id");
        if(joined(event.club)){
            a.go("shared-activity:"+groupId+":"+event.activity.optString("id"));return;
        }
        String description=event.activity.optString("description").trim();
        String message=event.club.optString("name")+"\n"+publicEventWhen(event)+(description.isEmpty()?"":"\n\n"+description)
            +"\n\n참석은 모임에서 따로 선택해요.";
        NativeDialogs.builder(a).setTitle(event.activity.optString("title")).setMessage(message)
            .setNegativeButton("닫기",null).setPositiveButton("모임 소개 보기",(dialog,which)->a.go("shared-group:"+groupId)).show();
    }
    private void showPublicEvents(LinearLayout page,List<PublicEvent> events,int limit,Runnable more){
        showPublicEvents(page,events,limit,more,false);
    }
    private void showPublicEvents(LinearLayout page,List<PublicEvent> events,int limit,Runnable more,boolean byDate){
        if(events.isEmpty()){note(page,"선택한 날짜·조건의 번개·정모가 없어요.");return;}
        LocalDate groupDay=null;boolean pendingTime=false;
        for(int i=0;i<Math.min(events.size(),limit);i++){
            PublicEvent event=events.get(i);
            if(byDate&&!event.day.equals(groupDay)){
                if(i>0)a.gap(page,12);
                groupDay=event.day;pendingTime=false;
                long count=events.stream().filter(item->item.day.equals(event.day)).count();
                LinearLayout heading=a.row();heading.setMinimumHeight(a.dp(36));heading.addView(a.txt(displayDay(event.day.toString(),"M. d. (E)"),14,INK,true));a.gap(heading,7);
                heading.addView(a.txt(count+"개 약속",12,GRAY,false));page.addView(heading,MATCH,WRAP);a.line(page);
            }
            if(byDate&&!pendingTime&&event.time().isEmpty()){pendingTime=true;a.gap(page,9);page.addView(a.txt("시간 미정인 약속",12,GRAY,true));}
            LinearLayout entry=a.row();a.pad(entry,0,8);entry.setMinimumHeight(a.dp(72));
            LinearLayout date=a.col();date.setGravity(Gravity.CENTER);date.setBackground(a.bg(LIGHT,8));
            date.addView(a.txt(event.day.getMonthValue()+"월",11,GRAY,false),WRAP,WRAP);date.addView(a.txt(String.valueOf(event.day.getDayOfMonth()),17,INK,true),WRAP,WRAP);
            entry.addView(date,a.dp(44),a.dp(52));a.gap(entry,12);
            LinearLayout copy=a.col();
            copy.addView(a.limit(a.txt(discoveryName(event.club)+(discoveryExample(event.club)?" · 예시":""),12,GRAY,false),1),MATCH,WRAP);a.gap(copy,4);
            copy.addView(a.limit(a.txt(event.activity.optString("title"),15,INK,true),2),MATCH,WRAP);a.gap(copy,4);
            copy.addView(a.limit(a.txt(publicEventWhen(event),12,GRAY,false),2),MATCH,WRAP);
            entry.addView(copy,a.fill());a.gap(entry,8);entry.addView(a.icon("chevronright",17,GRAY));
            a.tappable(entry,()->openPublicEvent(event));page.addView(entry,MATCH,WRAP);a.line(page);
        }
        if(more!=null&&events.size()>limit)page.addView(a.link("번개·정모 더 보기",INK,more),MATCH,WRAP);
    }
    private void discoveryShortcuts(LinearLayout page,String chosenTopic,Runnable allTopics,Consumer<String> select) {
        String[] ids={"OUTDOOR","SOCIAL","FOOD","CAFE","SPORTS","BOOK","CULTURE","GAME","TRAVEL",""};
        a.gap(page,4);
        for(int start=0;start<ids.length;start+=5){
            LinearLayout row=a.row();
            for(int column=0;column<5;column++){
                String id=ids[start+column];
                JSONObject topic=a.find("topics",id);
                boolean more=id.isEmpty();
                LinearLayout tile=a.col();tile.setMinimumHeight(a.dp(58));tile.setGravity(Gravity.TOP|Gravity.CENTER_HORIZONTAL);
                a.pad(tile,2,5);tile.setSelected(!more && id.equals(chosenTopic));
                if(tile.isSelected())tile.setBackground(a.border(WHITE,10));
                TextView symbol=a.txt(more?"···":topic==null?"·":topic.optString("emoji"),21,INK,false);
                symbol.setGravity(Gravity.CENTER);symbol.setMinHeight(a.dp(27));
                symbol.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                tile.addView(symbol,MATCH,WRAP);a.gap(tile,4);
                String name=more?"전체 관심사":topic==null?id:topic.optString("label");
                TextView label=a.limit(a.txt(name,11,tile.isSelected()?INK:GRAY,tile.isSelected()),2);
                label.setGravity(Gravity.CENTER);tile.addView(label,MATCH,WRAP);
                a.tappable(tile,more?allTopics:()->select.accept(id));
                row.addView(tile,a.fill());
            }
            page.addView(row,MATCH,WRAP);
            if(start+5<ids.length)a.gap(page,4);
        }
        a.gap(page,8);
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
        a.header.addView(a.action("menu","메뉴",a::openMenu));
        LinearLayout tabs=a.row();a.pad(tabs,16,0);body.addView(tabs,MATCH,WRAP);
        LinearLayout conversationTab=a.col();
        TextView conversations=a.txt("대화",14,INK,true);
        conversations.setGravity(Gravity.CENTER);
        conversationTab.addView(conversations,MATCH,a.dp(44));
        conversationTab.setSelected(true);
        View indicator=new View(a);indicator.setBackgroundColor(INK);
        conversationTab.addView(indicator,MATCH,a.dp(2));
        tabs.addView(conversationTab,a.fill());
        TextView alerts=a.link("알림",GRAY,()->a.go("shared-alerts"));
        alerts.setContentDescription("대화 알림");
        tabs.addView(alerts,a.fill());
        a.line(body);
        LinearLayout controls=a.col();controls.setPadding(a.dp(16),a.dp(12),a.dp(16),a.dp(4));body.addView(controls,MATCH,WRAP);
        EditText query=a.input("모임·약속 이름 검색","",100);
        query.setBackground(a.border(PAPER,12));a.pad(query,12,8);query.setMinHeight(a.dp(44));query.setTextSize(14);
        a.withIcon(query,"search",INK,18);
        controls.addView(query,MATCH,WRAP);a.gap(controls,12);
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
                String scope=event?chat.club.optString("name")+" › 약속·여행":"모임 전체";
                String last=chat.preview();
                if(last.codePointCount(0,last.length())>80)last=last.substring(0,last.offsetByCodePoints(0,80))+"…";
                String unreadLabel=chat.unread==0?"":chat.unread>=100?"99+":String.valueOf(chat.unread);
                String path=event?chat.activity.optString("cover"):chat.club.optString("cover");
                if(!PHOTO_PATH.matcher(path).matches())path=chat.club.optString("cover");
                String target="shared-chat:"+chat.club.optString("id")+(event?":"+chat.activity.optString("id"):"");
                conversationRow(page,path,scope,chat.title(),last,unreadLabel,()->a.go(target));
                a.line(page);visible++;
            }
            if(visible==0)note(page,(inboxKind==3?"안 읽은 대화가 없어요.":"이 조건에 해당하는 대화가 없어요."));
        };
        String[] choices={"전체","모임","약속·여행","안 읽음"};
        optionsForInbox(picker,choices,render);
        watch(query,render);
        loading(page,"대화 목록을 불러오는 중…");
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
            },ex->{busy=false;retry(page,ex,loaded);});
        };
        refresh.run();
    }
    private JSONArray alertFeed() throws Exception {
        return (JSONArray)user.read(RPC+"alert_feed",object());
    }
    private void openAlerts(){
        LinearLayout body=a.screen("대화 알림",true);
        LinearLayout page=a.scroll(body);
        loading(page,"알림을 불러오는 중…");
        final boolean[] loaded={false};
        refresh=()->{
            if(busy){changed();return;}
            busy=true;
            run(()->object("items",alertFeed(),"reads",user.read(RPC+"alert_reads",object())),result->{
                busy=false;loaded[0]=true;
                renderAlerts(page,MainActivity.rows(result.optJSONArray("items")),result.optJSONArray("reads"));
            },ex->{busy=false;retry(page,ex,loaded);});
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
        beginWriting("알림을 확인하는 중…");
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
            finishWriting();
            JSONObject item=result.optJSONObject("item"),post=result.optJSONObject("post");
            String activity=item.optString("activityId");
            String destination="shared-chat:"+item.optString("groupId")+(activity.isEmpty()?"":":"+activity);
            if(item.optString("type").equals("NOTICE")){
                changed();
                NativeDialogs.builder(a).setTitle(post==null?"모임·약속 공지":post.optString("title"))
                    .setMessage(post==null?item.optString("preview"):post.optString("body"))
                    .setNegativeButton("닫기",null).setPositiveButton("대화 보기",(dialog,which)->a.go(destination)).show();
            }else{
                nextAlertMessage=item.optString("messageId");
                a.go(destination);
            }
        },ex->{
            finishWriting();
            if(ex instanceof NativeAccount.Failure&&((NativeAccount.Failure)ex).status==404){
                a.toast("볼 수 있는 알림인지 다시 확인해 주세요.");
                changed();
            }else error(ex);
        });
    }
    private void optionsForInbox(LinearLayout row,String[] labels,Runnable render) {
        row.removeAllViews();
        LinearLayout buttons=a.row();
        boolean even=a.getResources().getConfiguration().fontScale>1.15f
            ||a.getResources().getConfiguration().screenWidthDp<=340;
        for(int i=0;i<labels.length;i++){
            if(i>0)a.gap(buttons,6);
            int index=i;
            boolean active=inboxKind==index;
            TextView chip=a.link(labels[i],active?WHITE:INK,()->{
                inboxKind=index;optionsForInbox(row,labels,render);render.run();
            });
            chip.setSelected(active);a.limit(chip,even?2:1);a.pad(chip,even?4:10,7);
            chip.setBackground(active?a.bg(INK,22):a.border(WHITE,22));
            if(even)buttons.addView(chip,a.fill());else buttons.addView(chip,WRAP,WRAP);
        }
        row.addView(buttons,MATCH,WRAP);
    }
    private void conversationRow(LinearLayout page,String path,String scope,String title,String preview,String unread,Runnable open) {
        LinearLayout row=a.row();row.setMinimumHeight(a.dp(88));a.pad(row,0,10);
        boolean hasPhoto=PHOTO_PATH.matcher(path).matches();
        ImageView cover=photoView(ImageView.ScaleType.CENTER_CROP,12,null);
        if(!hasPhoto)cover.setImageDrawable(a.iconDraw("messagecircle",GRAY,26));
        row.addView(cover,a.dp(56),a.dp(56));a.gap(row,12);
        LinearLayout copy=a.col();
        copy.addView(a.limit(a.txt(scope,12,GRAY,false),1),MATCH,WRAP);a.gap(copy,3);
        copy.addView(a.limit(a.txt(title,16,INK,true),2),MATCH,WRAP);a.gap(copy,3);
        copy.addView(a.limit(a.txt(preview,14,GRAY,false),1),MATCH,WRAP);
        row.addView(copy,a.fill());a.gap(row,8);
        if(unread.isEmpty())row.addView(a.icon("chevronright",17,GRAY));
        else{
            TextView count=a.txt(unread,12,WHITE,true);count.setGravity(Gravity.CENTER);
            count.setMinWidth(a.dp(22));count.setMinHeight(a.dp(22));a.pad(count,5,3);count.setBackground(a.bg(INK,12));
            count.setContentDescription("안 읽은 메시지 "+unread+"개");
            row.addView(count,WRAP,WRAP);
        }
        a.tappable(row,open);page.addView(row,MATCH,WRAP);
        if(hasPhoto)loadVisiblePhoto(cover,path,a.dp(56),()->true,false);
    }
    private boolean canManageGroup(JSONObject group){
        return user.id.equals(group.optString("ownerId"))||MainActivity.has(group.optJSONArray("managerIds"),user.id);
    }
    private void detail(LinearLayout page,JSONObject group,List<JSONObject> appointments,JSONObject feed){
        String id=group.optString("id");boolean owner=user.id.equals(group.optString("ownerId"));
        boolean manager=canManageGroup(group);
        if(!joined(group)){
            note(page,KIND_FILTERS[kindIndex(group)]+" · "+groupCaption(group));
            addCover(page,group.optString("cover"),"모임 대표 사진");
            page.addView(a.txt(group.optString("introduction"),15,INK,false));a.gap(page,16);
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
        List<JSONObject> members=MainActivity.rows(group.optJSONArray("members"));
        LinearLayout memberSection=a.col(),introduction=a.col();introduction.setVisibility(View.GONE);
        LinearLayout context=a.row();
        TextView about=a.link("모임 소개",GRAY,()->introduction.setVisibility(introduction.getVisibility()==View.VISIBLE?View.GONE:View.VISIBLE));
        about.setTextSize(12);a.withIcon(about,"notebookpen",GRAY,16);context.addView(about);
        context.addView(new Space(a),a.fill());
        TextView people=a.link("멤버 "+group.optInt("memberCount",members.size())+"명",GRAY,
            ()->memberSection.requestRectangleOnScreen(new Rect(0,0,1,a.dp(44)),false));
        people.setTextSize(12);a.withIcon(people,"users",GRAY,16);context.addView(people);
        page.addView(context,MATCH,WRAP);a.line(page);
        note(introduction,KIND_FILTERS[kindIndex(group)]+" · "+groupCaption(group));
        addCover(introduction,group.optString("cover"),"모임 대표 사진");
        introduction.addView(a.txt(group.optString("introduction"),14,INK,false));a.gap(introduction,8);
        page.addView(introduction,MATCH,WRAP);
        for(JSONObject post:MainActivity.rows(feed.optJSONArray("posts")))if(post.optString("category").equals("NOTICE")&&post.optString("activityId").isEmpty()){
            a.gap(page,12);LinearLayout notice=a.row();notice.setMinimumHeight(a.dp(48));a.pad(notice,12,8);notice.setBackground(a.border(LIGHT,8));
            notice.addView(a.icon("bell",16,INK));a.gap(notice,8);notice.addView(a.txt("공지",12,INK,true));a.gap(notice,8);
            notice.addView(a.limit(a.txt(post.optString("title"),13,INK,false),2),a.fill());a.gap(notice,8);
            notice.addView(a.icon("chevronright",15,GRAY));a.tappable(notice,()->showText(post.optString("title"),post.optString("body")));
            page.addView(notice,MATCH,WRAP);
            break;
        }
        List<JSONObject> next=orderedAppointments(appointments,false);
        a.gap(page,8);
        if(next.isEmpty()){
            a.section(page,"다가오는 약속","전체 일정",()->a.selectSharedTab("shared-schedule:"+id));
            note(page,"다가오는 약속이 없어요.");
        } else {
            JSONObject first=next.get(0);
            boolean trip="TRIP".equals(first.optString("kind"))||!MainActivity.rows(MainActivity.obj(first,"journey").optJSONArray("days")).isEmpty();
            a.section(page,trip?"다음 여행":"다음 만남","전체 "+next.size(),()->a.selectSharedTab("shared-schedule:"+id));
            nextGroupAppointment(page,id,first);
            if(next.size()>1){a.gap(page,4);appointmentRow(page,next.get(1),null);}
        }
        a.gap(page,16);
        page.addView(a.btn("모임 대화",false,()->a.selectSharedTab("shared-chat:"+id)),MATCH,WRAP);
        a.gap(page,4);
        a.option(page,"wallet","모임 정산","AI 예상 예산 · 지출·예치금 · 정산 달력",()->a.go("shared-settlement:"+id));
        a.line(page);
        if (manager) {
            int pending = 0;
            for (JSONObject request : MainActivity.rows(group.optJSONArray("applications"))) {
                if ("PENDING".equals(request.optString("status"))) pending++;
            }
            a.option(page, "users", "가입 신청 관리", pending == 0 ? "승인·거절 기록 보기" : "승인 대기 " + pending + "건",
                    () -> a.go("shared-applications:" + id));
            a.line(page);
            if(roomWritable(group,null)){
                a.option(page,"settings","모임 정보 관리","이름·지역·관심사·대표 사진 및 모집 설정",()->groupEditor(group));
                a.line(page);
                a.option(page,"share2","모임 초대","7일간 유효한 초대 링크 공유",()->inviteGroup(group));
                a.line(page);
            }
        }
        a.gap(memberSection,8);a.section(memberSection,"멤버",null,null).setMinimumHeight(a.dp(36));
        String kind=group.optString("kind");
        boolean multiProfile=kind.equals("HOBBY")||kind.equals("GUIDE");
        for(JSONObject member:members)memberRow(memberSection,group,member,multiProfile);
        page.addView(memberSection,MATCH,WRAP);
        if(!owner){a.gap(page,16);page.addView(a.btn("모임 탈퇴",false,()->confirm("이 모임을 나갈까요?","탈퇴",()->command(id,"leave",object(),()->a.go("mine")))),MATCH,WRAP);}
    }
    private void nextGroupAppointment(LinearLayout page,String id,JSONObject event) {
        LinearLayout card=a.col();card.setBackground(a.border(WHITE,12));a.pad(card,12,12);
        LinearLayout content=a.row();
        String cover=event.optString("cover");
        ImageView image=photoView(ImageView.ScaleType.CENTER_CROP,8,null);
        boolean compact=a.getResources().getConfiguration().screenWidthDp<=340
            ||a.getResources().getConfiguration().fontScale>1.2f;
        int photoSize=compact?72:88;
        if(!PHOTO_PATH.matcher(cover).matches())image.setImageDrawable(a.iconDraw("calendardays",GRAY,23));
        else loadVisiblePhoto(image,cover,a.dp(photoSize),()->true,false);
        content.addView(image,a.dp(photoSize),a.dp(photoSize));a.gap(content,12);
        LinearLayout copy=a.col();
        String date=event.optString("date"),end=event.optString("endDate"),start=event.optString("startTime");
        String day=date.isEmpty()?"날짜 미정":displayDay(date,"M월 d일 (E)")+(end.isEmpty()||date.equals(end)?"":" ~ "+displayDay(end,"M/d"));
        day=day.replaceAll("(\\d+월) (\\d+일)","$1\u00a0$2").replace(" (","\u00a0(");
        copy.addView(a.limit(a.txt(day+(start.isEmpty()?"":"\u00a0·\u00a0"+start),12,GRAY,false),2),MATCH,WRAP);a.gap(copy,4);
        copy.addView(a.limit(a.txt(event.optString("title"),16,INK,true),compact?3:2),MATCH,WRAP);a.gap(copy,4);
        String place=event.optString("meetingPoint");TextView venue=a.limit(a.txt(place.isEmpty()?"만나는 장소 미정":place,12,GRAY,false),2);
        a.withIcon(venue,"mappin",GRAY,14);copy.addView(venue,MATCH,WRAP);
        content.addView(copy,a.fill());a.gap(content,8);content.addView(a.icon("chevronright",17,GRAY));
        card.addView(content,MATCH,WRAP);a.gap(card,8);a.line(card);a.gap(card,8);
        String own=MainActivity.obj(event,"participants").optString(user.id);
        card.addView(a.txt("JOINED".equals(own)?"참가 예정":"DECLINED".equals(own)?"불참":"내 참가 여부 미정",12,GRAY,false));
        a.tappable(card,()->a.go("shared-activity:"+id+":"+event.optString("id")));
        page.addView(card,MATCH,WRAP);
    }
    private void memberRow(LinearLayout page,JSONObject group,JSONObject member,boolean multiProfile) {
        String groupId=group.optString("id"),ownerId=group.optString("ownerId");
        String uid=member.optString("id");
        boolean mine=user.id.equals(uid);
        boolean canEdit=mine && multiProfile && roomWritable(group,null);
        boolean canTransfer=user.id.equals(ownerId) && !mine && roomWritable(group,null);
        boolean manager=MainActivity.has(group.optJSONArray("managerIds"),uid);
        String displayName=member.optString("name");
        String label=displayName+(uid.equals(ownerId)?" · 모임장":manager?" · 매니저":"");
        LinearLayout row=a.row();
        a.pad(row,0,8);
        addAvatar(row,member,36,false);
        a.gap(row,12);
        LinearLayout text=a.col();
        text.addView(a.txt(label,15,INK,true));
        if(canEdit||canTransfer) {
            a.gap(text,4);
            text.addView(a.txt(canEdit?"내 모임 프로필 변경":"멤버 권한 관리",13,GRAY,false));
            Runnable open=canEdit?()->editMemberProfile(group,member)
                :()->NativeDialogs.builder(a).setTitle(displayName+"님의 권한")
                    .setItems(new String[]{manager?"매니저 해제":"매니저 임명","모임장 넘기기"},(dialog,index)->{
                        if(index==0)confirm(displayName+"님을 "+(manager?"일반 멤버로 변경할까요?":"매니저로 임명할까요?"),"확인",
                            ()->command(groupId,"set-role",object("userId",uid,"role",manager?"MEMBER":"MANAGER"),this::changed));
                        else confirm(displayName+"님에게 모임장을 넘길까요?","넘기기",()->command(groupId,"transfer",object("userId",uid),this::changed));
                    }).setNegativeButton("닫기",null).show();
            a.tappable(row,open);
        }
        row.addView(text,a.fill());
        if(canEdit||canTransfer)row.addView(a.icon("chevronright",17,MID));
        page.addView(row,MATCH,WRAP);
    }
    private void editMemberProfile(JSONObject group,JSONObject member) {
        LinearLayout fields=form();
        note(fields,group.optString("name")+"의 대화와 멤버 목록에 표시되는 프로필이에요.");
        EditText nickname=labeledField(fields,"모임 닉네임","이 모임에서 사용할 이름",40);
        nickname.setText(member.optString("name"));
        String current=member.optString("avatar");
        String[] photo={current};
        TextView status=a.txt(current.isEmpty()?"기본 프로필 사진":"등록한 프로필 사진",13,GRAY,false);
        fields.addView(status,MATCH,WRAP);a.gap(fields,8);
        ImageView preview=photoView(ImageView.ScaleType.CENTER_CROP,32,"내 모임 프로필 미리보기");
        fields.addView(preview,a.dp(64),a.dp(64));
        Runnable display=()->showProfilePhoto(preview,photo[0],status);
        display.run();a.gap(fields,8);
        AlertDialog[] dialog={null};boolean[] loading={false};
        TextView choose=a.btn("사진 고르기",false,()->{
            if(loading[0])return;
            chooseImage(uri->{
                if(dialog[0]==null||!dialog[0].isShowing())return;
                loading[0]=true;status.setText("사진을 준비하는 중…");
                run(()->encodePhoto(uri),url->{loading[0]=false;if(dialog[0].isShowing()){photo[0]=url;display.run();}},
                    ex->{loading[0]=false;status.setText("사진을 준비하지 못했어요.");});
            });
        });fields.addView(choose,MATCH,WRAP);
        fields.addView(a.link("기본 프로필로 바꾸기",GRAY,()->{if(!loading[0]){photo[0]="";display.run();}}),MATCH,WRAP);
        fields.addView(a.btn("이전에 쓴 프로필",false,()->{
            if(loading[0])return;loading[0]=true;status.setText("이전 프로필을 불러오는 중…");
            run(()->(JSONArray)user.read(RPC+"room_profile_presets",object()),rows->{
                loading[0]=false;if(!dialog[0].isShowing())return;display.run();
                List<JSONObject> presets=new ArrayList<>();List<String> labels=new ArrayList<>();
                for(JSONObject preset:MainActivity.rows(rows)){
                    String value=preset.optString("nickname"),path=preset.optString("avatar");
                    if(value.isEmpty()||value.length()>40||!path.isEmpty()&&!PHOTO_PATH.matcher(path).matches())continue;
                    if(value.equals(nickname.getText().toString())&&path.equals(photo[0]))continue;
                    presets.add(preset);labels.add(value+(path.isEmpty()?" · 이름":" · 사진 포함"));
                }
                if(presets.isEmpty()){a.toast("다른 모임에서 사용한 프로필이 없어요.");return;}
                NativeDialogs.builder(a).setTitle("이전에 쓴 프로필 불러오기").setItems(labels.toArray(new String[0]),(d,index)->{
                    JSONObject selected=presets.get(index);nickname.setText(selected.optString("nickname"));
                    String path=selected.optString("avatar");
                    if(path.isEmpty()||path.equals(current)){if(!path.isEmpty())photo[0]=path;display.run();return;}
                    loading[0]=true;status.setText("이전 사진을 불러오는 중…");
                    run(()->copyProfilePhoto(path),url->{loading[0]=false;if(dialog[0].isShowing()){photo[0]=url;display.run();}},
                        ex->{loading[0]=false;status.setText("이전 이름만 적용했어요. 사진을 가져오지 못했어요.");});
                }).setNegativeButton("취소",null).show();
            },ex->{loading[0]=false;status.setText("이전 프로필을 불러오지 못했어요.");});
        }),MATCH,WRAP);
        dialog[0]=editor("이 모임의 내 프로필","저장",fields,d->{
            if(loading[0]){a.toast("사진을 준비하고 있어요.");return;}
            String name=nickname.getText().toString().trim();
            if(name.isEmpty()){nickname.setError("이름을 입력해 주세요.");return;}
            JSONObject data=object("nickname",name);
            if(!photo[0].equals(current))put(data,"url",photo[0]);
            command(group.optString("id"),"avatar",data,()->{d.dismiss();changed();});
        });
    }
    private void showProfilePhoto(ImageView preview,String path,TextView status){
        preview.setScaleType(ImageView.ScaleType.CENTER);
        preview.setImageDrawable(a.iconDraw("userround",GRAY,28));
        status.setText(path.isEmpty()?"기본 프로필 사진":path.startsWith("data:")?"선택한 사진 · 저장하면 적용돼요.":"등록한 프로필 사진");
        if(PHOTO_PATH.matcher(path).matches())loadVisiblePhoto(preview,path,a.dp(64),()->true,false);
        else if(path.startsWith("data:image/jpeg;base64,")){
            byte[] bytes=android.util.Base64.decode(path.substring(path.indexOf(',')+1),android.util.Base64.DEFAULT);
            Bitmap bitmap=BitmapFactory.decodeByteArray(bytes,0,bytes.length);
            if(bitmap!=null){preview.setScaleType(ImageView.ScaleType.CENTER_CROP);preview.setImageBitmap(bitmap);}
        }
    }
    private String copyProfilePhoto(String path)throws Exception{
        if(!PHOTO_PATH.matcher(path).matches())throw new IOException();
        Bitmap bitmap=readPhoto(path,512);
        try(ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
            if(!bitmap.compress(Bitmap.CompressFormat.JPEG,82,bytes)||bytes.size()>768*1024)throw new IOException();
            return "data:image/jpeg;base64,"+android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP);
        } finally {bitmap.recycle();}
    }
    private void inviteGroup(JSONObject group){
        String id=group.optString("id"),token=key().replace("-","")+key().replace("-","");
        confirm("모임 초대 링크를 만들까요?","링크 만들기",()->command(id,"create-invite",object("token",token),()->{
            String link=user.origin+"/#group-invite-server-"+id+"-"+token;
            Intent send=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,link);
            a.startActivity(Intent.createChooser(send,"모임 초대 링크 공유"));
        }));
    }
    private void openAlbum(String groupId,String activityId) {
        LinearLayout body=a.screen("앨범",true);
        TextView heading=(TextView)a.header.getChildAt(1);
        LinearLayout nav=a.col();body.addView(nav,MATCH,WRAP);
        LinearLayout page = a.scroll(body);
        loading(page,"사진·영상 목록을 불러오는 중…");
        final boolean[] loaded={false};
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
                busy = false;loaded[0]=true;
                page.removeAllViews();
                JSONObject club = data.optJSONObject("club");
                JSONObject event=data.optJSONObject("event");
                heading.setText(event==null?club.optString("name"):event.optString("title"));
                showRoomTabs(nav,groupId,activityId,3);
                boolean writable=event==null||!event.optString("status").equals("CANCELLED");
                a.section(page,"공유 사진·영상",null,null);
                if(writable){
                    LinearLayout upload=a.row();
                    upload.addView(a.btn("사진 올리기",false,()->addAlbumPhoto(groupId,activityId)),a.fill());a.gap(upload,8);
                    upload.addView(a.btn("영상 올리기",false,()->addAlbumVideo(groupId,activityId)),a.fill());
                    page.addView(upload,MATCH,WRAP);a.gap(page,12);
                }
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
                    boolean video="VIDEO".equals(photo.optString("kind"));
                    String label=(caption.isEmpty()?(video?"앨범 영상":"앨범 사진"):caption)+" · 댓글 "+count;
                    tile.setContentDescription(label);
                    String path=photo.optString("url");
                    if(video){
                        TextView play=a.txt("▶  영상",15,TEAL,true);play.setGravity(Gravity.CENTER);play.setBackground(a.bg(LIGHT,9));
                        play.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                        tile.addView(play,new FrameLayout.LayoutParams(MATCH,MATCH));
                    }else{
                        ImageView image=photoView(ImageView.ScaleType.CENTER_CROP,9,null);
                        tile.addView(image,new FrameLayout.LayoutParams(MATCH,MATCH));
                        if(PHOTO_PATH.matcher(path).matches())loadVisiblePhoto(image,path,height,()->true,false);
                    }
                    TextView comments=a.badge("댓글 "+count,WHITE,0xc9352c27);
                    comments.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    FrameLayout.LayoutParams marker=new FrameLayout.LayoutParams(WRAP,WRAP,Gravity.BOTTOM|Gravity.END);
                    marker.setMargins(0,0,a.dp(5),a.dp(5));tile.addView(comments,marker);
                    Runnable openComments=()->comments(club,groupId,photo,"album-comment",this::changed,writable);
                    a.tappable(tile,()->{
                        if(video)albumVideoViewer=NativeAlbumVideo.show(a,user,requests,path,caption,openComments);
                        else showPhotos("앨범 사진",new JSONArray().put(photo),openComments);
                    });
                    row.addView(tile,new LinearLayout.LayoutParams(0,height,1));
                }
                if(row!=null)for(int i=photos.size()%3;i>0&&i<3;i++){a.gap(row,6);row.addView(new Space(a),new LinearLayout.LayoutParams(0,height,1));}
                if (photos.isEmpty()) note(page, "아직 공유 사진이나 영상이 없어요.");
            }, ex -> { busy = false; retry(page, ex,loaded); });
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
        chooseAttachment("image/*","사진을 선택할 앱이 없어요.",onPick);
    }
    private void addAlbumVideo(String groupId,String activityId){
        chooseAttachment("video/mp4","영상을 선택할 앱이 없어요.",uri->{
            a.toast("영상을 준비하고 있어요.");
            run(()->NativeAlbumVideo.prepare(a,uri),bytes->{
                LinearLayout fields=form();note(fields,"4MB 이하의 MP4 영상을 공유할 수 있어요.");
                EditText caption=field(fields,"영상 설명 (선택)",300);
                String uploadId=key();
                editor("앨범 영상 올리기","올리기",fields,dialog->{
                    String description=caption.getText().toString().trim();
                    requestWithFeedback("영상을 올리는 중…",()->user.uploadAlbumVideo(groupId,activityId,uploadId,description,bytes),result->{
                        if(result.optBoolean("ok")){dialog.dismiss();changed();}
                        else a.toast("영상 등록 결과를 확인할 수 없어요.");
                    },this::error);
                });
            },failure->a.toast("4MB 이하의 재생 가능한 MP4 영상을 선택해 주세요."));
        });
    }
    private void chooseAttachment(String mime,String unavailable,Consumer<Uri> onPick) {
        picked = onPick;
        try {
            a.startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).setType(mime)
                .addCategory(Intent.CATEGORY_OPENABLE), PICK_ATTACHMENT);
        } catch (ActivityNotFoundException missing) {
            picked = null;
            a.toast(unavailable);
        }
    }
    private void chooseReceiptPhoto(boolean camera, Consumer<String> onReady) {
        Consumer<Uri> prepare = uri -> run(() -> {
            try { return encodePhoto(uri,200000,20*1024*1024); }
            finally { ReceiptCameraProvider.discard(a,uri); }
        }, onReady, error -> a.toast("영수증 사진을 준비하지 못했어요. 다시 선택해 주세요."));
        if (!camera) { chooseImage(prepare); return; }
        try {
            receiptCapture=ReceiptCameraProvider.create(a);
            picked=prepare;
            Intent intent=new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(android.provider.MediaStore.EXTRA_OUTPUT,receiptCapture)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            intent.setClipData(ClipData.newRawUri("영수증",receiptCapture));
            a.startActivityForResult(intent,PICK_RECEIPT_CAMERA);
        } catch (IOException | RuntimeException unavailable) {
            ReceiptCameraProvider.discard(a,receiptCapture);receiptCapture=null;picked=null;
            a.toast("카메라를 열 수 없어요. 사진을 첨부해 주세요.");
        }
    }
    private void comments(JSONObject club, String groupId, JSONObject item, String action, Runnable done) {
        comments(club,groupId,item,action,done,true);
    }
    private void comments(JSONObject club,String groupId,JSONObject item,String action,Runnable done,boolean writable) {
        LinearLayout fields = form();
        LinearLayout composer = a.col();
        String[] parent = {""};
        TextView target = a.link("",RED,()->{});
        a.limit(target,2);
        target.setVisibility(View.GONE);
        target.setOnClickListener(v->{parent[0]="";target.setVisibility(View.GONE);});
        composer.addView(target,MATCH,WRAP);
        EditText copy = field(composer, "댓글 입력", 1000);
        List<JSONObject> entries = MainActivity.rows(item.optJSONArray("comments"));
        List<JSONObject> ordered = new ArrayList<>();
        for(JSONObject root:entries){
            if(!root.optString("parentId").isEmpty())continue;
            ordered.add(root);
            for(JSONObject child:entries)if(root.optString("id").equals(child.optString("parentId")))ordered.add(child);
        }
        for(JSONObject comment:entries)if(!ordered.contains(comment))ordered.add(comment);
        for (JSONObject comment : ordered) {
            String uid = comment.optString("authorId");
            String parentId = comment.optString("parentId");
            String author = name(club, uid);
            String text = comment.optString("body", "삭제된 댓글");
            LinearLayout thread = a.col();
            thread.setPadding(a.dp(parentId.isEmpty()?0:20),a.dp(8),0,a.dp(4));
            TextView line = a.txt((parentId.isEmpty() ? "" : "↳ ") + author + "  " + text,14,INK,false);
            thread.addView(line,MATCH,WRAP);
            LinearLayout actions = a.row();
            if(writable && !"former-member".equals(uid)) {
                actions.addView(a.link("답글 쓰기",TEAL,()->{
                    parent[0]=parentId.isEmpty()?comment.optString("id"):parentId;
                    target.setText(author+"님에게 답글 · 취소 ×");
                    target.setVisibility(View.VISIBLE);
                    copy.requestFocus();
                    copy.post(()->a.getSystemService(android.view.inputmethod.InputMethodManager.class)
                        .showSoftInput(copy,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT));
                }),WRAP,WRAP);
            }
            if (!user.id.equals(uid) && !"former-member".equals(uid)) {
                actions.addView(a.link("신고", GRAY, () -> report(comment, "COMMENT")),WRAP,WRAP);
            }
            if(actions.getChildCount()>0)thread.addView(actions,MATCH,WRAP);
            fields.addView(thread,MATCH,WRAP);
        }
        if(!writable){
            ScrollView scroll=new ScrollView(a);scroll.addView(fields,MATCH,WRAP);
            NativeDialogs.builder(a).setTitle("댓글").setView(scroll).setPositiveButton("닫기",null).show();return;
        }
        fields.addView(composer,MATCH,WRAP);
        editor("댓글", "등록", fields, dialog -> {
            String value = copy.getText().toString().trim();
            if (value.isEmpty()) { copy.setError("댓글을 입력해 주세요."); return; }
            JSONObject data=object("postId",item.optString("id"),"id",key(),"body",value,"activityId",item.optString("activityId"));
            if(!parent[0].isEmpty())put(data,"parentId",parent[0]);
            command(groupId,action,data,()->{dialog.dismiss();done.run();});
        });
    }
    private void photoOption(LinearLayout page, String path, String icon, String title, String description, Runnable open) {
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
        row.addView(a.icon("chevronright", 17, MID));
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
        AlertDialog.Builder builder = NativeDialogs.builder(a).setTitle(title).setView(scroll).setPositiveButton("닫기", null);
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
        loading(page,"가입 신청을 불러오는 중…");
        final boolean[] loaded={false};
        boolean[] processed = {false};
        refresh = () -> {
            if (busy) { changed(); return; }
            busy = true;
            run(() -> {
                JSONObject group = groups(groupId).optJSONObject(0);
                if (group == null || !canManageGroup(group)) throw new NativeAccount.Failure(403);
                return MainActivity.rows(group.optJSONArray("applications"));
            }, requests -> {
                busy = false;loaded[0]=true;
                showApplications(page, groupId, requests, processed);
            }, error -> {
                busy = false;
                if (error instanceof NativeAccount.Failure && ((NativeAccount.Failure) error).status == 403) {
                    loaded[0]=false;page.removeAllViews();
                    note(page, "모임장과 매니저가 가입 신청을 관리할 수 있어요.");
                } else retry(page, error,loaded);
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
                        () -> NativeDialogs.builder(a).setTitle(applicant + "님의 가입 신청")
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
        LinearLayout headingBlock=a.col();
        a.header.removeView(heading);
        headingBlock.addView(heading,MATCH,WRAP);
        TextView groupHeading=a.limit(a.txt("",12,GRAY,false),1);
        groupHeading.setVisibility(View.GONE);
        headingBlock.addView(groupHeading,MATCH,WRAP);
        a.header.addView(headingBlock,1,a.fill());
        LinearLayout nav=a.col();body.addView(nav,MATCH,WRAP);
        LinearLayout page = a.scroll(body);
        loading(page,itinerary?"방문 일정을 불러오는 중…":"약속을 불러오는 중…");
        final boolean[] loaded={false};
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
                JSONObject result=object("club",club,"event",event,"toolFeed",feed);
                boolean missing=false;
                String venueId=event.optString("venuePlaceId");
                if(venueId.startsWith("kakao-")&&a.find("places",venueId)==null)missing=true;
                JSONArray candidateIds=event.optJSONArray("placeCandidateIds");
                if(candidateIds!=null)for(int i=0;i<candidateIds.length();i++){
                    String id=candidateIds.optString(i);if(id.startsWith("kakao-")&&a.find("places",id)==null)missing=true;
                }
                if(missing)try{put(result,"placeCatalog",user.places());}catch(IOException | JSONException ignored){}
                return result;
            }, result -> {
                busy = false;loaded[0]=true;
                if(result.has("placeCatalog"))a.replaceCatalog(result.optJSONArray("placeCatalog"));
                page.removeAllViews();
                JSONObject club=result.optJSONObject("club"),event=result.optJSONObject("event"),feed=result.optJSONObject("toolFeed");
                heading.setText(event.optString("title"));
                if (!isStandalone(club)) {
                    groupHeading.setText(club.optString("name"));
                    groupHeading.setVisibility(View.VISIBLE);
                    a.tappable(headingBlock,()->a.go("shared-group:"+groupId));
                }
                showRoomTabs(nav,groupId,activityId,itinerary?1:0);
                if(itinerary)activityRoute(page,club,event);
                else {
                    activityDetail(page,club,event,feed);
                    tools.update(club,event,feed,roomWritable(club,event));
                    appToolLink(page,tools);
                }
            }, ex -> {
                busy = false;
                int status = ex instanceof NativeAccount.Failure ? ((NativeAccount.Failure) ex).status : 0;
                if (status == 403 || status == 404) {
                    loaded[0]=false;page.removeAllViews();
                    note(page, "지금은 볼 수 없는 약속이에요.");
                    page.addView(a.btn("내 모임으로", false, () -> a.go("mine")), MATCH, WRAP);
                } else {
                    retry(page, ex,loaded);
                }
            });
        };
        refresh.run();
    }

    private void activityDetail(LinearLayout page, JSONObject club, JSONObject event, JSONObject feed) {
        String groupId = club.optString("id");
        String activityId = event.optString("id");
        String date = event.optString("date");
        String endDate = event.optString("endDate");
        String time = event.optString("startTime");
        String endTime = event.optString("endTime");
        String dateLabel = date.isEmpty() ? "날짜 미정" : displayDay(date);
        if (!time.isEmpty()) dateLabel += " · " + time;
        if (!endDate.isEmpty() && !endDate.equals(date)) dateLabel += "\n~ " + displayDay(endDate);
        if (!endTime.isEmpty()) dateLabel += " " + (endDate.isEmpty() || endDate.equals(date) ? "– " : "") + endTime;
        a.gap(page,8);
        appointmentNotice(page,activityId,feed);
        LinearLayout overview=a.row();overview.setGravity(Gravity.TOP);
        LinearLayout facts=a.col();overview.addView(facts,a.fill());
        String phase=appointmentState(event);
        if(phase.isEmpty()) phase=date.isEmpty()?"함께 정하는 중":upcoming(event)?"다가오는 약속":"지난 약속";
        LinearLayout stateRow=a.row();
        stateRow.addView(a.txt(phase,12,GRAY,false),a.fill());
        if(canEditPlan(club,event))stateRow.addView(a.link("약속 수정",TEAL,()->editAppointment(club,event)));
        facts.addView(stateRow,MATCH,WRAP);
        a.gap(facts,8);
        LinearLayout schedule=a.row();schedule.setGravity(Gravity.TOP);
        schedule.addView(a.icon("calendardays",18,INK));a.gap(schedule,8);
        String readableDate=dateLabel.replaceAll("(\\d+월) (\\d+일)", "$1\u00a0$2").replace(" (","\u00a0(")
            .replaceAll("(\\d{1,2}:\\d{2}) – (\\d{1,2}:\\d{2})", "$1\u00a0–\u00a0$2");
        schedule.addView(a.txt(readableDate,16,INK,true),a.fill());
        facts.addView(schedule,MATCH,WRAP);

        JSONObject venue = a.find("places", event.optString("venuePlaceId"));
        String meetingPoint = event.optString("meetingPoint");
        if (meetingPoint.isEmpty() && venue != null) meetingPoint = venue.optString("name");
        String stopName=meetingPoint.replaceFirst("\\s*·\\s*(?:[01]?\\d|2[0-3]):[0-5]\\d$", "").trim();
        boolean seededExit=venue==null&&event.optString("venuePlaceId").isEmpty()&&Double.isNaN(event.optDouble("lat"))
            && groupId.equals("sample-family-busan")&&activityId.equals("sample-family-next")&&stopName.equals("부산역 2번 출구");
        // Catalog-backed venues already have a separate address line.
        final String destination = venue!=null && "KAKAO".equals(venue.optString("source")) ? venue.optString("name",stopName)
            : stopName.isEmpty() ? "장소 미정" : stopName;
        double lat=venue!=null?venue.optDouble("lat"):seededExit?35.11500762086877:event.optDouble("lat");
        double lng=venue!=null?venue.optDouble("lng"):seededExit?129.0410821453515:event.optDouble("lng");
        boolean located = lat > 0 && lat < 90 && lng > 0 && lng < 180;
        LinearLayout meeting=a.row();a.pad(meeting,0,4);
        meeting.addView(a.icon("mappin",16,GRAY));a.gap(meeting,8);
        meeting.addView(a.txt(destination,14,GRAY,false),a.fill());
        if (located) {
            a.gap(meeting,4);meeting.addView(a.icon("navigation",15,INK));
            meeting.setMinimumHeight(a.dp(44));
            a.tappable(meeting,()->MeetingMap.open(a,destination,lat,lng));
        }
        facts.addView(meeting,MATCH,WRAP);
        String cover=event.optString("cover");
        if(PHOTO_PATH.matcher(cover).matches()) {
            int size=Math.max(68,Math.min(88,Math.round(a.getResources().getConfiguration().screenWidthDp*.21f)));
            ImageView picture=photoView(ImageView.ScaleType.CENTER_CROP,9,"약속 대표 사진");
            a.gap(overview,12);overview.addView(picture,a.dp(size),a.dp(size));
            loadVisiblePhoto(picture,cover,a.dp(size),()->true,false);
        }
        page.addView(overview,MATCH,WRAP);
        String memo=event.optString("description");
        if(!memo.isEmpty()) {
            a.gap(page,8);
            page.addView(a.txt(memo,13,GRAY,false),MATCH,WRAP);
        }
        a.gap(page,12);
        List<JSONObject> days=MainActivity.rows(MainActivity.obj(event,"journey").optJSONArray("days"));
        JSONArray storedCandidates=event.optJSONArray("placeCandidateIds");
        boolean showsRoute=roomWritable(club,event)||!days.isEmpty()||!stopName.isEmpty()
            ||storedCandidates!=null&&storedCandidates.length()>0;
        LinearLayout routeSection=a.col();
        LinearLayout actions=a.row();
        if(showsRoute) {
            LinearLayout route=appointmentAction("지도·동선 보기","map",true,"지도·동선 보기",()->{
                if(page.getParent() instanceof ScrollView)((ScrollView)page.getParent()).smoothScrollTo(0,routeSection.getTop());
            });
            actions.addView(route,a.fill());a.gap(actions,8);
        }
        LinearLayout chat=appointmentAction("약속 대화","messagecircle",false,"약속 대화방",
            ()->a.selectSharedTab("shared-chat:"+groupId+":"+activityId));
        actions.addView(chat,a.fill());page.addView(actions,MATCH,WRAP);
        a.gap(page,20);
        a.line(page);
        a.gap(page,12);

        JSONObject participants = MainActivity.obj(event, "participants");
        int attending = 0;
        for (Iterator<String> entries = participants.keys(); entries.hasNext(); ) {
            if ("JOINED".equals(participants.optString(entries.next()))) attending++;
        }
        int capacity = event.optInt("capacity");
        LinearLayout attendance=a.row();attendance.setMinimumHeight(a.dp(32));
        attendance.addView(a.txt(upcoming(event)?"함께할까요?":"참석 현황",15,INK,true),a.fill());
        attendance.addView(a.txt((upcoming(event)?"참가 선택 ":"참석 ")+attending+(capacity>0?" / "+capacity:"")+"명",12,GRAY,false),WRAP,WRAP);
        page.addView(attendance,MATCH,WRAP);
        if (upcoming(event)) {
            a.gap(page,8);
            String selected = participants.optString(user.id);
            boolean full = capacity > 0 && attending >= capacity && !"JOINED".equals(selected);
            LinearLayout choices = a.row();
            String[] values = {"JOINED", "MAYBE", "DECLINED"};
            String[] labels = {"참석", "미정", "불참"};
            for (int i = 0; i < values.length; i++) {
                String status = values[i];
                boolean active=selected.equals(status);
                TextView option = a.btn(labels[i], active, () -> {
                    if ("JOINED".equals(status) && full) {
                        a.toast("약속 정원이 찼어요.");
                        return;
                    }
                    command(groupId, "rsvp", object("activityId", activityId, "status", status), this::changed);
                });
                option.setSelected(active);option.setTextSize(14);
                option.setBackground(active?a.bg(0xff232321,12):a.border(PAPER,12));
                if(active)a.withIcon(option,"check",WHITE,15);
                if (i > 0) a.gap(choices, 8);
                choices.addView(option, a.fill());
            }
            page.addView(choices, MATCH, WRAP);
            a.gap(page,8);
            String participationHint=isStandalone(club)?"함께할지 직접 선택해 주세요. 실제 참석·예약 완료와는 달라요."
                :"모임 가입과 별도로 이 약속의 참가를 선택해요.";
            page.addView(a.txt(participationHint,12,GRAY,false),MATCH,WRAP);
        } else {
            note(page, "CANCELLED".equals(event.optString("status")) ? "취소된 약속이에요." : "지난 약속이에요.");
        }
        a.gap(page,20);a.line(page);
        a.gap(page,12);
        if(showsRoute) {
            String address=venue!=null?venue.optString("address"):seededExit?"KTX 부산역 · 부산 동구 중앙대로 206":event.optString("address");
            String itinerary="shared-itinerary:"+groupId+":"+activityId;
            appointmentRouteSummary(routeSection,club,event,destination,address,located?()->MeetingMap.open(a,destination,lat,lng):null,days,itinerary);
            page.addView(routeSection,MATCH,WRAP);a.gap(page,16);a.line(page);
        }
        a.gap(page,16);
        page.addView(a.txt("약속 관리",17,INK,true),MATCH,WRAP);
        a.gap(page,4);
        a.option(page,"wallet","비용 정산","AI 예상 예산 · 지출·예치금 · 정산 달력",()->a.go("shared-settlement:"+groupId+":"+activityId));
        JSONObject temporary=club.optJSONObject("temporaryRoom");
        if (temporary != null && user.id.equals(club.optString("ownerId"))) {
            boolean archived=club.optBoolean("archived"),trashed="TRASH".equals(temporary.optString("disposition"));
            if (!archived && upcoming(event)) { a.line(page);a.option(page,"share2","약속 초대","초대 링크를 보낼 수 있어요.",()->inviteOneOff(club,event)); }
            if (!trashed) { a.line(page);a.option(page,"clock","종료·기록 관리",archived ? "보관된 기록" : "보관 또는 휴지통 이동",()->endOneOff(club,event)); }
        }
    }
    private LinearLayout appointmentAction(String title,String icon,boolean primary,String description,Runnable action){
        LinearLayout button=a.row();button.setGravity(Gravity.CENTER);button.setMinimumHeight(a.dp(48));
        a.pad(button,8,8);button.setBackground(primary?a.bg(INK,8):a.border(WHITE,8));
        int color=primary?WHITE:INK;
        button.addView(a.icon(icon,17,color));a.gap(button,6);
        TextView label=a.limit(a.txt(title,14,color,true),2);label.setGravity(Gravity.CENTER);
        label.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        button.addView(label,WRAP,WRAP);button.setContentDescription(description);
        a.tappable(button,action);
        return button;
    }
    private void appointmentNotice(LinearLayout page,String activityId,JSONObject feed) {
        List<JSONObject> notices=MainActivity.rows(feed.optJSONArray("posts"));
        notices.removeIf(post->!activityId.equals(post.optString("activityId"))||!"NOTICE".equals(post.optString("category"))||post.optBoolean("deleted"));
        if(notices.isEmpty())return;
        JSONObject latest=notices.get(0);
        LinearLayout notice=a.row();notice.setMinimumHeight(a.dp(44));
        notice.addView(a.icon("bell",16,INK));a.gap(notice,8);
        notice.addView(a.limit(a.txt(latest.optString("title","공지"),14,INK,true),2),a.fill());a.gap(notice,8);
        notice.addView(a.txt("공지 "+notices.size(),12,GRAY,false));a.gap(notice,6);
        ImageView arrow=a.icon("chevrondown",16,GRAY);notice.addView(arrow);
        LinearLayout content=a.col();content.setVisibility(View.GONE);
        for(int i=0;i<notices.size();i++) {
            JSONObject item=notices.get(i);
            if(i>0)content.addView(a.txt(item.optString("title"),14,INK,true));
            note(content,item.optString("body"));
        }
        a.tappable(notice,()->{
            boolean expanded=content.getVisibility()==View.VISIBLE;
            content.setVisibility(expanded?View.GONE:View.VISIBLE);
            arrow.setRotation(expanded?0f:180f);notice.setSelected(!expanded);
        });
        page.addView(notice,MATCH,WRAP);page.addView(content,MATCH,WRAP);
        a.line(page);a.gap(page,12);
    }
    private void appointmentRouteSummary(LinearLayout section,JSONObject club,JSONObject event,String destination,String address,Runnable directions,List<JSONObject> days,String itinerary) {
        boolean writable=roomWritable(club,event)&&joined(club);
        LinearLayout headingRow=a.section(section,"장소와 동선",null,null);
        if(writable) {
            ImageView addPlace=a.action("mappinned","이 약속에 장소 담기",()->appointmentPlacePicker(club,event,false));
            addPlace.setColorFilter(WHITE);addPlace.setBackground(a.bg(INK,10));headingRow.addView(addPlace);
        }
        a.gap(section,8);
        LinearLayout venue=a.row();a.pad(venue,12,12);venue.setBackground(a.border(LIGHT,12));
        venue.addView(a.icon("mappin",19,GRAY));a.gap(venue,8);
        LinearLayout place=a.col();place.addView(a.txt("만나는 장소",12,GRAY,false));a.gap(place,4);
        place.addView(a.txt(destination,15,INK,true));
        if(!address.isEmpty()){a.gap(place,4);place.addView(a.txt(address,12,GRAY,false));}
        venue.addView(place,a.fill());
        if(directions!=null)venue.addView(a.action("navigation",destination+" · 길찾기",directions));
        section.addView(venue,MATCH,WRAP);a.gap(section,8);
        String venueId=event.optString("venuePlaceId");
        if(joined(club)&&!venueId.isEmpty()&&a.find("places",venueId)!=null){
            section.addView(a.btn("장소 후기·메뉴",false,()->a.venueKnowledge().assessment(club.optString("id"),event.optString("id"),venueId,destination,()->{
                nextReviewRoute="shared-board:"+club.optString("id")+":"+event.optString("id");nextReviewPlace=venueId;
                a.selectSharedTab(nextReviewRoute);
            })),MATCH,WRAP);a.gap(section,8);
        }
        if(writable) {
            boolean ai=a.placeSearchUsesAI();
            TextView recommend=a.btn(ai?"AI로 만날 장소 찾기":"만날 장소 검색",false,()->appointmentPlacePicker(club,event,ai));
            recommend.setTextSize(14);recommend.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
            a.withIcon(recommend,ai?"sparkles":"search",INK,17);
            section.addView(recommend,MATCH,WRAP);a.gap(section,12);
        }
        int routeCount=0;
        for(JSONObject day:days)routeCount+=MainActivity.rows(day.optJSONArray("places")).size();
        JSONArray candidateIds=event.optJSONArray("placeCandidateIds");
        Set<String> candidateKeys=new LinkedHashSet<>();
        if(candidateIds!=null)for(int i=0;i<candidateIds.length();i++){
            String id=candidateIds.optString(i);if(!id.isEmpty())candidateKeys.add(id);
        }
        LinearLayout routePanel=a.col(),candidatePanel=a.col(),tabs=a.row();
        boolean hasVisits=routeCount>0;
        TextView visits=a.link("방문 동선 "+routeCount,INK,()->{}),candidates=a.link("후보 장소 "+candidateKeys.size(),GRAY,()->{});
        viewsForAppointmentRouteTabs(tabs,visits,candidates,routePanel,candidatePanel,hasVisits);
        visits.setEnabled(hasVisits);
        section.addView(tabs,MATCH,WRAP);a.line(section);a.gap(section,12);
        section.addView(routePanel,MATCH,WRAP);section.addView(candidatePanel,MATCH,WRAP);
        int candidateVisible=0;
        for(String id:candidateKeys) {
            JSONObject candidate=a.find("places",id);
            if(candidate==null)continue;
            candidateVisible++;
            candidatePanel.addView(appointmentPlaceRow(candidate,null,0),MATCH,WRAP);a.line(candidatePanel);
        }
        if(candidateVisible==0)note(candidatePanel,"아직 확인할 후보 장소가 없어요.");
        if(candidateVisible<candidateKeys.size())note(candidatePanel,"일부 후보 장소의 현재 정보를 불러오지 못했어요.");
        for(int i=0;i<Math.min(days.size(),2);i++){
            JSONObject day=days.get(i);String label="DAY "+day.optInt("day",i+1);
            List<JSONObject> stops=activityStops(day);JSONArray positions=positionsOf(stops);
            boolean preview=positions.length()>0&&positions.length()<=32&&positions.length()==stops.size();
            LinearLayout card=a.col();card.setBackground(a.border(WHITE,12));card.setClipToOutline(true);
            LinearLayout heading=a.col();a.pad(heading,12,8);heading.addView(dayHeading(day,label,stops.size()),MATCH,WRAP);
            card.addView(heading,MATCH,WRAP);
            Runnable openMap=()->MeetingMap.openDay(a,label+" 동선",positions);
            if(preview){
                card.addView(new NativeDayPreview(a,positions,label,openMap),MATCH,WRAP);
            }
            LinearLayout details=a.col();a.pad(details,12,0);
            if(positions.length()>0){
                TextView map=a.link(label+" 동선 지도",INK,openMap);
                map.setTextSize(13);map.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);a.pad(map,0,8);a.withIcon(map,"map",INK,16);
                details.addView(map,MATCH,WRAP);
            }
            List<JSONObject> visitsForDay=MainActivity.rows(day.optJSONArray("places"));
            for(int stopIndex=0;stopIndex<Math.min(stops.size(),3);stopIndex++){
                a.line(details);
                details.addView(appointmentPlaceRow(stops.get(stopIndex),visitsForDay.get(stopIndex),stopIndex+1),MATCH,WRAP);
            }
            if(stops.size()>3)details.addView(a.txt("외 "+(stops.size()-3)+"곳",12,GRAY,false));
            a.gap(details,8);card.addView(details,MATCH,WRAP);
            routePanel.addView(card,MATCH,WRAP);a.gap(routePanel,12);
        }
        if(days.size()>2)routePanel.addView(a.link("전체 "+days.size()+"일 동선 보기",INK,()->a.selectSharedTab(itinerary)),MATCH,WRAP);
    }
    private void viewsForAppointmentRouteTabs(LinearLayout tabs,TextView visits,TextView candidates,LinearLayout routePanel,LinearLayout candidatePanel,boolean initialRoute) {
        View routeLine=new View(a),candidateLine=new View(a);
        LinearLayout routeTab=a.col(),candidateTab=a.col();
        visits.setTextSize(14);candidates.setTextSize(14);
        routeTab.addView(visits,MATCH,a.dp(44));routeTab.addView(routeLine,MATCH,a.dp(2));
        candidateTab.addView(candidates,MATCH,a.dp(44));candidateTab.addView(candidateLine,MATCH,a.dp(2));
        tabs.addView(routeTab,a.fill());a.gap(tabs,8);tabs.addView(candidateTab,a.fill());
        Consumer<Boolean> showRoute=active->{
            routePanel.setVisibility(active?View.VISIBLE:View.GONE);candidatePanel.setVisibility(active?View.GONE:View.VISIBLE);
            routeLine.setBackgroundColor(active?INK:Color.TRANSPARENT);candidateLine.setBackgroundColor(active?Color.TRANSPARENT:INK);
            visits.setTextColor(active?INK:GRAY);candidates.setTextColor(active?GRAY:INK);
            visits.setSelected(active);candidates.setSelected(!active);
        };
        visits.setOnClickListener(v->showRoute.accept(true));candidates.setOnClickListener(v->showRoute.accept(false));
        showRoute.accept(initialRoute);
    }
    private LinearLayout appointmentPlaceRow(JSONObject place,JSONObject visit,int number) {
        LinearLayout row=a.row();row.setMinimumHeight(a.dp(52));a.pad(row,0,8);
        String title=place.optString("name","장소"),id=place.optString("id");
        if(number>0) {
            TextView badge=a.txt(String.valueOf(number),12,RED,true);badge.setGravity(Gravity.CENTER);badge.setBackground(a.bg(LIGHT,13));
            badge.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            row.addView(badge,a.dp(24),a.dp(24));
        } else row.addView(a.photo(place.optString("image"),56,8),a.dp(56),a.dp(56));
        a.gap(row,8);
        LinearLayout text=a.col();String category=a.placeLabel(place);
        String meta=visit==null?category:(visit.optString("time").isEmpty()?"시각 미정":visit.optString("time"))+" · "+category;
        text.addView(a.txt(meta,12,GRAY,false),MATCH,WRAP);a.gap(text,4);
        text.addView(a.txt(title,14,INK,true),MATCH,WRAP);
        String address=place.optString("address");if(address.isEmpty())address=place.optString("area");
        if(!address.isEmpty()){a.gap(text,4);text.addView(a.txt(address,12,GRAY,false),MATCH,WRAP);}
        row.addView(text,a.fill());
        double lat=place.optDouble("lat"),lng=place.optDouble("lng");
        boolean located=hasRouteLocation(lat,lng);
        Runnable openDirections=()->MeetingMap.open(a,title,lat,lng);
        if(a.find("places",id)!=null)a.tappable(text,()->a.go("place:"+id));
        else if(located)a.tappable(text,openDirections);
        if(located)row.addView(a.action("navigation",title+" · 길찾기",openDirections));
        return row;
    }
    private boolean canEditPlan(JSONObject club,JSONObject event){
        return joined(club)&&roomWritable(club,event)&&(user.id.equals(club.optString("ownerId"))
            ||has(club.optJSONArray("managerIds"),user.id)||user.id.equals(event.optString("leadId"))||has(event.optJSONArray("editorIds"),user.id));
    }
    private void editAppointment(JSONObject club,JSONObject event){
        if(!canEditPlan(club,event))return;
        String group=club.optString("id"),id=event.optString("id");
        LinearLayout form=form();
        EditText title=labeledField(form,"약속 이름","약속 이름",180);
        title.setText(event.optString("title"));
        EditText day=labeledField(form,"날짜","날짜 선택",10),time=labeledField(form,"시작 시간","시간 선택",5);
        day.setFocusable(false);time.setFocusable(false);
        day.setText(event.optString("date"));time.setText(event.optString("startTime"));
        day.setOnClickListener(v->{
            LocalDate d=day.length()==0?MainActivity.today():LocalDate.parse(day.getText());
            new android.app.DatePickerDialog(a,(p,y,m,n)->day.setText(LocalDate.of(y,m+1,n).toString()),d.getYear(),d.getMonthValue()-1,d.getDayOfMonth()).show();
        });
        time.setOnClickListener(v->pickTime(time.getText().toString(),time::setText));
        EditText meeting=labeledField(form,"만나는 장소","예: 역 2번 출구",300);
        meeting.setText(event.optString("meetingPoint"));
        EditText description=labeledField(form,"안내","참석자에게 전할 내용",5000);
        description.setSingleLine(false);description.setMaxLines(6);description.setText(event.optString("description"));
        note(form,"날짜를 변경하면 방문 일정도 같은 일수만큼 이동해요. 장소를 직접 입력하면 기존 지도 연결이 해제돼요.");
        TextView cancel=a.link("약속 취소하기",RED,()->{});form.addView(cancel,MATCH,WRAP);
        AlertDialog editor=editor("약속 수정","저장",form,dialog->{
            String value=title.getText().toString().trim(),date=day.getText().toString(),start=time.getText().toString();
            if(value.isEmpty()){title.setError("약속 이름을 입력해 주세요.");return;}
            if(!date.isEmpty()&&LocalDate.parse(date).isBefore(MainActivity.today())){day.setError("오늘 이후 날짜를 선택해 주세요.");return;}
            String old=event.optString("date"),end=event.optString("endDate");
            long delta=old.isEmpty()||date.isEmpty()?0:java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(old),LocalDate.parse(date));
            if(!end.isEmpty())end=LocalDate.parse(end).plusDays(delta).toString();
            if(!start.isEmpty()&&!event.optString("endTime").isEmpty()&&(end.isEmpty()||end.equals(date))&&start.compareTo(event.optString("endTime"))>0){
                time.setError("종료 시간보다 이른 시각을 선택해 주세요.");return;
            }
            String place=meeting.getText().toString().trim();
            JSONObject data=object("activityId",id,"revision",event.optInt("revision"),"title",value,"date",date,"endDate",end,
                "meetingPoint",place,"description",description.getText().toString().trim(),"startTime",start);
            for(String field:new String[]{"capacity","endTime","kind"})if(!event.isNull(field))put(data,field,event.opt(field));
            if(place.equals(event.optString("meetingPoint"))&&!event.optString("venuePlaceId").isEmpty())put(data,"venuePlaceId",event.optString("venuePlaceId"));
            command(group,"edit-appointment",data,()->{dialog.dismiss();a.toast("약속을 수정했어요.");changed();});
        });
        cancel.setOnClickListener(v->confirm("약속을 취소할까요? 참석자가 더 이상 참여하거나 대화할 수 없어요.","약속 취소",()->
            command(group,"appointment-status",object("activityId",id,"revision",event.optInt("revision"),"status","CANCELLED"),
                ()->{editor.dismiss();a.toast("약속을 취소했어요.");changed();})));
    }
    private void pickTime(String value,Consumer<String> selected){
        LocalTime time=value.matches("(?:[01]\\d|2[0-3]):[0-5]\\d")?LocalTime.parse(value):LocalTime.of(12,0);
        new android.app.TimePickerDialog(a,(p,h,m)->selected.accept(String.format(Locale.ROOT,"%02d:%02d",h,m)),time.getHour(),time.getMinute(),true).show();
    }
    private void visitAction(JSONObject club,JSONObject event,JSONObject data,Runnable done){
        if(!canEditPlan(club,event))return;
        put(data,"activityId",event.optString("id"));put(data,"expectedRevision",event.optInt("revision"));
        command(club.optString("id"),"activity-place",data,()->{done.run();changed();});
    }
    private void addVisit(JSONObject club,JSONObject event,String day,String id,AlertDialog picker){
        JSONObject data=object("type","ADD_STOP","placeId",id);
        if(!day.isEmpty())put(data,"dayId",day);
        visitAction(club,event,data,()->{if(picker!=null)picker.dismiss();a.toast("방문 동선에 추가했어요.");});
    }
    private void selectVisitDay(JSONObject club,JSONObject event,String id,AlertDialog picker){
        List<JSONObject> days=MainActivity.rows(MainActivity.obj(event,"journey").optJSONArray("days"));
        if(days.size()<=1){addVisit(club,event,"",id,picker);return;}
        String[] labels=new String[days.size()];
        for(int i=0;i<days.size();i++)labels[i]="DAY "+(i+1)+"  "+days.get(i).optString("date");
        NativeDialogs.builder(a).setTitle("방문할 날짜").setItems(labels,(d,i)->{
            String day=days.get(i).optString("dayId");
            addVisit(club,event,day.isEmpty()?"day:"+i:day,id,picker);
        }).setNegativeButton("취소",null).show();
    }
    private void pickVisit(JSONObject club,JSONObject event,String day){
        LinkedHashSet<String> ids=new LinkedHashSet<>();
        ids.add(event.optString("venuePlaceId"));
        JSONArray candidates=event.optJSONArray("placeCandidateIds");
        if(candidates!=null)for(int i=0;i<candidates.length();i++)ids.add(candidates.optString(i));
        List<String> labels=new ArrayList<>(),places=new ArrayList<>();
        labels.add("장소 검색");labels.add("카카오 업체 검색");
        for(String id:ids){
            if(id.isEmpty())continue;
            JSONObject place=a.find("places",id);
            if(place!=null){places.add(id);labels.add(place.optString("name")+" · "+(id.equals(event.optString("venuePlaceId"))?"만날 곳":"후보"));}
        }
        NativeDialogs.builder(a).setTitle("방문 장소 추가").setItems(labels.toArray(new String[0]),(d,i)->{
            if(i==0)appointmentPlacePicker(club,event,false,day);
            else if(i==1)a.businessSearch().pick("",club.optString("id"),"동선에 추가",place->addVisit(club,event,day,place.optString("id"),null));
            else addVisit(club,event,day,places.get(i-2),null);
        }).setNegativeButton("취소",null).show();
    }
    private void visitMenu(JSONObject club,JSONObject event,String day,List<JSONObject> stops,int index){
        JSONObject stop=stops.get(index);
        List<String> items=new ArrayList<>();List<Runnable> actions=new ArrayList<>();
        java.util.function.BiConsumer<String,Object> change=(type,value)->{
            JSONObject data=object("dayId",day,"visitId",stop.optString("visitId"),"type",type);
            if(value!=null)put(data,"MOVE_STOP".equals(type)?"direction":"time",value);
            visitAction(club,event,data,()->a.toast("동선을 수정했어요."));
        };
        items.add("방문 시간 설정");actions.add(()->pickTime(stop.optString("time"),time->change.accept("SET_STOP_TIME",time)));
        if(!stop.optString("time").isEmpty()){items.add("방문 시간 지우기");actions.add(()->change.accept("SET_STOP_TIME",""));}
        if(index>0&&!stops.get(index-1).optBoolean("bookingFixed")){items.add("위로 이동");actions.add(()->change.accept("MOVE_STOP",-1));}
        if(index+1<stops.size()&&!stops.get(index+1).optBoolean("bookingFixed")){items.add("아래로 이동");actions.add(()->change.accept("MOVE_STOP",1));}
        items.add("동선에서 빼기");actions.add(()->confirm("동선에서 이 장소를 뺄까요?","빼기",()->change.accept("REMOVE_STOP",null)));
        NativeDialogs.builder(a).setTitle(stop.optString("name")).setItems(items.toArray(new String[0]),(d,i)->actions.get(i).run()).setNegativeButton("닫기",null).show();
    }
    private void appointmentPlacePicker(JSONObject club,JSONObject event,boolean ai) {
        appointmentPlacePicker(club,event,ai,null);
    }
    private void appointmentPlacePicker(JSONObject club,JSONObject event,boolean ai,String routeDay) {
        if(!joined(club)||!roomWritable(club,event))return;
        boolean canEdit=canEditPlan(club,event);
        if(routeDay!=null&&!canEdit)return;
        LinearLayout fields=form();a.gap(fields,8);
        EditText query=field(fields,ai?"지역과 원하는 장소를 입력하세요":"장소 이름·지역·주소 검색",120);
        if(ai&&!club.optString("region").isEmpty()){
            query.setText(club.optString("region")+" ");query.setSelection(query.length());
        }
        String[] selectedKind={""}; int[] generation={0};
        TextView category=a.btn("업종 자동 선택",false,()->{});category.setTextSize(13);fields.addView(category,MATCH,WRAP);a.gap(fields,8);
        NativePlaceDistance distance=new NativePlaceDistance(a);
        Runnable[] conditionChanged={()->{}};
        distance.addControls(fields,()->conditionChanged[0].run());a.gap(fields,8);
        TextView search=a.btn(ai?"장소 추천받기":"검색",true,()->{});fields.addView(search,MATCH,WRAP);
        a.gap(fields,8);
        TextView kakao=a.btn("카카오 업체 검색",false,()->{});fields.addView(kakao,MATCH,WRAP);
        LinearLayout results=a.col();fields.addView(results,MATCH,WRAP);
        conditionChanged[0]=()->{generation[0]++;search.setEnabled(true);results.removeAllViews();note(results,"변경한 조건으로 다시 검색해 주세요.");};
        String[] categoryCodes={"","FOOD","CAFE","STAY","LANDMARK","CULTURE","LEISURE","SHOP"};
        String[] categoryLabels={"업종 자동 선택","음식점","카페","숙소","명소","문화시설","레저","쇼핑"};
        category.setOnClickListener(view->NativeDialogs.builder(a).setTitle("추천할 업종").setItems(categoryLabels,(sheet,index)->{
            selectedKind[0]=categoryCodes[index];category.setText(categoryLabels[index]);conditionChanged[0].run();
        }).setNegativeButton("닫기",null).show());
        ScrollView scroll=new ScrollView(a);scroll.addView(fields,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(a).setTitle(routeDay!=null?"방문 장소 추가":ai?"AI로 만날 장소 찾기":"이 약속에 장소 담기")
            .setView(scroll).setNegativeButton("닫기",null).show();
        String groupId=club.optString("id"), selectionLabel=routeDay!=null?"동선에 추가":canEdit?"이 장소 선택":"후보에 담기";
        Consumer<JSONObject> choose=place->{
            String id=place.optString("id");
            if(routeDay!=null){addVisit(club,event,routeDay,id,dialog);return;}
            if(!canEdit){chooseAppointmentPlace(club,event,id,"ADD_CANDIDATE",dialog);return;}
            NativeDialogs.builder(a).setTitle(place.optString("name")).setItems(new String[]{"만날 장소로 정하기","후보로 제안하기","방문 동선에 추가"},(d,index)->{
                if(index==2)selectVisitDay(club,event,id,dialog);
                else chooseAppointmentPlace(club,event,id,index==0?"SET_VENUE":"ADD_CANDIDATE",dialog);
            }).setNegativeButton("취소",null).show();
        };
        kakao.setOnClickListener(v->a.businessSearch().pick(query.getText().toString().trim(),groupId,selectionLabel,choose));
        if(ai){a.gap(fields,8);TextView grounded=a.btn("후기·정산 근거로 추천",true,()->a.venueKnowledge().show(query.getText().toString(),selectedKind[0],groupId,event.optString("id"),
            distance.apply(a.placeCriteria(query.getText().toString(),selectedKind[0])),id->chooseAppointmentPlace(club,event,id,canEdit?"SET_VENUE":"ADD_CANDIDATE",dialog)));
            fields.addView(grounded,fields.indexOfChild(results));}
        Runnable find=()->{
            if(!search.isEnabled())return;
            String term=query.getText().toString().trim();
            if(ai&&term.length()<2){query.setError("원하는 장소를 입력해 주세요.");return;}
            if(term.isEmpty())term=club.optString("region").trim();
            final String sentence=term;
            final PlaceRecommendation.Criteria criteria=distance.apply(a.placeCriteria(sentence,selectedKind[0]));
            ((android.view.inputmethod.InputMethodManager)a.getSystemService(Context.INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(query.getWindowToken(),0);
            final int request=++generation[0];results.removeAllViews();
            if(!criteria.issue.isEmpty()||criteria.needsOrigin()){
                note(results,!criteria.issue.isEmpty()?criteria.issue:(criteria.originHint.isEmpty()?"거리 조건에 사용할 현재 위치나 기준 장소를 선택해 주세요.":"거리 기준 장소를 골라 주세요. 요청한 위치: "+criteria.originHint));return;
            }
            search.setEnabled(false);loading(results,"조건에 맞는 장소를 찾고 있어요…");
            run(()->a.recommendedPlaces(criteria),places->{
                if(!dialog.isShowing()||generation[0]!=request)return;
                search.setEnabled(true);results.removeAllViews();places.removeIf(place->place.optBoolean("personal")||place.optString("id").isEmpty());
                if(!criteria.summary().isEmpty()){results.addView(a.txt(criteria.summary(),13,INK,true));a.gap(results,6);}
                if(!criteria.unverifiedNote().isEmpty())note(results,criteria.unverifiedNote());
                if(!criteria.searchQuery().isEmpty() && a.canSearchBusinesses()) {
                    LinearLayout live=a.col();results.addView(live,MATCH,WRAP);
                    a.businessSearch().recommend(live,criteria,groupId,choose);
                }
                a.section(results,"등록·저장 장소 "+places.size()+"곳",null,null);
                if(places.isEmpty()){note(results,"조건에 맞는 등록·저장 장소가 없어요.");return;}
                for(int i=0;i<Math.min(12,places.size());i++){
                    JSONObject place=places.get(i);String id=place.optString("id");
                    String name=place.optString("name");
                    a.gap(results,12);LinearLayout item=a.row();
                    String image=place.optString("image");
                    item.addView(a.photo(image,56,8),a.dp(56),a.dp(56));
                    a.gap(item,10);LinearLayout text=a.col();
                    text.addView(a.txt(name,14,INK,true),MATCH,WRAP);
                    String area=place.optString("area");String context=a.placeLabel(place)+(area.isEmpty()?"":" · "+area);
                    text.addView(a.txt(context,12,GRAY,false),MATCH,WRAP);
                    if(!place.optString("address").isEmpty())text.addView(a.txt(place.optString("address"),12,GRAY,false),MATCH,WRAP);
                    String measuredDistance=criteria.distanceLabel(place);if(!measuredDistance.isEmpty())text.addView(a.txt(measuredDistance,12,RED,true),MATCH,WRAP);
                    item.addView(text,a.fill());results.addView(item,MATCH,WRAP);
                    a.gap(results,8);LinearLayout choices=a.row();
                    if(routeDay!=null){
                        results.addView(a.btn("동선에 추가",true,()->addVisit(club,event,routeDay,id,dialog)),MATCH,WRAP);
                        a.gap(results,8);a.line(results);continue;
                    }
                    boolean added=has(event.optJSONArray("placeCandidateIds"),id);
                    TextView candidate=a.btn(added?"담은 후보":"후보에 담기",false,
                        ()->chooseAppointmentPlace(club,event,id,"ADD_CANDIDATE",dialog));
                    candidate.setTextSize(13);candidate.setEnabled(!added);choices.addView(candidate,a.fill());
                    if(canEdit){
                        a.gap(choices,8);boolean currentVenue=id.equals(event.optString("venuePlaceId"));
                        TextView select=a.btn(currentVenue?"만나는 장소":"만날 곳으로",true,
                            ()->chooseAppointmentPlace(club,event,id,"SET_VENUE",dialog));
                        select.setTextSize(13);select.setEnabled(!currentVenue);choices.addView(select,a.fill());
                    }
                    results.addView(choices,MATCH,WRAP);a.gap(results,8);a.line(results);
                }
            },failure->{if(dialog.isShowing()&&generation[0]==request){search.setEnabled(true);results.removeAllViews();note(results,"장소를 검색하지 못했어요. 다시 시도해 주세요.");error(failure);}});
        };
        search.setOnClickListener(view->find.run());
        query.setImeOptions(EditorInfo.IME_ACTION_SEARCH);query.setOnEditorActionListener((v,action,key)->{
            if(action==EditorInfo.IME_ACTION_SEARCH){find.run();return true;}return false;
        });
        if(!ai)find.run();
    }
    private void chooseAppointmentPlace(JSONObject club,JSONObject event,String placeId,String type,AlertDialog dialog) {
        command(club.optString("id"),"activity-place",object("activityId",event.optString("id"),"expectedRevision",event.optInt("revision"),
            "type",type,"placeId",placeId),()->{
                dialog.dismiss();a.toast("SET_VENUE".equals(type)?"만날 장소를 정했어요.":"후보 장소에 담았어요.");changed();
            });
    }
    private void appToolLink(LinearLayout page,SharedRoomTools tools){
        a.line(page);
        a.option(page,"clipboardlist","투표와 준비","후보를 고르고 할 일을 나눠요.",()->tools.open(null));
    }
    private static String displayDay(String value) {
        return displayDay(value,"M월 d일 (E)");
    }
    private static String displayDay(String value,String pattern) {
        try{return LocalDate.parse(value).format(DateTimeFormatter.ofPattern(pattern,Locale.KOREAN));}
        catch(DateTimeException invalid){return value;}
    }
    private List<JSONObject> activityStops(JSONObject day) {
        List<JSONObject> stops=new ArrayList<>();
        for(JSONObject place:MainActivity.rows(day.optJSONArray("places"))){
            JSONObject catalog=a.find("places",place.optString("id"));
            stops.add(catalog==null?place:catalog);
        }
        return stops;
    }
    private static boolean hasRouteLocation(double lat,double lng) {
        return lat>=32&&lat<=40&&lng>=123&&lng<=133;
    }
    private static JSONArray positionsOf(List<JSONObject> stops) {
        JSONArray positions=new JSONArray();
        for(JSONObject stop:stops)if(hasRouteLocation(stop.optDouble("lat"),stop.optDouble("lng")))positions.put(stop);
        return positions;
    }
    private LinearLayout dayHeading(JSONObject day,String label,int count) {
        LinearLayout heading=a.row();heading.setMinimumHeight(a.dp(24));
        heading.addView(a.txt(label,14,INK,true),WRAP,WRAP);a.gap(heading,8);
        String date=day.optString("date");
        heading.addView(a.txt((date.isEmpty()?"":date+" · ")+count+"곳",12,GRAY,false),a.fill());
        return heading;
    }
    private void activityRoute(LinearLayout page,JSONObject club,JSONObject event) {
        List<JSONObject> days=MainActivity.rows(MainActivity.obj(event,"journey").optJSONArray("days"));
        a.section(page,"일자별 방문 동선",null,null);
        boolean editable=canEditPlan(club,event);
        if(days.isEmpty()){
            if(editable){
                note(page,"만날 장소나 후보를 고르거나 새 장소를 검색해 방문 순서를 정하세요.");
                page.addView(a.btn("첫 방문 장소 추가",true,()->pickVisit(club,event,"")),MATCH,WRAP);
            }else note(page,"이 약속에 등록한 방문 동선이 없어요.");
            return;
        }
        for(int i=0;i<days.size();i++){
            JSONObject day=days.get(i);int number=day.optInt("day",i+1);
            String label="DAY "+number;
            String title=day.optString("title");
            List<JSONObject> stops=activityStops(day);
            String dayId=day.optString("dayId").isEmpty()?"day:"+i:day.optString("dayId");
            LinearLayout heading=dayHeading(day,label,stops.size());
            if(editable)heading.addView(a.link("장소 추가",TEAL,()->pickVisit(club,event,dayId)));
            page.addView(heading,MATCH,WRAP);
            if(!title.isEmpty())page.addView(a.txt(title,12,GRAY,false),MATCH,WRAP);
            a.gap(page,12);
            if(stops.isEmpty()) {
                note(page,"등록한 방문 장소가 없어요.");
                continue;
            }
            LinearLayout card=a.col();a.pad(card,12,0);card.setBackground(a.border(WHITE,12));
            JSONArray positions=positionsOf(stops);
            List<JSONObject> visitDetails=MainActivity.rows(day.optJSONArray("places"));
            LinearLayout visits=a.col();
            for(int j=0;j<stops.size();j++) {
                if(j>0)a.line(visits);
                LinearLayout line=appointmentPlaceRow(stops.get(j),visitDetails.get(j),j+1);
                JSONObject stop=visitDetails.get(j);int index=j;
                if(editable&&!stop.optBoolean("bookingFixed")&&!stop.optString("visitId").isEmpty()){
                    TextView edit=a.link("편집",TEAL,()->visitMenu(club,event,dayId,visitDetails,index));
                    edit.setContentDescription(stop.optString("name")+" 방문 편집");line.addView(edit);
                }
                visits.addView(line,MATCH,WRAP);
            }
            if(positions.length()>0) {
                TextView map=a.link(label+" 동선 지도",INK,()->MeetingMap.openDay(a,label+" 동선",positions));
                a.pad(map,0,8);map.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);a.withIcon(map,"map",INK,16);
                if(positions.length()<=32&&positions.length()==stops.size())
                    card.addView(new NativeDayPreview(a,positions,label,()->MeetingMap.openDay(a,label+" 동선",positions)),MATCH,WRAP);
                card.addView(map,MATCH,WRAP);a.line(card);
            }
            card.addView(visits,MATCH,WRAP);page.addView(card,MATCH,WRAP);
            a.gap(page,16);
        }
    }
    private static boolean isStandalone(JSONObject group) {
        return group != null && "ACTIVITY".equals(group.optString("spaceType"));
    }

    private void openLedger(String group, String activity) {
        LinearLayout page = a.scroll(a.screen("비용 정산",true));
        loading(page,"비용 정산을 불러오는 중…");
        final boolean[] loaded={false};
        SharedMeetingLedger.HistoryState historyState = new SharedMeetingLedger.HistoryState();
        refresh = () -> {
            if (busy) { changed(); return; }
            busy = true;
            run(() -> (JSONObject)user.read(RPC+"settlement_ledger",object("p_group_id",group,"p_activity_id",activity)), data -> {
                busy = false;loaded[0]=true;
                page.removeAllViews();
                SharedMeetingLedger ledger = new SharedMeetingLedger(a, data,
                    (action,saved) -> command(group,"settlement",object("activityId",activity,"revision",data.optInt("revision"),"change",action),
                        () -> { saved.run(); changed(); }),
                    this::chooseReceiptPhoto,
                    this::editor, receipt -> showPhotos("영수증",new JSONArray().put(receipt),null),
                    historyState,
                    (month, ready, failed) -> run(() -> (JSONObject)user.read(RPC+"settlement_history",
                        object("p_group_id",group,"p_activity_id",activity,"p_month",month)), ready, ex -> {
                            failed.run();
                            if(ex instanceof NativeAccount.Failure && ((NativeAccount.Failure)ex).status==401)expire();
                        }),
                    activity, event -> a.go("shared-settlement:"+group+":"+event));
                ledger.show(page);
            }, ex -> { busy = false; retry(page,ex,loaded); });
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
            requestWithFeedback("초대를 확인하는 중…",()->(JSONObject)user.read(RPC+"group_invite",object("p_group_id",group,"p_token",token)),data -> {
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
        NativeDialogs.builder(a).setTitle("일회성 모임 기록").setItems(labels,(dialog,which) -> {
            String disposition=labels[which].contains("휴지통")?"TRASH":"ARCHIVE";
            confirm(labels[which]+"할까요?","확인",()->command(club.optString("id"),"close-temporary",
                object("activityId",event.optString("id"),"revision",event.optInt("revision"),"disposition",disposition),()->{
                    if("TRASH".equals(disposition)) {oneOffView=2;a.go("shared-oneoffs");}
                    else changed();
                }));
        }).show();
    }

    private LinearLayout form(){LinearLayout form=a.col();a.pad(form,20,12);return form;}
    private EditText field(LinearLayout form,String hint,int max){
        EditText input=a.input(hint,"",max);input.setContentDescription(hint);form.addView(input,MATCH,WRAP);a.gap(form,8);return input;
    }
    private EditText labeledField(LinearLayout form,String title,String hint,int max){
        form.addView(a.txt(title,13,INK,true),MATCH,WRAP);a.gap(form,4);
        EditText input=a.input(hint,"",max);input.setContentDescription(title);
        form.addView(input,MATCH,WRAP);a.gap(form,12);return input;
    }
    private AlertDialog editor(String title,String submit,LinearLayout fields,Consumer<AlertDialog> save){
        ScrollView scroll=new ScrollView(a);scroll.addView(fields,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(a).setTitle(title).setView(scroll).setNegativeButton("취소",null).setPositiveButton(submit,null).show();
        activeEditor=dialog;editorFields=fields;
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->save.accept(dialog));
        return dialog;
    }
    private void offerAutomaticPlan(AlertDialog parent,AlertDialog dialog,LinearLayout feedback,String area,
            PlaceRecommendation.Criteria criteria,List<JSONObject> ranked,Consumer<JSONObject> apply){
        if(!parent.isShowing()||!dialog.isShowing()||user!=NativeAccount.current)return;
        LinkedHashMap<String,JSONObject> stops=new LinkedHashMap<>();
        for(String kind:criteria.kinds)for(JSONObject place:ranked){
            if(stops.size()>=3)break;
            if(kind.equals(place.optString("kind"))){stops.put(place.optString("id"),place);break;}
        }
        for(JSONObject place:ranked){
            if(stops.size()>=3)break;
            stops.put(place.optString("id"),place);
        }
        Consumer<Collection<JSONObject>> use=places->{
            if(!parent.isShowing()||!dialog.isShowing()||user!=NativeAccount.current||places.isEmpty())return;
            String title=places.iterator().next().optString("name")+"에서 만나요";
            dialog.dismiss();
            apply.accept(object("region",area,"result",object("title",title),"places",new JSONArray(places),"source","AUTO"));
        };
        if(!stops.isEmpty()){
            ArrayList<String> names=new ArrayList<>();for(JSONObject place:stops.values())names.add(place.optString("name"));
            note(feedback,"등록 장소를 조건에 맞춰 정리한 자동 초안이에요. AI 응답은 포함되지 않아요.");
            feedback.addView(a.txt(String.join(" → ",names),14,INK,true),MATCH,WRAP);
            a.gap(feedback,8);
            feedback.addView(a.btn("자동 초안 적용",true,()->use.accept(stops.values())),MATCH,WRAP);
        }else note(feedback,"조건에 맞는 등록 장소가 없어요. 카카오에서 장소를 고르거나 약속 화면에서 직접 입력할 수 있어요.");
        a.gap(feedback,8);
        feedback.addView(a.btn("카카오 업체 검색",false,()->a.businessSearch().pick(criteria.searchQuery(),"","이 장소로 시작",
            place->use.accept(Collections.singletonList(place)))),MATCH,WRAP);
    }
    /** Keep the model's result editable in the creation form; publishing always requires an explicit tap. */
    private void planningEditor(AlertDialog parent,String initialRegion,String feature,String topic,Consumer<JSONObject> apply){
        LinearLayout form=form();
        boolean group="GROUP_DRAFT".equals(feature);
        EditText prompt=labeledField(form,"하고 싶은 일",group?"예: 마포구에서 맛집을 함께 탐방할 모임":"예: 해운대에서 저녁 식사하고 카페에 갈 약속",600);
        prompt.setSingleLine(false);prompt.setMinLines(2);prompt.setGravity(Gravity.TOP|Gravity.START);
        EditText region=labeledField(form,"지역 (문장에서 확인되면 자동 입력)","예: 부산 해운대구",80);
        region.setText(initialRegion);
        LinearLayout feedback=a.col();form.addView(feedback,MATCH,WRAP);
        watch(prompt,feedback::removeAllViews);watch(region,feedback::removeAllViews);
        ScrollView scroll=new ScrollView(a);scroll.addView(form,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(a).setTitle(group?"AI 모임 초안":"AI 약속 초안")
            .setView(scroll).setNegativeButton("취소",null).setPositiveButton("초안 만들기",null).show();
        TextView submit=dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        submit.setOnClickListener(v->{
            String sentence=prompt.getText().toString().trim();
            if(sentence.isEmpty()){prompt.setError("원하는 활동을 입력해 주세요.");return;}
            PlaceRecommendation.Criteria criteria=a.placeCriteria(sentence,"");
            String area=region.getText().toString().trim();
            if(area.isEmpty())area=criteria.regionLabel;
            if(area.isEmpty()){region.setError("활동 지역을 입력해 주세요.");return;}
            if(!criteria.regionLabel.isEmpty()&&!a.placeCriteria(area+" "+criteria.regionLabel,"").issue.isEmpty()){
                region.setError("문장의 지역과 선택한 지역을 확인해 주세요.");return;
            }
            final String selectedRegion=area;
            JSONObject body=object("schemaVersion",1,"requestId",key(),"feature",feature,"prompt",sentence,"region",selectedRegion);
            JSONArray topics=new JSONArray();if(!topic.isEmpty())topics.put(topic);
            if(group)put(body,"topics",topics);
            final LinkedHashMap<String,JSONObject> candidates=new LinkedHashMap<>();
            final List<JSONObject> ranked=new ArrayList<>();
            final PlaceRecommendation.Criteria scoped=group?null:a.placeCriteria(selectedRegion+" "+sentence,"");
            if(!group){
                if(!scoped.issue.isEmpty()||scoped.needsOrigin()){
                    feedback.removeAllViews();note(feedback,scoped.issue.isEmpty()?"거리 조건은 장소 추천에서 설정할 수 있어요.":scoped.issue);return;
                }
                put(body,"conditions",object("purpose","MEETUP","topics",topics));
            }
            a.dismissKeys();submit.setEnabled(false);prompt.setEnabled(false);region.setEnabled(false);
            feedback.removeAllViews();feedback.addView(NativeUi.loadingRow(a,"AI 초안을 만드는 중…"),MATCH,WRAP);
            final Runnable restore=()->{submit.setEnabled(true);prompt.setEnabled(true);region.setEnabled(true);feedback.removeAllViews();};
            knowledgeRequests.execute(()->{
                try{
                    if(!group){
                        for(JSONObject place:a.recommendedPlaces(scoped)){
                            String id=place.optString("id");
                            if(id.isEmpty()||place.optBoolean("personal"))continue;
                            ranked.add(place);
                            if("KAKAO".equals(place.optString("source")))continue;
                            candidates.put(id,place);if(candidates.size()>=60)break;
                        }
                        if(candidates.isEmpty()){
                            ui.post(()->{if(dialog.isShowing()&&user==NativeAccount.current){restore.run();offerAutomaticPlan(parent,dialog,feedback,selectedRegion,scoped,ranked,apply);}});return;
                        }
                        put(body,"eligiblePlaceIds",new JSONArray(candidates.keySet()));put(body,"dayCount",1);
                    }
                    JSONObject result=user.planningDraft(body);
                    JSONObject proposal=object("region",selectedRegion,"result",result);
                    if(result!=null&&!group){
                        JSONArray days=result.optJSONArray("days");JSONArray ids=days!=null&&days.length()==1?days.getJSONObject(0).optJSONArray("placeIds"):null;
                        JSONArray stops=new JSONArray();Set<String> seen=new HashSet<>();
                        if(ids==null||ids.length()==0||ids.length()>3)throw new IOException("Invalid appointment draft");
                        for(int i=0;i<ids.length();i++){
                            String id=ids.getString(i);JSONObject place=candidates.get(id);
                            if(place==null||!seen.add(id))throw new IOException("Unknown plan place");
                            stops.put(place);
                        }
                        put(proposal,"places",stops);
                    }
                    ui.post(()->{if(!dialog.isShowing()||!parent.isShowing()||user!=NativeAccount.current)return;restore.run();
                        if(result==null){note(feedback,"조건에 맞는 AI 초안이 없어요.");if(!group)offerAutomaticPlan(parent,dialog,feedback,selectedRegion,scoped,ranked,apply);return;}
                        dialog.dismiss();apply.accept(proposal);
                    });
                }catch(Exception ex){ui.post(()->{if(!dialog.isShowing()||user!=NativeAccount.current)return;restore.run();
                    if(ex instanceof NativeAccount.Failure&&((NativeAccount.Failure)ex).status==401){expire();return;}
                    if(!group){
                        note(feedback,"AI 초안을 받지 못했어요. 다시 시도하거나 아래에서 장소를 선택해 주세요.");
                        offerAutomaticPlan(parent,dialog,feedback,selectedRegion,scoped,ranked,apply);return;
                    }
                    if(ex instanceof NativeAccount.Failure&&((NativeAccount.Failure)ex).status==503){
                        note(feedback,"현재 AI 초안 서버를 사용할 수 없어요. 직접 입력을 이용해 주세요.");
                        if(group){
                            feedback.addView(a.btn("입력 내용으로 자동 초안 만들기",false,()->{
                                JSONObject interest=a.find("topics",topic);
                                String label=interest==null?"모임":interest.optString("label");
                                String name=selectedRegion+" "+label+" 모임";
                                if(name.length()>100)name=name.substring(0,100);
                                JSONObject draft=object("name",name,"introduction",sentence,
                                    "firstActivityIdea","가능한 날짜와 장소를 함께 정해요.");
                                dialog.dismiss();apply.accept(object("region",selectedRegion,"result",draft,"source","INPUT_DRAFT"));
                            }),MATCH,WRAP);
                            note(feedback,"입력한 문장과 관심사로 초안을 만들어요. AI가 추천한 내용은 제공되지 않아요.");
                        }
                        return;
                    }
                    note(feedback,"AI 초안을 받지 못했어요. 다시 시도하거나 직접 입력해 주세요.");});}
            });
        });
    }
    private void createGroup(){groupEditor(null);}
    private void groupEditor(JSONObject existing){
        boolean editing=existing!=null;
        if(editing&&!canManageGroup(existing))return;
        JSONObject saved=editing?existing:object();
        JSONObject previousDiscovery=MainActivity.obj(saved,"discovery");
        LinearLayout fields=form();
        TextView ai=a.btn("AI로 모임 초안 만들기",false,()->{});
        if(!editing){fields.addView(ai,MATCH,WRAP);a.gap(fields,8);}
        EditText title=labeledField(fields,"모임 이름","예: 주말 산책 모임",100);
        title.setText(saved.optString("name"));
        String[] kinds={"HOBBY","FAMILY","FRIENDS","GUIDE"};
        Spinner kind=new Spinner(a);kind.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_spinner_dropdown_item,
            new String[]{"취미·지역 모임","가족 모임","친구 모임","가이드 모임"}));
        int kindAt=Arrays.asList(kinds).indexOf(saved.optString("kind"));
        kind.setSelection(Math.max(0,kindAt));
        fields.addView(a.txt("모임 유형",13,INK,true),MATCH,WRAP);a.gap(fields,4);
        LinearLayout kindBox=a.row();a.pad(kindBox,8,0);kindBox.setBackground(a.border(WHITE,10));
        kindBox.addView(kind,MATCH,a.dp(48));fields.addView(kindBox,MATCH,WRAP);a.gap(fields,12);
        EditText region=labeledField(fields,"지역","예: 인천 미추홀구",100);
        region.setText(saved.optString("region"));
        EditText district=labeledField(fields,"시·군·구 (선택)","예: 미추홀구",100);
        district.setText(previousDiscovery.optString("district"));
        EditText neighborhood=labeledField(fields,"동·읍·면 (선택)","예: 주안동",100);
        neighborhood.setText(previousDiscovery.optString("neighborhood"));
        EditText intro=labeledField(fields,"모임 소개","함께 하고 싶은 활동을 소개해 주세요.",5000);
        intro.setText(saved.optString("introduction"));
        intro.setSingleLine(false);intro.setMinLines(2);intro.setMaxLines(4);intro.setGravity(Gravity.START|Gravity.TOP);
        List<JSONObject> topics=a.rows("topics");ArrayList<String> labels=new ArrayList<>();
        if(topics.isEmpty()){a.toast("관심사 목록을 불러오지 못했어요.");return;}
        for(JSONObject topic:topics)labels.add(topic.optString("label"));
        fields.addView(a.txt("관심사",13,INK,true),MATCH,WRAP);a.gap(fields,4);
        Spinner category=new Spinner(a);category.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_spinner_dropdown_item,labels));
        JSONArray oldTopics=previousDiscovery.optJSONArray("topics");
        String oldTopic=oldTopics==null?"":oldTopics.optString(0);
        int selectedTopic=0;
        for(int i=0;i<topics.size();i++)if(oldTopic.equals(topics.get(i).optString("id"))){selectedTopic=i;break;}
        category.setSelection(selectedTopic);
        LinearLayout categoryBox=a.row();a.pad(categoryBox,8,0);categoryBox.setBackground(a.border(WHITE,10));
        categoryBox.addView(category,MATCH,a.dp(48));fields.addView(categoryBox,MATCH,WRAP);a.gap(fields,12);
        String[] cover={null};boolean[] photoPending={false};AlertDialog[] editorRef={null};
        String savedCover=saved.optString("cover");
        fields.addView(a.txt("모임 대표 사진",13,INK,true),MATCH,WRAP);
        if(!savedCover.isEmpty())addCover(fields,savedCover,"현재 대표 사진");
        TextView photoStatus=a.txt(savedCover.isEmpty()?"등록한 사진 없음":"현재 사진 유지",13,GRAY,false);
        fields.addView(photoStatus,MATCH,WRAP);a.gap(fields,8);
        fields.addView(a.btn("대표 사진 선택",false,()->{
            if(photoPending[0])return;
            chooseImage(uri->{
                if(editorRef[0]==null||!editorRef[0].isShowing())return;
                photoPending[0]=true;photoStatus.setText("사진을 준비하는 중…");
                run(()->encodePhoto(uri),url->{photoPending[0]=false;if(editorRef[0].isShowing()){cover[0]=url;photoStatus.setText("선택한 사진 · 저장하면 적용돼요.");}},
                    ex->{photoPending[0]=false;photoStatus.setText("사진을 준비하지 못했어요.");});
            });
        }),MATCH,WRAP);
        fields.addView(a.link("대표 사진 제거",GRAY,()->{if(!photoPending[0]){cover[0]="";photoStatus.setText("사진 제거 예정");}}),MATCH,WRAP);
        CheckBox approval=new CheckBox(a);approval.setText("가입 신청 후 승인");approval.setMinHeight(a.dp(48));
        approval.setChecked("APPROVAL".equals(previousDiscovery.optString("joinMode")));
        fields.addView(approval,MATCH,WRAP);
        boolean published=editing&&saved.optBoolean("published");
        CheckBox publicGroup=new CheckBox(a);publicGroup.setText("공개 모집 (지역과 소개 공개)");
        publicGroup.setMinHeight(a.dp(48));publicGroup.setChecked(!editing||published);
        if(!published)fields.addView(publicGroup,MATCH,WRAP);
        CheckBox recruiting=new CheckBox(a);recruiting.setText("신규 멤버 모집 중");recruiting.setMinHeight(a.dp(48));
        recruiting.setChecked(!editing||!"PAUSED".equals(previousDiscovery.optString("recruitment")));
        if(published)fields.addView(recruiting,MATCH,WRAP);
        note(fields,published?"모집을 쉬면 새 가입 신청을 받지 않아요.":"비공개 모임은 초대 링크로 멤버를 초대해요.");
        String id=editing?saved.optString("id"):key();
        AlertDialog creation=editor(editing?"모임 정보 수정":"모임 만들기",editing?"저장":"등록",fields,dialog->{
            if(photoPending[0]){a.toast("대표 사진을 준비하고 있어요.");return;}
            boolean publish=publicGroup.isChecked();
            for(EditText field:publish?new EditText[]{title,region,intro}:new EditText[]{title})
                if(field.getText().toString().trim().isEmpty()){field.setError("입력해 주세요.");return;}
            String topic=topics.get(category.getSelectedItemPosition()).optString("id");
            JSONArray selected=oldTopics!=null&&oldTopics.length()>0&&oldTopic.equals(topic)?oldTopics:new JSONArray().put(topic);
            JSONObject discovery=object("topics",selected,"joinMode",approval.isChecked()?"APPROVAL":"DIRECT",
                "style",previousDiscovery.optString("style","NEIGHBORHOOD"),"recruitment",publish&&(!published||recruiting.isChecked())?"OPEN":"PAUSED",
                "district",district.getText().toString().trim(),"neighborhood",neighborhood.getText().toString().trim(),
                "welcome",previousDiscovery.optString("welcome"),"joinGuide",previousDiscovery.optString("joinGuide"));
            if(oldTopic.equals(topic)&&previousDiscovery.has("subtopics"))put(discovery,"subtopics",previousDiscovery.optJSONArray("subtopics"));
            JSONObject data=object("revision",editing?saved.optInt("revision"):0,"name",title.getText().toString().trim(),
                "kind",kinds[kind.getSelectedItemPosition()],"region",region.getText().toString().trim(),
                "introduction",intro.getText().toString().trim(),"discovery",discovery);
            if(!editing)put(data,"nickname",user.name.length()>40?user.name.substring(0,40):user.name);
            if(cover[0]!=null)put(data,"cover",cover[0]);
            String action=editing?(!published&&publish?"publish":"edit-group"):publish?"publish":"create-group";
            if("publish".equals(action))put(data,"publicActivities",saved.optJSONArray("publicActivities")==null?new JSONArray():saved.optJSONArray("publicActivities"));
            command(id,action,data,()->{dialog.dismiss();if(editing)changed();else a.go("shared-group:"+id);});
        });
        editorRef[0]=creation;
        ai.setOnClickListener(v->planningEditor(creation,region.getText().toString().trim(),"GROUP_DRAFT",
            topics.get(category.getSelectedItemPosition()).optString("id"),proposal->{
                JSONObject result=proposal.optJSONObject("result");if(result==null)return;
                title.setText(result.optString("name"));region.setText(proposal.optString("region"));
                String idea=result.optString("firstActivityIdea");
                intro.setText(result.optString("introduction")+(idea.isEmpty()?"":"\n\n첫 활동 아이디어 (일정 미정)\n"+idea));
                a.toast("INPUT_DRAFT".equals(proposal.optString("source"))?"입력 내용으로 초안을 만들었어요. 내용을 확인해 주세요.":"AI 초안을 적용했어요. 내용을 확인하고 등록해 주세요.");
            }));
    }
    void offerPlace(JSONObject place){
        requestWithFeedback("가입한 모임을 불러오는 중…",()->groups(""),list->{
            ArrayList<JSONObject> joined=new ArrayList<>();ArrayList<String> names=new ArrayList<>();
            for(JSONObject group:MainActivity.rows(list))if(joined(group)&&roomWritable(group,null)&&!isStandalone(group)){joined.add(group);names.add(group.optString("name"));}
            if(names.isEmpty()){a.toast("먼저 모임에 가입해 주세요.");return;}
            NativeDialogs.builder(a).setTitle("약속을 등록할 모임").setItems(names.toArray(new String[0]),(d,i)->offerGroupPlace(joined.get(i),place)).show();
        },this::error);
    }
    private void offerGroupPlace(JSONObject group,JSONObject place){
        String groupId=group.optString("id");
        requestWithFeedback("약속을 불러오는 중…",()->workspace(groupId,""),feed->{
            ArrayList<JSONObject> events=new ArrayList<>();ArrayList<String> labels=new ArrayList<>();
            labels.add("+ 새 약속 만들기");
            for(JSONObject event:MainActivity.rows(feed.optJSONArray("activities")))if(upcoming(event)&&roomWritable(group,event)){
                events.add(event);labels.add(event.optString("title")+" · "+when(event));
            }
            if(events.isEmpty()){appointment(group,place);return;}
            NativeDialogs.builder(a).setTitle("어느 약속에 쓸까요?").setItems(labels.toArray(new String[0]),(d,i)->{
                if(i==0){appointment(group,place);return;}
                JSONObject event=events.get(i-1);boolean canEdit=user.id.equals(group.optString("ownerId"))||user.id.equals(event.optString("leadId"))||has(event.optJSONArray("editorIds"),user.id);
                String action=canEdit?"SET_VENUE":"ADD_CANDIDATE";
                confirm(canEdit?"만날 장소를 여기로 정할까요?":"이 약속의 후보 장소에 담을까요?",canEdit?"장소 등록":"후보 등록",()->
                    command(groupId,"activity-place",object("activityId",event.optString("id"),"expectedRevision",event.optInt("revision"),"type",action,"placeId",place.optString("id")),()->a.go("shared-activity:"+groupId+":"+event.optString("id"))));
            }).show();
        },this::error);
    }
    private void appointment(JSONObject group,JSONObject place){
        LinearLayout fields=form();
        TextView ai=a.btn("AI로 약속 초안 만들기",false,()->{});fields.addView(ai,MATCH,WRAP);a.gap(fields,8);
        EditText title=labeledField(fields,"약속 이름","예: 토요일 점심 모임",180);
        LinearLayout schedule=a.row();schedule.setGravity(Gravity.TOP);
        fields.addView(schedule,MATCH,WRAP);
        LinearLayout dateColumn=a.col(),timeColumn=a.col();
        schedule.addView(dateColumn,a.fill());a.gap(schedule,8);schedule.addView(timeColumn,a.fill());
        EditText day=labeledField(dateColumn,"날짜 선택 (선택)","날짜 선택",10);
        EditText time=labeledField(timeColumn,"시간 선택 (선택)","시간 선택",5);
        EditText where=labeledField(fields,"장소","장소 이름",300);
        day.setFocusable(false);time.setFocusable(false);
        LocalDate today=MainActivity.today();
        day.setOnClickListener(v->new android.app.DatePickerDialog(a,(p,y,m,d)->day.setText(LocalDate.of(y,m+1,d).toString()),today.getYear(),today.getMonthValue()-1,today.getDayOfMonth()).show());
        time.setOnClickListener(v->new android.app.TimePickerDialog(a,(p,h,m)->time.setText(String.format(Locale.ROOT,"%02d:%02d",h,m)),18,0,true).show());
        JSONObject[] venue={place};
        JSONArray[] planned={null};String[] plannedRegion={""};
        TextView draftStops=a.txt("",13,TEAL,true);draftStops.setVisibility(View.GONE);
        TextView address=a.txt(place==null?"":place.optString("address"),12,GRAY,false);
        address.setVisibility(place==null?View.GONE:View.VISIBLE); fields.addView(address,MATCH,WRAP);
        if(place!=null)where.setText(place.optString("name"));
        where.addTextChangedListener(new TextWatcher(){
            public void beforeTextChanged(CharSequence text,int start,int count,int after){}
            public void onTextChanged(CharSequence text,int start,int before,int count){
                if(venue[0]!=null&&!venue[0].optString("name").contentEquals(text)){venue[0]=null;address.setVisibility(View.GONE);planned[0]=null;draftStops.setVisibility(View.GONE);}
            }
            public void afterTextChanged(Editable value){}
        });
        a.gap(fields,8);
        fields.addView(a.btn("카카오 업체 검색",false,()->a.businessSearch().pick(where.getText().toString().trim(),group.optString("id"),"이 장소 선택",selected->{
            where.setText(selected.optString("name"));venue[0]=selected;planned[0]=null;draftStops.setVisibility(View.GONE);address.setText(selected.optString("address"));address.setVisibility(View.VISIBLE);
        })),MATCH,WRAP);
        a.gap(fields,8);fields.addView(a.btn("AI 장소·비용 추천",false,()->a.venueKnowledge().show(where.getText().toString(),"",group.optString("id"),"",null,id->{
            JSONObject selected=a.find("places",id);if(selected==null){a.toast("장소를 불러오지 못했어요. 다시 검색해 주세요.");return;}
            where.setText(selected.optString("name"));venue[0]=selected;planned[0]=null;draftStops.setVisibility(View.GONE);address.setText(selected.optString("address"));address.setVisibility(View.VISIBLE);
        })),MATCH,WRAP);a.gap(fields,8);fields.addView(draftStops,MATCH,WRAP);
        String id=key();
        AlertDialog creation=editor("약속 만들기","등록",fields,dialog->{
            if(title.getText().toString().trim().isEmpty()){title.setError("약속 이름을 입력해 주세요.");return;}
            JSONObject data=object("id",id,"title",title.getText().toString().trim(),"meetingPoint",where.getText().toString().trim(),"date",day.getText().toString());
            if(time.length()>0)put(data,"startTime",time.getText().toString());
            if(venue[0]!=null)put(data,"venuePlaceId",venue[0].optString("id"));
            if(planned[0]!=null&&planned[0].length()>0){
                JSONArray stops=new JSONArray(),blocks=new JSONArray();
                for(JSONObject source:MainActivity.rows(planned[0])){
                    JSONObject stop=object("id",source.optString("id"),"visitId",key(),"kind",source.optString("kind"),"name",source.optString("name"),
                        "area",source.optString("area"),"address",source.optString("address"),"image",source.optString("image"),
                        "description",source.optString("description"),"duration",source.optString("duration"),"note","");
                    if(source.has("lat")&&source.has("lng")){put(stop,"lat",source.opt("lat"));put(stop,"lng",source.opt("lng"));}
                    stops.put(stop);
                    blocks.put(object("id",key(),"type","PLACE","visitId",stop.optString("visitId"),"placeId",stop.optString("id")));
                }
                String date=day.getText().toString();
                JSONObject journey=object("id",key(),"title",title.getText().toString().trim(),"purpose","PLAN","planStage","READY","region",plannedRegion[0],"dateRange",date,
                    "duration","1일","status","PLANNING","visibility","PRIVATE","cover","","summary","","story","","tags",new JSONArray(),"saves",0,"author",user.name,"isMine",false,
                    "days",new JSONArray().put(object("dayId",key(),"day",1,"date",date,"title","DAY 1","story","","places",stops,"blocks",blocks)));
                if(!date.isEmpty())put(journey,"startDate",date);
                put(data,"journey",journey);
            }
            String club=group.optString("id");
            command(club,"create-appointment",data,()->{dialog.dismiss();a.go("shared-activity:"+club+":"+id);});
        });
        ai.setOnClickListener(v->planningEditor(creation,group.optString("region"),"TRIP_DRAFT","",proposal->{
            JSONObject result=proposal.optJSONObject("result");JSONArray stops=proposal.optJSONArray("places");
            if(result==null||stops==null||stops.length()==0)return;
            JSONObject first=stops.optJSONObject(0);if(first==null)return;
            title.setText(result.optString("title"));where.setText(first.optString("name"));venue[0]=first;
            address.setText(first.optString("address"));address.setVisibility(View.VISIBLE);planned[0]=stops;plannedRegion[0]=proposal.optString("region");
            ArrayList<String> names=new ArrayList<>();for(JSONObject item:MainActivity.rows(stops))names.add(item.optString("name"));
            boolean automatic="AUTO".equals(proposal.optString("source"));
            draftStops.setText((automatic?"자동 초안 · ":"AI 추천 동선 · ")+String.join(" → ",names));draftStops.setVisibility(View.VISIBLE);
            a.toast((automatic?"자동":"AI")+" 초안을 적용했어요. 날짜와 장소를 확인한 뒤 등록해 주세요.");
        }));
    }
    void result(int requestCode,int resultCode,Intent data){
        if(requestCode!=PICK_ATTACHMENT && requestCode!=PICK_RECEIPT_CAMERA)return;
        Consumer<Uri> callback=picked;picked=null;
        boolean camera=requestCode==PICK_RECEIPT_CAMERA;
        Uri uri=camera?receiptCapture:data==null?null:data.getData();
        if(camera){
            receiptCapture=null;
            if(uri!=null)a.revokeUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        }
        if(resultCode==android.app.Activity.RESULT_OK && callback!=null && uri!=null && "content".equals(uri.getScheme()))callback.accept(uri);
        else if(camera)ReceiptCameraProvider.discard(a,uri);
    }
    private String encodePhoto(Uri uri)throws Exception { return encodePhoto(uri,768*1024,5*1024*1024); }
    private String encodePhoto(Uri uri,int limit,int sourceLimit)throws Exception{
        try(InputStream source=a.getContentResolver().openInputStream(uri);ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
            if(source==null)throw new IOException();
            byte[] block=new byte[16384];int count;
            while((count=source.read(block))!=-1){if(bytes.size()+count>sourceLimit)throw new IOException();bytes.write(block,0,count);}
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
                Bitmap oriented=orientPhoto(bitmap,raw);
                if(oriented!=bitmap){bitmap.recycle();bitmap=oriented;}
                for(int quality:new int[]{84,70,55,40}){
                    bytes.reset();
                    if(bitmap.compress(Bitmap.CompressFormat.JPEG,quality,bytes)&&bytes.size()<=limit)
                        return "data:image/jpeg;base64,"+android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP);
                }
            }finally{bitmap.recycle();}
            throw new IOException();
        }
    }

    private static Bitmap orientPhoto(Bitmap bitmap,byte[] raw) {
        // The camera may save a full-resolution JPEG with sensor orientation in EXIF.
        try {
            int orientation=new android.media.ExifInterface(new ByteArrayInputStream(raw)).getAttributeInt(
                android.media.ExifInterface.TAG_ORIENTATION,android.media.ExifInterface.ORIENTATION_NORMAL);
            Matrix matrix=new Matrix();
            switch(orientation){
                case android.media.ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrix.setScale(-1,1);break;
                case android.media.ExifInterface.ORIENTATION_ROTATE_180: matrix.setRotate(180);break;
                case android.media.ExifInterface.ORIENTATION_FLIP_VERTICAL: matrix.setScale(1,-1);break;
                case android.media.ExifInterface.ORIENTATION_TRANSPOSE: matrix.setRotate(90);matrix.postScale(-1,1);break;
                case android.media.ExifInterface.ORIENTATION_ROTATE_90: matrix.setRotate(90);break;
                case android.media.ExifInterface.ORIENTATION_TRANSVERSE: matrix.setRotate(-90);matrix.postScale(-1,1);break;
                case android.media.ExifInterface.ORIENTATION_ROTATE_270: matrix.setRotate(-90);break;
                default: return bitmap;
            }
            return Bitmap.createBitmap(bitmap,0,0,bitmap.getWidth(),bitmap.getHeight(),matrix,true);
        } catch(IOException | RuntimeException invalid){ return bitmap; }
    }

    private final class Timeline {
        private final String[] postTypes={"전체","공지","이야기","질문","후기"};
        private final String[] postCodes={"","NOTICE","FREE","QUESTION","REVIEW"};
        private final boolean chat;
        private final String group=gid,activity=aid;
        private final SharedRoomTools tools=sharedTools(group,activity);
        private JSONObject club,event;
        private JSONObject boardActivityNames=new JSONObject();
        private JSONArray items=new JSONArray();
        private boolean more;
        private EditText input,filter;
        private ListView list;
        private TextView info,heading,roomContext,readOnly;
        private NativeReplyDraft reply;
        private LinearLayout progress,composer,roomNav,quickBar,boardFilters,mentionSuggestions;
        private String loadedCursor;
        private View composeAction;
        private int postCategory,unread;
        private int chatBodyWidth, fullChatBodyHeight;
        private boolean writable, showLatest, followLatest=true, userScrolling;
        private PopupWindow messagePopup;
        private BooleanSupplier menuValid;
        private boolean pendingDraw, pendingEnd;
        private String replyTo="",before="",lastRead="";
        private final ArrayList<String> pages=new ArrayList<>();
        private final Runnable drawSearch=()->render(false);
        private final Runnable readLatest=()->markLatest();
        private final Runnable afterImeLayout=this::keepNewestVisible;
        private String alertMessage,highlightedMessage="";
        private JSONObject pushNotice;
        Timeline(boolean isChat){
            chat=isChat;
            alertMessage=isChat?nextAlertMessage:nextKnowledgePost;
            if(!isChat)nextKnowledgePost="";
            if (isChat) {
                nextAlertMessage="";
                pushNotice=nextPushNotice;
                nextPushNotice=null;
            }
        }
        void open(){
            LinearLayout body=a.screen(chat?"대화":"게시판",true);
            heading=(TextView)a.header.getChildAt(1);
            if(chat){
                heading.setTextSize(16);a.limit(heading,2);
                a.header.removeViewAt(1);
                LinearLayout identity=a.col();identity.setGravity(Gravity.CENTER_VERTICAL);
                identity.addView(heading,MATCH,WRAP);
                roomContext=a.limit(a.txt(activity.isEmpty()?"모임 전체 대화":"약속 대화",12,GRAY,false),1);
                identity.addView(roomContext,MATCH,WRAP);
                a.header.addView(identity,1,a.fill());
                a.header.addView(a.action("sparkles","방 기록에 질문하기",this::roomKnowledge));
            }
            roomNav=a.col();body.addView(roomNav,MATCH,WRAP);
            filter=a.input("이 페이지에서 최근 30일 검색","",80);filter.setVisibility(View.GONE);
            a.header.addView(a.action("search",chat?"대화 검색":"게시판 검색",()->{
                boolean show=filter.getVisibility()==View.GONE;filter.setVisibility(show?View.VISIBLE:View.GONE);
                if(show)focus(filter);else{filter.setText("");a.dismissKeys();}
            }));
            if(chat){
                quickBar=a.col();quickBar.setVisibility(View.GONE);body.addView(quickBar,MATCH,WRAP);
                LinearLayout actions=a.row();a.pad(actions,12,0);
                addQuickAction(actions,"bell","공지",this::notices);
                addQuickAction(actions,"calendardays","일정",()->a.selectSharedTab(destination(activity.isEmpty()?"shared-schedule":"shared-activity")));
                addQuickAction(actions,"chartnoaxescolumnincreasing","투표·준비",()->tools.open(null));
                addQuickAction(actions,"folderopen","자료",this::resources);
                quickBar.addView(actions,MATCH,WRAP);a.line(quickBar);
            }else{
                heading.setTextSize(16);a.limit(heading,2);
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
            progress=NativeUi.loadingRow(a,chat?"대화를 불러오는 중…":"게시판을 불러오는 중…");body.addView(progress,MATCH,WRAP);
            info=a.txt("연결을 확인한 뒤 눌러서 다시 불러오세요.",13,GRAY,false);a.pad(info,16,10);
            info.setVisibility(View.GONE);info.setOnClickListener(v->load());body.addView(info,MATCH,WRAP);
            list=new ListView(a);list.setStackFromBottom(chat);list.setDivider(null);a.pad(list,chat?16:14,5);body.addView(list,a.rest());
            if(chat){
                reply=new NativeReplyDraft(a,this::clearReply);
                reply.clearReply();
                body.addView(reply,MATCH,WRAP);
                composer=a.col();
                a.line(composer);
                mentionSuggestions=a.col();
                a.pad(mentionSuggestions,12,0);
                mentionSuggestions.setVisibility(View.GONE);
                composer.addView(mentionSuggestions,MATCH,WRAP);
                LinearLayout entry=a.row();entry.setGravity(Gravity.BOTTOM);entry.setBaselineAligned(false);
                a.pad(entry,12,8);composer.addView(entry,MATCH,WRAP);
                composer.setVisibility(View.GONE);
                body.addView(composer,MATCH,WRAP);
                ImageView add=a.action("plus","대화에 추가",this::openAddMenu);
                add.setBackground(a.border(WHITE,12));
                LinearLayout.LayoutParams addSize=a.lp(a.dp(44),a.dp(44));addSize.bottomMargin=a.dp(5);
                entry.addView(add,addSize);a.gap(entry,8);
                LinearLayout messageField=a.row();messageField.setGravity(Gravity.BOTTOM);
                messageField.setBackground(a.border(WHITE,16));
                input=a.input("메시지 입력","",4000);
                input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
                input.setTextSize(17);
                input.setMinHeight(a.dp(54));
                input.setMaxLines(4);
                input.setHorizontallyScrolling(false);
                input.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                input.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI);
                input.setBackgroundColor(Color.TRANSPARENT);a.pad(input,12,8);
                input.addTextChangedListener(new TextWatcher(){
                    public void beforeTextChanged(CharSequence text,int start,int count,int after){}
                    public void onTextChanged(CharSequence text,int start,int before,int count){}
                    public void afterTextChanged(Editable text){input.post(()->showMentionSuggestions());}
                });
                input.setOnClickListener(v->showMentionSuggestions());
                messageField.addView(input,a.fill());
                ImageView emoji=a.action("smile","이모티콘 선택",this::openEmojiPicker);
                LinearLayout.LayoutParams emojiSize=a.lp(a.dp(44),a.dp(44));emojiSize.bottomMargin=a.dp(5);
                messageField.addView(emoji,emojiSize);
                entry.addView(messageField,a.fill());
                a.gap(entry,8);
                TextView send=a.chatSendButton(input,this::send);
                send.setText("");send.setContentDescription("전송");
                send.setMinHeight(a.dp(44));send.setMinWidth(a.dp(44));a.pad(send,12,0);
                Drawable plane=a.iconDraw("send",0,20);
                plane.setTintList(new ColorStateList(new int[][]{{-android.R.attr.state_enabled},{}},new int[]{0xff71665e,0xff492f27}));
                send.setCompoundDrawables(plane,null,null,null);
                LinearLayout.LayoutParams sendSize=a.lp(a.dp(44),a.dp(44));sendSize.bottomMargin=a.dp(5);
                entry.addView(send,sendSize);
                readOnly=a.txt("종료된 약속의 대화는 읽을 수 있어요.",13,GRAY,false);
                a.pad(readOnly,14,12);
                readOnly.setVisibility(View.GONE);
                body.addView(readOnly,MATCH,WRAP);
                list.setOnScrollListener(new AbsListView.OnScrollListener(){
                    public void onScrollStateChanged(AbsListView view,int status){
                        if(status!=SCROLL_STATE_IDLE){
                            userScrolling=true;
                            list.removeCallbacks(afterImeLayout);ui.removeCallbacks(afterImeLayout);
                        }else if(userScrolling){
                            userScrolling=false;followLatest=latestAtBottom();
                        }
                    }
                    public void onScroll(AbsListView view,int first,int count,int total){
                        if(userScrolling)followLatest=latestAtBottom();
                        ui.removeCallbacks(readLatest);ui.postDelayed(readLatest,300);
                    }
                });
                list.addOnLayoutChangeListener((view,left,top,right,bottom,oldLeft,oldTop,oldRight,oldBottom)->{
                    boolean chromeChanged=false;
                    if(club!=null){
                        int display=roomChromeNeedsSpace(body)?View.GONE:View.VISIBLE;
                        chromeChanged=roomNav.getVisibility()!=display||quickBar.getVisibility()!=display;
                        if(chromeChanged){roomNav.setVisibility(display);quickBar.setVisibility(display);}
                    }
                    if (oldRight<=oldLeft || list.getCount()==0 || !before.isEmpty() || filter.length()>0) return;
                    boolean resized=right-left!=oldRight-oldLeft||bottom-top!=oldBottom-oldTop;
                    if ((resized||chromeChanged)&&followLatest&&!userScrolling) {
                        list.removeCallbacks(afterImeLayout);ui.removeCallbacks(afterImeLayout);
                        list.postOnAnimation(afterImeLayout);
                        // Insets animations can settle after the next frame; pin once after the last measured resize.
                        ui.postDelayed(afterImeLayout,180);
                    }
                });
            }
            refresh=this::load;load();
        }
        private void openAddMenu(){
            if(!writable)return;
            a.dismissKeys();
            NativeDialogs.builder(a).setTitle("대화에 추가")
                .setItems(new String[]{"투표와 준비","게시글 작성","이모티콘"},(dialog,index)->{
                    if(!writable)return;
                    if(index==0)tools.open(null);
                    else if(index==1)compose();
                    else openEmojiPicker();
                }).setNegativeButton("닫기",null).show();
        }
        private void openEmojiPicker(){
            if(!writable)return;
            a.dismissKeys();
            String[] faces={"😊","👍","❤️","😂","🙏","👏","🎉","😍","✨","🤔","😄","😅","🔥","🥰","😎","😭"};
            LinearLayout panel=a.col();a.pad(panel,16,8);
            AlertDialog dialog=NativeDialogs.builder(a).setTitle("이모티콘 선택").setView(panel)
                .setNegativeButton("닫기",null).create();
            for(int i=0;i<faces.length;i+=4){
                LinearLayout row=a.row();
                for(int j=i;j<i+4;j++){
                    String value=faces[j];
                    TextView choice=a.txt(value,25,INK,false);choice.setGravity(Gravity.CENTER);
                    choice.setMinHeight(a.dp(44));
                    a.tappable(choice,()->{
                        dialog.dismiss();
                        if(!writable)return;
                        Editable draft=input.getText();
                        int start=input.getSelectionStart(),end=input.getSelectionEnd();
                        if(start<0||end<0)start=end=draft.length();
                        int from=Math.min(start,end),to=Math.max(start,end);
                        if(draft.length()-(to-from)+value.length()>4000){a.toast("메시지가 너무 길어요.");return;}
                        draft.replace(from,to,value);input.setSelection(from+value.length());focus(input);
                    });
                    row.addView(choice,a.fill());
                }
                panel.addView(row,MATCH,WRAP);
            }
            dialog.show();
        }
        private void keepNewestVisible(){
            if(!list.isAttachedToWindow()||!followLatest||userScrolling||!before.isEmpty()||filter.length()>0||list.getCount()==0)return;
            int newest=list.getCount()-1;
            if(list.getLastVisiblePosition()!=newest){
                list.setSelection(newest);
                ui.postDelayed(this::scrollPastClippedMessage,32);
                return;
            }
            scrollPastClippedMessage();
        }
        private boolean latestAtBottom(){
            if(list.getCount()==0)return true;
            if(list.getChildCount()==0||list.getLastVisiblePosition()!=list.getCount()-1)return false;
            return list.getChildAt(list.getChildCount()-1).getBottom()<=list.getHeight()-list.getPaddingBottom()+a.dp(8);
        }
        private void scrollPastClippedMessage(){
            if(!list.isAttachedToWindow()||!followLatest||userScrolling||!before.isEmpty()||filter.length()>0||list.getChildCount()==0
                    ||list.getLastVisiblePosition()!=list.getCount()-1)return;
            View last=list.getChildAt(list.getChildCount()-1);
            int clipped=last.getBottom()-(list.getHeight()-list.getPaddingBottom());
            if(clipped>0)list.scrollListBy(clipped);
        }
        private boolean roomChromeNeedsSpace(View body){
            int width=body.getWidth(),height=body.getHeight();
            if(chatBodyWidth!=width){
                chatBodyWidth=width;
                fullChatBodyHeight=height;
            }else fullChatBodyHeight=Math.max(fullChatBodyHeight,height);
            if(!input.hasFocus()&&!filter.hasFocus())return false;

            WindowInsets insets=body.getRootWindowInsets();
            boolean keyboardOpen;
            if(Build.VERSION.SDK_INT>=30&&insets!=null){
                int ime=WindowInsets.Type.ime();
                keyboardOpen=insets.isVisible(ime)&&insets.getInsets(ime).bottom>0;
            }else keyboardOpen=fullChatBodyHeight-height>=a.dp(120);
            return keyboardOpen&&(width<=a.dp(360)||height<a.dp(500));
        }
        private void addQuickAction(LinearLayout actions,String icon,String label,Runnable action){
            LinearLayout button=a.row();button.setGravity(Gravity.CENTER);button.setMinimumHeight(a.dp(44));
            button.addView(a.icon(icon,15,INK));a.gap(button,4);
            TextView name=a.limit(a.txt(label,13,INK,true),2);name.setGravity(Gravity.CENTER);
            button.addView(name,WRAP,WRAP);
            a.tappable(button,action);
            actions.addView(button,a.fill());
        }
        private String destination(String target){return target+":"+group+(activity.isEmpty()?"":":"+activity);}
        private boolean canWriteBoard(){return event==null||!event.optString("status").equals("CANCELLED");}
        private void showPostFilters(){
            boardFilters.removeAllViews();filters(boardFilters,postTypes,postCategory,index->{postCategory=index;showPostFilters();render(false);});
        }
        private void markLatest(){
            if(pendingDraw||!visible||busy||unread<1||!list.isAttachedToWindow()||!before.isEmpty()||filter.length()>0||items.length()==0)return;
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
            requestWithFeedback("공지를 불러오는 중…",()->workspace(group,activity),feed->{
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
            NativeDialogs.builder(a).setTitle("대화방 자료").setItems(new String[]{"공유 사진","관련 게시글"},
                (dialog,index)->a.selectSharedTab(destination(index==0?"shared-album":"shared-board"))).setNegativeButton("닫기",null).show();
        }
        private boolean currentRoom(){
            return route.equals("shared-chat")&&gid.equals(group)&&aid.equals(activity)&&list!=null&&list.isAttachedToWindow()&&user==NativeAccount.current;
        }
        private void roomKnowledge(){
            if(club==null||!joined(club)){a.toast("대화방 정보를 불러오는 중이에요.");return;}
            new NativeRoomKnowledge(a,user,knowledgeRequests,group,activity,this::currentRoom,
                this::openKnowledgeSource,this::summary,SharedRooms.this::expire,()->items,id->name(club,id)).show();
        }
        private void openKnowledgeSource(JSONObject source){
            if(!currentRoom()||!group.equals(source.optString("groupId")))return;
            String id=source.optString("id"),kind=source.optString("kind"),sourceActivity=source.optString("activityId");
            if(!ROOM_PART.matcher(id).matches()||!sourceActivity.isEmpty()&&!ROOM_PART.matcher(sourceActivity).matches())return;
            if("appointment".equals(kind)){
                if(!sourceActivity.isEmpty()&&(activity.isEmpty()||activity.equals(sourceActivity)))a.go("shared-activity:"+group+":"+sourceActivity);
                return;
            }
            if(!activity.equals(sourceActivity))return;
            if("place".equals(kind)){
                if(a.find("places",id)!=null)a.go("place:"+id);
                else a.toast("등록 장소 정보를 다시 조회해 주세요.");
            }else if("message".equals(kind)){
                for(JSONObject message:MainActivity.rows(items))if(id.equals(message.optString("id"))&&!message.optBoolean("deleted")){
                    if(filter.length()>0)filter.setText("");
                    ui.removeCallbacks(drawSearch);
                    followLatest=false;
                    alertMessage=id;
                    highlightedMessage=id;
                    render(false);
                    return;
                }
                nextAlertMessage=id;a.refresh();
                a.toast("최근 대화에서 못 찾으면 이전 기록을 확인해 주세요.");
            }else if("notice".equals(kind)||"post".equals(kind)){
                nextKnowledgePost=id;
                a.selectSharedTab(destination("shared-board"));
            }
        }
        private void summary(){
            String[] headings={"날짜·장소","준비·예약","확인할 이야기"};
            String[][] words={{"날짜","시간","요일","장소","출구","시청","공원","역에서"},
                {"준비","예약","준비물","챙겨","사진","우산","입금"},{"확인","정리","후보","결정","연락"}};
            List<JSONObject> recent=MainActivity.rows(items);Collections.reverse(recent);
            StringBuilder summary=new StringBuilder("현재 열린 대화에서 조건에 맞는 문장을 모았어요.");
            Set<String> included=new HashSet<>();
            for(int i=0;i<headings.length;i++){
                StringBuilder lines=new StringBuilder();int count=0;
                for(JSONObject message:recent){
                    if(message.optBoolean("deleted")||!message.isNull("entity")||!message.isNull("placeProposal")||!message.isNull("stickerId"))continue;
                    String text=singleLine(message.optString("body"));
                    if(text.isEmpty()||included.contains(text))continue;
                    boolean matched=false;for(String word:words[i])if(text.contains(word)){matched=true;break;}
                    if(!matched)continue;
                    included.add(text);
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
            if(loadedCursor==null||!cursor.equals(loadedCursor)||info.getVisibility()==View.VISIBLE){
                info.setVisibility(View.GONE);progress.setVisibility(View.VISIBLE);
            }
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
                JSONObject snapshot=object("club",detail,"event",event,"entries",entries,"more",more,"toolFeed",toolFeed);
                if(!chat&&activity.isEmpty()){
                    JSONObject activityNames=new JSONObject();
                    for(JSONObject appointment:MainActivity.rows(feed.optJSONArray("activities")))
                        put(activityNames,appointment.optString("id"),appointment.optString("title"));
                    put(snapshot,"activityNames",activityNames);
                }
                if(chat)for(JSONObject entry:MainActivity.rows(entries)){
                    String place=MainActivity.obj(entry,"placeProposal").optString("publicPlaceId");
                    if(place.startsWith("kakao-")&&a.find("places",place)==null){
                        try{put(snapshot,"placeCatalog",user.places());}catch(IOException | JSONException ignored){}
                        break;
                    }
                }
                return snapshot;
            },out->{
                busy=false;
                if(!cursor.equals(before)){load();return;}
                if(out.has("placeCatalog"))a.replaceCatalog(out.optJSONArray("placeCatalog"));
                club=out.optJSONObject("club");
                event=out.optJSONObject("event");
                if(out.has("activityNames"))boardActivityNames=out.optJSONObject("activityNames");
                String updatedHeading=event!=null?event.optString("title"):club.optString("name");
                if(!updatedHeading.contentEquals(heading.getText()))heading.setText(updatedHeading);
                if(chat&&event!=null&&!isStandalone(club)){
                    String context=club.optString("name")+" · 약속 대화";
                    if(!context.contentEquals(roomContext.getText()))roomContext.setText(context);
                }
                if(roomNav.getChildCount()==0)showRoomTabs(roomNav,group,activity,chat?4:2);
                if(chat)quickBar.setVisibility(roomNav.getVisibility());
                else{
                    boardFilters.setVisibility(View.VISIBLE);
                    composeAction.setVisibility(canWriteBoard()?View.VISIBLE:View.GONE);
                }
                JSONArray next=out.optJSONArray("entries");
                if(next.length()==0 && !cursor.isEmpty()){
                    before=pages.isEmpty()?"":pages.remove(pages.size()-1);
                    a.toast("더 이전 기록이 없어요.");load();return;
                }
                loadedCursor=cursor;progress.setVisibility(View.GONE);info.setVisibility(View.GONE);
                boolean atEnd=list.getAdapter()==null||followLatest&&list.getLastVisiblePosition()>=list.getCount()-2;
                items=next;more=out.optBoolean("more");
                if (chat) {
                    unread=(event==null?club:event).optInt("unread");
                    boolean canSend=roomWritable(club,event);
                    tools.update(club,event,out.optJSONObject("toolFeed"),canSend);
                    if(writable && !canSend) {
                        a.dismissKeys();
                        clearReply();
                    }
                    writable=canSend;
                    composer.setVisibility(writable?View.VISIBLE:View.GONE);
                    readOnly.setVisibility(writable?View.GONE:View.VISIBLE);
                }
                render(chat && (showLatest || atEnd) && cursor.isEmpty());
                if(!chat&&nextReviewRoute.equals(destination("shared-board"))){
                    String place=nextReviewPlace;nextReviewPlace="";nextReviewRoute="";
                    if(canWriteBoard())compose(place);
                }
                if (pushNotice!=null) {
                    showText(pushNotice.optString("title","공지"),pushNotice.optString("body"));
                    pushNotice=null;
                }
                if (cursor.isEmpty()) showLatest=false;
            },ex->{
                if(messagePopup!=null && ex instanceof NativeAccount.Failure){
                    int status=((NativeAccount.Failure)ex).status;
                    if(status==401||status==403){pendingDraw=false;messagePopup.dismiss();}
                }
                busy=false;error(ex);
                if(ex instanceof NativeAccount.Failure && ((NativeAccount.Failure)ex).status==403){a.go("mine");return;}
                progress.setVisibility(View.GONE);info.setVisibility(View.VISIBLE);
            });
        }
        private void render(boolean end){
            if(list==null||!list.isAttachedToWindow())return;
            // Feed snapshots and permissions are already current. Replacing the adapter
            // would detach the pressed bubble and close its menu on every reconnect.
            if(messagePopup!=null&&messagePopup.isShowing()){
                if(menuValid!=null&&menuValid.getAsBoolean()){
                    pendingDraw=true;
                    pendingEnd=end;
                    return;
                }
                pendingDraw=false;
                messagePopup.dismiss();
            }
            pendingDraw=false;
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
            boolean hadVisibleRow=list.getChildCount()>0;
            int last=list.getFirstVisiblePosition(),offset=hadVisibleRow?list.getChildAt(0).getTop()-list.getPaddingTop():0;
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
            if(!alertMessage.isEmpty()&&!visible.isEmpty()){
                for(int i=0;i<visible.size();i++)if(alertMessage.equals(visible.get(i).optString("id"))){alertIndex=i+(chat?controls:0);break;}
                alertMessage="";
            }
            if(alertIndex>=0){
                followLatest=alertIndex==list.getCount()-1;
                list.setSelectionFromTop(alertIndex,a.dp(8));
            }else if(end){followLatest=true;list.setSelection(list.getCount()-1);}
            else if(query.isEmpty() && hadVisibleRow)list.setSelectionFromTop(Math.min(last,list.getCount()-1),offset);
            if(chat){ui.removeCallbacks(readLatest);ui.postDelayed(readLatest,350);}
        }
        private final String[] MESSAGE_REACTIONS={"👍","❤️","😂","✅","❓"};
        private final String[] REACTION_LABELS={"좋아요","하트","웃음","확인","궁금해요"};
        private boolean reacted(JSONObject message,String emoji){
            JSONObject reactions=message.optJSONObject("reactions");
            return reactions!=null&&MainActivity.has(reactions.optJSONArray(emoji),user.id);
        }
        private void toggleReaction(JSONObject message,int index){
            if(!writable||message.optBoolean("deleted")||!currentRoom())return;
            String emoji=MESSAGE_REACTIONS[index];
            command(group,"message-reaction",object("activityId",activity,"id",message.optString("id"),"emoji",emoji,"selected",!reacted(message,emoji)),this::load);
        }
        private void reactionPicker(JSONObject message){
            if(!writable || message.optBoolean("deleted"))return;
            String[] choices=new String[MESSAGE_REACTIONS.length];
            for(int i=0;i<choices.length;i++){
                String emoji=MESSAGE_REACTIONS[i];
                choices[i]=emoji+"  "+REACTION_LABELS[i]+(reacted(message,emoji)?" · 공감 취소":"");
            }
            NativeDialogs.builder(a).setTitle("메시지 공감").setItems(choices,(dialog,index)->toggleReaction(message,index))
                .setNegativeButton("닫기",null).show();
        }
        private void bindMessageMenu(View view,Consumer<View> open){
            view.setOnLongClickListener(anchor->{open.accept(anchor);return true;});
            view.setAccessibilityDelegate(new View.AccessibilityDelegate(){
                @Override public void onInitializeAccessibilityNodeInfo(View host,AccessibilityNodeInfo info){
                    super.onInitializeAccessibilityNodeInfo(host,info);
                    info.removeAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_LONG_CLICK);
                    info.addAction(new AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_LONG_CLICK,"메시지 메뉴 열기"));
                }
            });
        }
        private boolean validMenuTarget(JSONObject original,String copyText,boolean editable){
            if(!currentRoom()||club==null||!joined(club)||editable!=writable||editable!=roomWritable(club,event))return false;
            String id=original.optString("id");
            if(id.isEmpty()||original.optBoolean("deleted"))return false;
            for(JSONObject item:MainActivity.rows(items)){
                if(!id.equals(item.optString("id")))continue;
                if(item.optBoolean("deleted")||!item.optString("authorId").equals(original.optString("authorId")))return false;
                String title=tools.title(item.optJSONObject("entity"));
                if(!copyText.equals(title.isEmpty()?item.optString("body"):title))return false;
                if(editable)for(String emoji:MESSAGE_REACTIONS)if(reacted(item,emoji)!=reacted(original,emoji))return false;
                return true;
            }
            return false;
        }
        private void menuDismissed(PopupWindow dismissed){
            if(messagePopup!=dismissed)return;
            messagePopup=null;
            menuValid=null;
            // The selection callback still needs its attached anchor after dismiss().
            if(pendingDraw)ui.post(()->{if(pendingDraw&&currentRoom())render(pendingEnd);});
        }
        private void messageMenu(View anchor,JSONObject message,boolean mine,String copyText,Runnable replyAction,Runnable manage){
            boolean editable=writable;
            BooleanSupplier valid=()->validMenuTarget(message,copyText,editable);
            if(!valid.getAsBoolean())return;
            ArrayList<String> labels=new ArrayList<>(),icons=new ArrayList<>();
            ArrayList<Runnable> actions=new ArrayList<>();
            if(writable){labels.add("답장");icons.add("reply");actions.add(replyAction);}
            if(!copyText.trim().isEmpty()){
                labels.add("복사");icons.add("copy");actions.add(()->{
                    android.content.ClipboardManager clipboard=(android.content.ClipboardManager)a.getSystemService(Context.CLIPBOARD_SERVICE);
                    if(clipboard!=null){
                        clipboard.setPrimaryClip(ClipData.newPlainText("메시지",copyText));
                        if(Build.VERSION.SDK_INT<33)a.toast("메시지를 복사했어요.");
                    }
                });
            }
            labels.add(mine?"삭제":"신고");icons.add(mine?"trash2":"flag");actions.add(manage);
            boolean[] selected=new boolean[writable?MESSAGE_REACTIONS.length:0];
            for(int i=0;i<selected.length;i++)selected[i]=reacted(message,MESSAGE_REACTIONS[i]);
            messagePopup=NativeMessageMenu.show(a,anchor,writable?MESSAGE_REACTIONS:new String[0],writable?REACTION_LABELS:new String[0],selected,
                index->{if(valid.getAsBoolean())toggleReaction(message,index);},labels.toArray(new String[0]),icons.toArray(new String[0]),true,
                index->{if(valid.getAsBoolean())actions.get(index).run();},this::menuDismissed);
            if(messagePopup!=null)menuValid=valid;
        }

        private View bubble(JSONObject message){
            String author=message.optString("authorId");
            boolean mine=author.equals(user.id),deleted=message.optBoolean("deleted");
            LinearLayout frame=a.row();
            frame.setGravity(Gravity.TOP);
            frame.setPadding(a.dp(mine?40:0),a.dp(4),a.dp(mine?0:12),a.dp(4));
            if(!mine){
                LinearLayout avatar=a.row();avatar.setGravity(Gravity.CENTER);
                addAvatar(avatar,person(club,author),38,true);
                frame.addView(avatar,a.dp(44),a.dp(44));a.gap(frame,8);
            }
            LinearLayout row=a.col();row.setGravity(mine?Gravity.END:Gravity.START);
            frame.addView(row,a.fill());
            TextView time=messageTime(message);
            if(!mine){
                LinearLayout meta=a.row();
                TextView authorName=a.limit(a.txt(name(club,author),12,INK,true),1);
                meta.addView(authorName,new LinearLayout.LayoutParams(WRAP,WRAP,1));
                a.gap(meta,8);meta.addView(time,WRAP,WRAP);
                row.addView(meta,WRAP,WRAP);a.gap(row,4);
            }
            String body=deleted?"삭제된 메시지":message.optString("body");
            if(body.isEmpty()&&message.has("stickerId"))body="이모티콘";
            LinearLayout content=a.col();a.pad(content,12,8);content.setMinimumHeight(a.dp(44));content.setMinimumWidth(a.dp(44));
            content.setGravity(Gravity.CENTER_VERTICAL);
            GradientDrawable bubbleStyle=a.chatBubble(mine);
            boolean highlighted=!deleted&&!highlightedMessage.isEmpty()&&message.optString("id").equals(highlightedMessage);
            if(highlighted)bubbleStyle.setStroke(a.dp(2),TEAL);
            content.setBackground(bubbleStyle);
            if(highlighted){row.addView(a.txt("선택한 원문",12,TEAL,true),WRAP,WRAP);a.gap(row,4);}
            String replyId=message.optString("replyToMessageId");
            View quote=null;
            if(!deleted&&!replyId.isEmpty()) {
                JSONObject origin=message.optJSONObject("replyPreview");
                if (origin==null) {
                    for (JSONObject candidate:MainActivity.rows(items)) {
                        if (candidate.optString("id").equals(replyId)) { origin=candidate; break; }
                    }
                }
                if (origin==null) quote=a.addChatQuote(content,"","원문을 볼 수 없어요.",mine);
                else if (origin.optBoolean("deleted")) quote=a.addChatQuote(content,"","삭제된 메시지예요.",mine);
                else {
                    String by=origin.optString("authorId");
                    String original=origin.optString("text",origin.optString("body"));
                    if (original.isEmpty() && origin.has("stickerId")) original="이모티콘";
                    if (original.isEmpty()) original="메시지";
                    quote=a.addChatQuote(content,by.equals(user.id)?"나":name(club,by),original,mine);
                }
            }
            JSONObject toolReference=deleted?null:message.optJSONObject("entity");
            String toolTitle=tools.title(toolReference);
            TextView toolOpen=null;
            JSONObject proposal=deleted?null:message.optJSONObject("placeProposal");
            String sharedPlaceId=proposal==null?"":proposal.optString("publicPlaceId");
            JSONObject sharedPlace=sharedPlaceId.isEmpty()?null:a.find("places",sharedPlaceId);
            if(sharedPlace!=null&&!sharedPlace.optBoolean("personal")){
                LinearLayout card=a.row(),info=a.col();
                String title=sharedPlace.optString("name"),area=sharedPlace.optString("area");
                if(!sharedPlace.optString("image").isEmpty()){
                    card.addView(a.photo(sharedPlace.optString("image"),48,8),a.dp(48),a.dp(48));a.gap(card,8);
                }
                info.addView(a.limit(a.txt(title,14,INK,true),2),MATCH,WRAP);
                info.addView(a.limit(a.txt(area.isEmpty()?"장소 제안":area,12,GRAY,false),1),MATCH,WRAP);
                card.addView(info,new LinearLayout.LayoutParams(a.dp(132),WRAP,1f));a.gap(card,6);
                card.addView(a.icon("mappin",19,TEAL));
                content.addView(card,WRAP,WRAP);
                content.setContentDescription(title+" · "+area+" 장소 상세");
                content.setOnClickListener(v->a.go("place:"+sharedPlaceId));
            }else if(toolTitle.isEmpty())content.addView(a.txt(body,14,INK,false),WRAP,WRAP);
            else {
                String readableTitle=toolTitle.replaceFirst(" · 완료$","\u00a0·\u00a0완\u2060료")
                    .replaceFirst(" · 마감$","\u00a0·\u00a0마\u2060감");
                TextView toolLabel=a.wrapWords(a.limit(a.txt(readableTitle,14,INK,false),3));
                toolLabel.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
                toolLabel.setContentDescription(toolTitle);
                content.addView(toolLabel,WRAP,WRAP);
                toolOpen=a.link("열기",TEAL,()->tools.open(toolReference));
                content.addView(toolOpen,WRAP,WRAP);
            }
            row.addView(content,WRAP,WRAP);
            if(!deleted) {
                JSONObject reactions=message.optJSONObject("reactions");
                if(reactions!=null){
                    ArrayList<String> counts=new ArrayList<>();
                    for(String emoji:MESSAGE_REACTIONS){
                        JSONArray members=reactions.optJSONArray(emoji);
                        if(members!=null&&members.length()>0)counts.add(emoji+" "+members.length());
                    }
                    if(!counts.isEmpty()){
                        a.gap(row,4);
                        TextView summary=a.txt(String.join("  ·  ",counts),12,INK,false);
                        a.pad(summary,8,6);summary.setBackground(a.bg(LIGHT,12));
                        summary.setContentDescription("메시지 공감 "+String.join(", ",counts));
                        if(writable)a.tappable(summary,()->reactionPicker(message));
                        row.addView(summary,WRAP,WRAP);
                    }
                }
            }
            if(mine){a.gap(row,4);row.addView(time,WRAP,WRAP);}
            if(!deleted){
                Runnable replyAction=()->{
                    if(!writable||!currentRoom())return;
                    replyTo=message.optString("id");
                    String original=toolTitle.isEmpty()?message.optString("body"):toolTitle;
                    if(original.isEmpty())original=message.has("stickerId")?"이모티콘":"메시지";
                    reply.showReply(mine?"나":name(club,author),original);
                    String selectedReply=replyTo;
                    a.focusChatReply(input,()->currentRoom()&&replyTo.equals(selectedReply));
                };
                Runnable manage=()->{
                    if(mine) confirm("메시지를 삭제할까요?","삭제",
                            ()->command(group,"delete-message",object("activityId",activity,"id",message.optString("id")),this::load));
                    else report(message,"MESSAGE");
                };
                String copyText=toolTitle.isEmpty()?message.optString("body"):toolTitle;
                Consumer<View> options=anchor->messageMenu(anchor,message,mine,copyText,replyAction,manage);
                bindMessageMenu(content,options);
                if(quote!=null)bindMessageMenu(quote,ignored->options.accept(content));
                if(toolOpen!=null)bindMessageMenu(toolOpen,ignored->options.accept(content));
                if(writable){
                    gestures.offerSwipeReply(content,mine,replyAction);
                    if(quote!=null)gestures.offerSwipeReply(quote,mine,replyAction);
                }
            }
            return frame;
        }
        private TextView messageTime(JSONObject message){
            String clock=stamp(message);
            try{
                clock=Instant.parse(message.optString("createdAt")).atZone(ZoneId.of("Asia/Seoul"))
                    .format(DateTimeFormatter.ofPattern("a hh:mm",Locale.KOREAN));
            }catch(DateTimeException invalid){ /* Keep the existing timestamp fallback. */ }
            TextView time=a.txt(clock,12,GRAY,false);time.setSingleLine(true);
            return time;
        }
        private View post(JSONObject post){
            LinearLayout row=a.col();a.pad(row,0,16);
            int kind=Arrays.asList(postCodes).indexOf(post.optString("category"));
            LinearLayout head=a.row();
            addAvatar(head,person(club,post.optString("authorId")),32,false);
            a.gap(head,8);
            LinearLayout identity=a.col();
            identity.addView(a.txt(name(club,post.optString("authorId"))+(kind>0?" · "+postTypes[kind]:""),12,kind==1?RED:INK,true),MATCH,WRAP);
            a.gap(identity,4);
            identity.addView(a.txt(stamp(post),12,GRAY,false),MATCH,WRAP);
            if(activity.isEmpty()){
                String source=post.optString("activityId");
                String sourceName=source.isEmpty()?"모임 전체":boardActivityNames.optString(source,"약속 게시글");
                a.gap(identity,3);identity.addView(a.txt(source.isEmpty()?sourceName:"약속 · "+sourceName,12,TEAL,false),MATCH,WRAP);
            }
            head.addView(identity,a.fill());
            if(!post.optBoolean("deleted")&&!post.optString("authorId").equals(user.id))head.addView(a.link("신고",GRAY,()->report(post,"POST")));
            row.addView(head,MATCH,WRAP);a.gap(row,8);
            row.addView(a.txt(post.optString("title"),17,INK,true));a.gap(row,8);
            String text=post.optString("body");
            TextView message=a.txt(text,14,INK,false);row.addView(message,MATCH,WRAP);
            if(text.length()>140||text.split("\n",5).length>4){
                final boolean[] expanded={false};a.limit(message,4);
                TextView disclosure=a.link("본문 펼치기",TEAL,()->{});row.addView(disclosure,WRAP,WRAP);
                disclosure.setOnClickListener(v->{expanded[0]=!expanded[0];message.setMaxLines(expanded[0]?Integer.MAX_VALUE:4);
                    disclosure.setText(expanded[0]?"본문 접기":"본문 펼치기");});
            }
            for(JSONObject rating:MainActivity.rows(post.optJSONArray("placeRatings")))note(row,rating.optString("placeName")+"  ★ "+rating.optInt("rating"));
            int photoCount=post.optInt("photoCount");
            if(photoCount>0){
                JSONObject preview=post.optJSONObject("previewPhoto");
                if(preview!=null) {
                    a.gap(row,12);
                    ImageView thumbnail=addCover(row,preview.optString("url"),"첨부 사진 미리보기");
                    if(thumbnail!=null) a.tappable(thumbnail,()->photos(post));
                }
            }
            if(!post.optBoolean("deleted")||photoCount>0){
                LinearLayout buttons=a.row();
                if(!post.optBoolean("deleted")){
                    JSONArray likes=post.optJSONArray("likes");
                    boolean liked=MainActivity.has(likes,user.id);
                    if(canWriteBoard())buttons.addView(a.link((liked?"♥ ":"♡ ")+(likes==null?0:likes.length()),liked?RED:GRAY,
                        ()->command(group,"like",object("postId",post.optString("id"),"selected",!liked,"activityId",post.optString("activityId")),this::load)));
                    buttons.addView(a.link("댓글 "+MainActivity.rows(post.optJSONArray("comments")).size(),INK,()->comments(post)));
                }
                if(photoCount>0){
                    buttons.addView(new Space(a),a.fill());
                    buttons.addView(a.link("사진 "+photoCount+"장 보기",TEAL,()->photos(post)));
                }
                row.addView(buttons,MATCH,WRAP);
            }
            a.line(row);return row;
        }
        private void comments(JSONObject item) {
            SharedRooms.this.comments(club,group,item,"comment",this::load,canWriteBoard());
        }
        private void photos(JSONObject post) {
            requestWithFeedback("사진을 불러오는 중…",() -> (JSONArray) user.request(RPC + "board_photos", object("p_group_id", group, "p_post_id", post.optString("id"))),
                rows -> showPhotos("첨부 사진", rows, null), SharedRooms.this::error);
        }
        private void focus(EditText field){
            field.requestFocus();
            field.post(()->a.getSystemService(android.view.inputmethod.InputMethodManager.class)
                    .showSoftInput(field,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT));
        }
        private final class MentionToken {
            final String uid,text;
            MentionToken(String uid,String text){this.uid=uid;this.text=text;}
        }
        private boolean mentionBoundary(String text,int offset){
            return offset==0 || Character.isWhitespace(text.charAt(offset-1)) || "([{".indexOf(text.charAt(offset-1))>=0;
        }
        private void showMentionSuggestions(){
            mentionSuggestions.removeAllViews();
            mentionSuggestions.setVisibility(View.GONE);
            if(!writable||club==null)return;
            Editable draft=input.getText();
            String text=draft.toString();
            int caret=input.getSelectionStart();
            if(caret<=0||caret!=input.getSelectionEnd())return;
            int start=text.lastIndexOf('@',caret-1);
            if(start<0||!mentionBoundary(text,start))return;
            for(MentionToken token:draft.getSpans(0,draft.length(),MentionToken.class)){
                int tokenStart=draft.getSpanStart(token),tokenEnd=draft.getSpanEnd(token);
                if(tokenStart<0||tokenEnd<=tokenStart||!text.substring(tokenStart,tokenEnd).equals(token.text))draft.removeSpan(token);
                else if(tokenStart<=start&&start<tokenEnd)return;
            }
            String query=text.substring(start+1,caret);
            if(query.length()>80||query.matches("(?s).*[\\r\\n@.,!?;:<>/\\\\].*"))return;
            int count=0;
            for(JSONObject member:MainActivity.rows(club.optJSONArray("members"))){
                String uid=member.optString("id"),display=member.optString("name").trim();
                if(uid.isEmpty()||uid.equals(user.id)||display.isEmpty()||display.length()>120
                    ||display.matches("(?s).*[\\x00-\\x1f\\x7f].*")||!display.toLowerCase(Locale.ROOT).contains(query.toLowerCase(Locale.ROOT)))continue;
                TextView choice=a.link("@"+display,TEAL,()->{
                    if(!text.equals(input.getText().toString())||input.getSelectionStart()!=caret)return;
                    Editable value=input.getText();
                    String tokenText="@"+display;
                    if(value.length()-(caret-start)+tokenText.length()+1>4000){a.toast("메시지 길이를 확인해 주세요.");return;}
                    value.replace(start,caret,tokenText+" ");
                    value.setSpan(new MentionToken(uid,tokenText),start,start+tokenText.length(),Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                    input.setSelection(start+tokenText.length()+1);
                    mentionSuggestions.setVisibility(View.GONE);
                });
                a.limit(choice,1);mentionSuggestions.addView(choice,MATCH,WRAP);
                if(++count==3)break;
            }
            mentionSuggestions.setVisibility(count==0?View.GONE:View.VISIBLE);
        }
        private JSONArray selectedMentions(String text){
            Editable value=input.getText();
            String raw=value.toString();
            int leading=0;while(leading<raw.length()&&raw.charAt(leading)<=32)leading++;
            MentionToken[] tokens=value.getSpans(0,value.length(),MentionToken.class);
            Arrays.sort(tokens,Comparator.comparingInt(value::getSpanStart));
            JSONArray result=new JSONArray();
            int previousEnd=0;
            for(MentionToken token:tokens){
                int start=value.getSpanStart(token)-leading,end=value.getSpanEnd(token)-leading;
                if(start<previousEnd||end<=start||end>text.length()||!text.substring(start,end).equals(token.text)
                    ||!mentionBoundary(text,start)||person(club,token.uid)==null)continue;
                result.put(object("groupId",group,"roomId",activity.isEmpty()?"group:"+group:"activity:"+activity,
                    "userId",token.uid,"start",start,"end",end,"text",token.text));
                previousEnd=end;
                if(result.length()==50)break;
            }
            return result;
        }
        private void clearReply(){
            replyTo="";
            reply.clearReply();
        }
        private void send(){
            if(!writable)return;
            String text=input.getText().toString().trim();
            if(text.isEmpty()){input.setError("메시지를 입력해 주세요.");return;}
            JSONObject data=object("id",key(),"body",text,"activityId",activity);
            String sentReply=replyTo;
            if(!sentReply.isEmpty())put(data,"replyTo",sentReply);
            JSONArray mentions=selectedMentions(text);
            if(mentions.length()>0)put(data,"mentions",mentions);
            command(group,"send",data,()->{
                if(input.getText().toString().trim().equals(text))input.setText("");
                if(replyTo.equals(sentReply))clearReply();
                filter.setText("");before="";showLatest=true;pages.clear();load();
            });
        }
        private void chooseReviewPlace(Consumer<JSONObject> selected){
            ArrayList<JSONObject> catalogue=new ArrayList<>();
            for(JSONObject place:a.rows("places"))if(!place.optBoolean("personal")&&!place.optString("id").isEmpty())catalogue.add(place);
            String venue=event==null?"":event.optString("venuePlaceId");
            catalogue.sort(Comparator.comparing((JSONObject p)->!venue.equals(p.optString("id"))).thenComparing(p->p.optString("name")));
            LinearLayout panel=form();EditText search=field(panel,"장소 이름·지역 검색",120);
            ListView results=new ListView(a);results.setDividerHeight(a.dp(1));panel.addView(results,MATCH,a.dp(280));
            TextView empty=a.txt("검색한 등록 장소가 없어요.",13,GRAY,false);panel.addView(empty,MATCH,WRAP);
            ArrayList<JSONObject> matches=new ArrayList<>();
            Runnable update=()->{
                String term=search.getText().toString().trim().toLowerCase(Locale.ROOT);matches.clear();
                ArrayList<String> names=new ArrayList<>();
                for(JSONObject p:catalogue){
                    String label=p.optString("name")+" · "+a.placeLabel(p)+" · "+p.optString("area");
                    if((label+" "+p.optString("address")).toLowerCase(Locale.ROOT).contains(term)){matches.add(p);names.add(label);}
                }
                results.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_list_item_1,names));
                empty.setVisibility(matches.isEmpty()?View.VISIBLE:View.GONE);results.setVisibility(matches.isEmpty()?View.GONE:View.VISIBLE);
            };
            search.addTextChangedListener(new TextWatcher(){
                public void beforeTextChanged(CharSequence s,int start,int count,int after){}
                public void onTextChanged(CharSequence s,int start,int before,int count){update.run();}
                public void afterTextChanged(Editable s){}
            });
            AlertDialog picker=NativeDialogs.builder(a).setTitle("후기 장소 선택").setView(panel)
                .setNegativeButton("취소",null).setNeutralButton("장소 평가 안 함",(dialog,which)->selected.accept(null)).show();
            results.setOnItemClickListener((parent,v,index,id)->{JSONObject place=matches.get(index);picker.dismiss();selected.accept(place);});
            update.run();
        }
        private void compose(){compose("");}
        private void compose(String initialPlaceId){
            if(club==null||!canWriteBoard())return;
            LinearLayout fields=form();EditText title=field(fields,"제목",180),body=field(fields,"내용",12000);
            body.setSingleLine(false);body.setMinLines(4);body.setMaxLines(8);body.setGravity(Gravity.TOP);
            boolean notice=user.id.equals(club.optString("ownerId"))||event!=null&&user.id.equals(event.optString("leadId"));
            String[] labels=notice?new String[]{"이야기","질문","후기","공지"}:new String[]{"이야기","질문","후기"};
            String[] categories={"FREE","QUESTION","REVIEW","NOTICE"};
            Spinner category=new Spinner(a);
            category.setContentDescription("게시글 분류");
            category.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_spinner_dropdown_item,labels));
            category.setSelection(activity.isEmpty()&&initialPlaceId.isEmpty()?0:2);fields.addView(category,MATCH,a.dp(44));a.gap(fields,8);
            LinearLayout reviewDetails=a.col();
            reviewDetails.addView(a.txt("장소 평가 (선택)",14,INK,true),MATCH,WRAP);a.gap(reviewDetails,6);
            TextView selectPlace=a.btn("평가할 장소 선택",false,()->{});reviewDetails.addView(selectPlace,MATCH,WRAP);a.gap(reviewDetails,6);
            RatingBar stars=new RatingBar(a);stars.setNumStars(5);stars.setStepSize(1);stars.setRating(0);stars.setContentDescription("장소 별점");
            reviewDetails.addView(stars,WRAP,WRAP);stars.setVisibility(View.GONE);
            JSONObject[] reviewPlace={null};
            Consumer<JSONObject> applyPlace=place->{
                reviewPlace[0]=place;stars.setRating(0);stars.setVisibility(place==null?View.GONE:View.VISIBLE);
                selectPlace.setText(place==null?"평가할 장소 선택":place.optString("name")+" 변경");
            };
            selectPlace.setOnClickListener(v->chooseReviewPlace(applyPlace));
            if(!initialPlaceId.isEmpty()){JSONObject meetingPlace=a.find("places",initialPlaceId);if(meetingPlace!=null&&!meetingPlace.optBoolean("personal"))applyPlace.accept(meetingPlace);}
            reviewDetails.setVisibility(category.getSelectedItemPosition()==2?View.VISIBLE:View.GONE);fields.addView(reviewDetails,MATCH,WRAP);a.gap(reviewDetails,8);
            category.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){
                public void onItemSelected(AdapterView<?> parent,View view,int index,long id){reviewDetails.setVisibility("REVIEW".equals(categories[index])?View.VISIBLE:View.GONE);}
                public void onNothingSelected(AdapterView<?> parent){reviewDetails.setVisibility(View.GONE);}
            });
            String[] attachment={null};
            String postId=key(),photoId=key();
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
                JSONObject data=object("id",postId,"title",title.getText().toString().trim(),"body",body.getText().toString().trim(),"category",selected,"activityId",activity);
                if("REVIEW".equals(selected)&&reviewPlace[0]!=null){
                    int score=Math.round(stars.getRating());if(score<1){a.toast("장소 별점을 선택하거나 장소 평가를 해제해 주세요.");return;}
                    put(data,"placeRatings",new JSONArray().put(object("placeId",reviewPlace[0].optString("id"),"placeName",reviewPlace[0].optString("name"),"rating",score)));
                }
                if(attachment[0]!=null) put(data,"attachments",new JSONArray().put(object("id",photoId,"url",attachment[0],"caption",title.getText().toString())));
                command(group,"post",data,()->{dialog.dismiss();before="";pages.clear();load();});
            });
            edit.setOnDismissListener(d->{picked=null;attachment[0]=null;});
        }
    }
}
