package kr.moimin.android;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.text.*;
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
import java.util.function.Consumer;
import java.util.regex.Pattern;

public final class MainActivity extends NativeUi {
    JSONObject state;
    String uid;
    private Community community;
    private SharedRooms shared;
    private NativeOAuth oauth;
    private Planner planner;
    private NativeSettlement settlement;
    private String homeKind = "전체";
    private boolean homeExpanded;
    private boolean pastGroupSchedule;
    private boolean expandedTopics;
    private String subtopic = "";
    private final List<String> tabs=Arrays.asList("home","find","mine","chats","profile");
    private final ArrayList<String> history=new ArrayList<>();
    private String route="home", topic="", region="", district="", search="", placeSearch="", placeKind="", mineKind="";
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private final ExecutorService bookmarkIo=Executors.newSingleThreadExecutor();
    private NativeSupport supportScreen;
    private boolean loadingBookmarks,savingBookmark,bookmarksLoaded,bookmarkSyncFailed;
    private volatile KoreanSearch model;
    private NativePlaceDistance placeDistance, recommendationLocation;
    private long catalogRevision;
    private SharedPreferences prefs;
    private NativeAccount.Session account;
    private String authOrigin = "";
    private boolean accountOnly, review;
    private String accountScope;
    private boolean processingAccount, restoringAccount, started;
    private String pendingInviteLink="";
    private AlertDialog accountPending, regionPending;
    private static final String DEMO_ID = "spotlog-local-review-member";
    private AtomicFile store;
    private static final ZoneId KST=ZoneId.of("Asia/Seoul");
    private static final String[] kinds={"LANDMARK","CULTURE","FOOD","CAFE","STAY","SHOP","LEISURE"};
    private static final String[] kindNames={"명소","문화시설","음식점","카페","숙소","쇼핑","레저"};

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if(saved!=null)pendingInviteLink=saved.getString("pendingInviteLink","");
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        accountOnly=NativeAccount.accountOnly(this);
        authOrigin=NativeAccount.origin(this);
        if (!authOrigin.isEmpty()) oauth = new NativeOAuth(this, authOrigin, io, this::finishOAuthLogin);
        if (!authOrigin.isEmpty() && NativeAccount.current == null && NativeSessionStore.hasCredential(this)) {
            restoreAccount(saved);
        } else initializeAccount(saved);
    }

    private void restoreAccount(Bundle saved) {
        restoringAccount = true;
        route = "login";
        LinearLayout page = scroll(screen("로그인 확인", false));
        gap(page, 16);
        page.addView(loadingRow(this, "로그인 상태를 확인하고 있어요."), MATCH, WRAP);
        io.execute(() -> {
            try {
                NativeAccount.restore(getApplicationContext(), authOrigin);
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) completeRestore(saved, false);
                });
            } catch (IOException | JSONException unavailable) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) restoreUnavailable(saved);
                });
            }
        });
    }

    private void restoreUnavailable(Bundle saved) {
        LinearLayout page = scroll(screen("로그인 확인", false));
        gap(page, 16);
        page.addView(txt("서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.", 15, INK, false));
        gap(page, 16);
        page.addView(btn("다시 시도", true, () -> restoreAccount(saved)), MATCH, WRAP);
        page.addView(link("다른 계정으로 로그인", GRAY, () -> {
            restoreAccountScreenWhileDiscarding(saved);
        }), MATCH, WRAP);
    }

    private void restoreAccountScreenWhileDiscarding(Bundle saved) {
        LinearLayout page = scroll(screen("로그인 확인", false));
        gap(page, 16);
        page.addView(loadingRow(this, "저장된 로그인 정보를 지우고 있어요."), MATCH, WRAP);
        io.execute(() -> {
            NativeAccount.discardSaved(getApplicationContext());
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) completeRestore(saved, true);
            });
        });
    }

    private void completeRestore(Bundle saved, boolean switchAccount) {
        restoringAccount = false;
        initializeAccount(saved);
        if (switchAccount && community != null) go("login");
        if (started) startAccountServices();
    }

    private void initializeAccount(Bundle saved) {
        account=NativeAccount.current;
        if (account!=null && !account.origin.equals(authOrigin)) {
            NativeAccount.invalidate(getApplicationContext(), account);
            account=null;
        }
        review=!accountOnly && account==null && getSharedPreferences("review",MODE_PRIVATE).getBoolean("signed",false);
        accountScope=account==null ? (review ? "review" : "guest") : "account-"+account.id;
        prefs=getSharedPreferences(accountScope,MODE_PRIVATE);
        store=new AtomicFile(new File(getFilesDir(),accountScope+"-data.json"));
        try {
            boolean found=store.getBaseFile().exists();
            state=found ? new JSONObject(new String(store.readFully(),StandardCharsets.UTF_8)) : read("seed.json");
            if (!found) shiftReviewDates();
            uid=account!=null ? account.id : (review ? DEMO_ID : "guest");
            if (found && !uid.equals(state.optString("viewerId"))) throw new JSONException("Account mismatch");
            if (!found && !review) {
                put(state,"viewerId",uid);
                put(state,"viewerName",account==null?"게스트":account.name);
                if (account!=null) {
                    JSONObject member=new JSONObject().put("id",uid).put("name",account.name);
                    state.getJSONArray("members").put(member);
                }
            }
            if (!found) save();
        } catch(Exception badData) {
            NativeDialogs.builder(this).setMessage("이 계정의 기기 데이터를 불러오지 못했어요. 앱을 다시 열어 주세요.")
                .setPositiveButton("닫기",(d,i)->finish()).setCancelable(false).show();
            return;
        }
        community=new Community(this);planner=new Planner(this);settlement=new NativeSettlement(this);
        if (account!=null) shared=new SharedRooms(this, account, community);
        io.execute(()->{try{model=new KoreanSearch(getAssets());}catch(Exception error){android.util.Log.w("Moimin","Local model unavailable",error);}});
        region=prefs.getString("region","");district=prefs.getString("district","");
        String[] savedArea=NativeAreas.format(region,district).split(" ",2);
        region=savedArea[0];district=savedArea.length>1?savedArea[1]:"";
        if(shared!=null)shared.applyArea(NativeAreas.format(region,district));
        if(signedIn()){
            if (saved!=null && !accountScope.equals(saved.getString("scope"))) saved=null;
            route=saved==null?"home":saved.getString("route","home");
            if(saved!=null&&saved.getStringArrayList("history")!=null)history.addAll(saved.getStringArrayList("history"));
            if(route.equals("login"))route="home";
        } else {
            route=accountOnly ? "login" : "home";
        }
        refresh();
        if (account != null) {loadAccountPlaces(account);loadAccountBookmarks(account);}
    }

    private void loadAccountPlaces(NativeAccount.Session session) {
        final long requestedRevision=catalogRevision;
        new Thread(() -> {
            final JSONArray places;
            try {
                places = session.places();
            } catch (IOException | JSONException unavailable) {
                // Keep the last successful catalog or the bundled places offline.
                return;
            }
            if (places.length() == 0) return;
            for (JSONObject place : rows(places)) {
                if (place.optString("id").isEmpty() || place.optString("name").isEmpty()) return;
            }
            if (rows(places).size() != places.length()) return;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || NativeAccount.current != session || requestedRevision!=catalogRevision) return;
                if (!replaceCatalog(places)) return;
                if ((route.equals("places") || route.equals("saved")) && !(getCurrentFocus() instanceof EditText)) {
                    refresh();
                }
            });
        }, "MoiminPlaceCatalog").start();
    }
    boolean replaceCatalog(JSONArray places) {
        if (places == null || places.length() == 0 || rows(places).size() != places.length()) return false;
        for (JSONObject place : rows(places)) if (place.optString("id").isEmpty() || place.optString("name").isEmpty()) return false;
        // The server's public retrieval catalog may omit presentation-only fields. Restore those
        // from the bundled public record of the same ID, while honoring server membership and fields.
        Map<String,JSONObject> bundled=new HashMap<>();
        try{for(JSONObject place:rows(read("seed.json").optJSONArray("places")))bundled.put(place.optString("id"),place);}
        catch(Exception missingSeed){ /* The server catalog remains usable without bundled metadata. */ }
        for(JSONObject place:rows(places)){
            if("KAKAO".equals(place.optString("source")))continue;
            JSONObject local=bundled.get(place.optString("id"));if(local==null)continue;
            if(!local.optString("name").equals(place.optString("name"))||!local.optString("kind").equals(place.optString("kind"))
                    ||!local.optString("area").equals(place.optString("area")))continue;
            for(String field:new String[]{"image","photos","address","duration","note","hook","bestTime","video","motionImages"})
                if(missingCatalogField(place.opt(field))&&!missingCatalogField(local.opt(field)))put(place,field,local.opt(field));
            String image=place.optString("image").replaceFirst("^/","");
            if(!image.isEmpty()&&image.equals(local.optString("image").replaceFirst("^/","")))
                for(String field:new String[]{"imageCredit","imageSourceUrl","imageLicenseUrl"})
                    if(missingCatalogField(place.opt(field))&&!missingCatalogField(local.opt(field)))put(place,field,local.opt(field));
        }
        if (places.toString().equals(state.optString("places"))) return false;
        catalogRevision++;
        put(state,"places",places);
        save();
        return true;
    }
    private static boolean missingCatalogField(Object value){
        return value==null||value==JSONObject.NULL||value instanceof String&&((String)value).trim().isEmpty()
            ||value instanceof JSONArray&&((JSONArray)value).length()==0;
    }
    void rememberBusiness(JSONObject place) {
        String id=place.optString("id");
        if (!id.startsWith("kakao-") || place.optString("name").isEmpty()) return;
        JSONArray updated=new JSONArray();
        for(JSONObject existing:rows("places"))if(!id.equals(existing.optString("id")))updated.put(existing);
        updated.put(place);
        catalogRevision++;
        put(state,"places",updated);
        save();
    }
    NativeVenueKnowledge venueKnowledge() { return new NativeVenueKnowledge(this,account,io); }
    NativeBusinessSearch businessSearch() { return new NativeBusinessSearch(this,account,io); }
    boolean canSearchBusinesses() { return account!=null && account==NativeAccount.current; }
    PlaceRecommendation.Criteria placeCriteria(String query,String kind) { return PlaceRecommendation.parse(query,kind,rows("places")); }
    List<JSONObject> recommendedPlaces(PlaceRecommendation.Criteria criteria) { return PlaceRecommendation.rank(criteria,rows("places"),model); }
    List<JSONObject> rankBusinesses(PlaceRecommendation.Criteria criteria,List<JSONObject> candidates) { return PlaceRecommendation.rank(criteria,candidates,model); }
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
    @Override protected void onResume(){
        super.onResume();
        if (account!=null && account!=NativeAccount.current) {
            toast("다시 로그인해 주세요.");
            recreate();
        } else if (!restoringAccount && !processingAccount && oauth != null) oauth.resumed();
    }
    @Override protected void onStart() {
        super.onStart();
        started = true;
        startAccountServices();
        refreshSupport();
    }
    private void startAccountServices() {
        if (restoringAccount || community == null) return;
        if (shared != null && !processingAccount) shared.start();
        if(account!=null&&!processingAccount)loadAccountBookmarks(account);
        NativePush.resume(this);
        NativePush.handleIntent(this, getIntent());
        handleInvitationIntent(getIntent());
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (restoringAccount || community == null) return;
        if (oauth != null && Intent.ACTION_VIEW.equals(intent.getAction())
                && NativeOAuth.RETURN_URI.equals(intent.getDataString())) oauth.resumed();
        NativePush.handleIntent(this, intent);
        handleInvitationIntent(intent);
    }
    private void handleInvitationIntent(Intent intent){
        Uri uri=intent!=null&&Intent.ACTION_VIEW.equals(intent.getAction())?intent.getData():null;
        if(uri!=null&&"moimin-invite".equals(uri.getScheme())&&"join".equals(uri.getHost())){
            String link=uri.getQueryParameter("link");intent.setData(null);setIntent(intent);
            if(link!=null&&link.length()<=600)pendingInviteLink=link;
        }
        if(pendingInviteLink.isEmpty())return;
        if(shared==null||processingAccount){if(!route.equals("login")&&shared==null)go("login");return;}
        String link=pendingInviteLink;pendingInviteLink="";shared.openInviteLink(link);
    }
    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (NativePush.permissionResult(this, requestCode)) return;
        if(requestCode==NativePlaceDistance.REQUEST_PERMISSION && recommendationLocation!=null)recommendationLocation.locate();
    }
    void requestRecommendationLocation(NativePlaceDistance target){
        if(recommendationLocation!=null&&recommendationLocation!=target)recommendationLocation.cancelLookup();
        recommendationLocation=target;
        if(checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED)target.locate();
        else requestPermissions(new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION,android.Manifest.permission.ACCESS_COARSE_LOCATION},NativePlaceDistance.REQUEST_PERMISSION);
    }
    void openPushDestination(JSONObject source) {
        if (shared != null && !processingAccount) shared.openPushDestination(source);
    }
    private void finishOAuthLogin(NativeAccount.Session session) {
        accountChange("로그인 완료 중…", () -> establishAccount(session));
    }
    private void establishAccount(NativeAccount.Session session) {
        if (!accountOnly) getSharedPreferences("review", MODE_PRIVATE).edit().putBoolean("signed", false).commit();
        if (!NativeAccount.activate(getApplicationContext(), session)) {
            runOnUiThread(() -> toast("이 기기에서 로그인 상태를 저장하지 못했어요."));
        }
    }
    @Override protected void onStop(){started=false;if(shared!=null)shared.stop();if(recommendationLocation!=null)recommendationLocation.cancelLookup();if(regionPending!=null&&regionLookup!=null)regionPending.cancel();super.onStop();}
    @Override protected void onDestroy(){
        if (accountPending != null) accountPending.dismiss();
        if (regionPending != null) regionPending.dismiss();
        if (recommendationLocation != null) recommendationLocation.cancelLookup();
        if (oauth != null) oauth.destroy();
        if (shared != null) shared.destroy();
        bookmarkIo.shutdownNow();
        io.shutdown();
        super.onDestroy();
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
        super.onActivityResult(requestCode,resultCode,data);
        if(shared!=null)shared.result(requestCode,resultCode,data);
        else if(community!=null)community.result(requestCode,resultCode,data);
    }
    @Override protected void onSaveInstanceState(Bundle out){
        super.onSaveInstanceState(out);out.putString("scope",accountScope);out.putString("route",route);out.putStringArrayList("history",new ArrayList<>(history));
        out.putString("pendingInviteLink",pendingInviteLink);
    }
    static void put(JSONObject o,String k,Object v){try{o.put(k,v);}catch(JSONException x){throw new IllegalArgumentException(x);}}
    static JSONObject obj(JSONObject o,String key){JSONObject r=o==null?null:o.optJSONObject(key);return r==null?new JSONObject():r;}
    static List<JSONObject> rows(JSONArray data){
        List<JSONObject> result=new ArrayList<>();if(data!=null)for(int i=0;i<data.length();i++)if(data.optJSONObject(i)!=null)result.add(data.optJSONObject(i));return result;
    }
    List<JSONObject> rows(String list){return rows(state.optJSONArray(list));}
    JSONObject find(String list,String id){for(JSONObject row:rows(list))if(row.optString("id").equals(id))return row;return null;}
    static boolean has(JSONArray arr,String s){if(arr!=null)for(int i=0;i<arr.length();i++)if(s.equals(arr.optString(i)))return true;return false;}
    boolean signedIn(){return review || (account!=null && account==NativeAccount.current);}
    boolean joined(JSONObject g){return signedIn()&&g!=null&&has(g.optJSONArray("memberIds"),uid)&&!g.optBoolean("archived")&&!has(g.optJSONArray("blockedMemberIds"),uid);}
    private static String clean(String text){return text.replace(" · 데모","").trim();}
    boolean showNav(){return tabs.contains(route);}
    String activeTab(){return route;}
    void go(String next){
        if(next.equals(route))return;
        if(!history.isEmpty()&&next.equals(history.get(history.size()-1))){back();return;}
        if(tabs.contains(next)){history.clear();}
        else{history.add(route);if(history.size()>32)history.remove(0);}
        route=next;refresh();
        refreshBookmarkRoute();
    }
    private String sharedTabScope(String target) {
        String[] parts = target.split(":", -1);
        if (parts.length < 2 || !Arrays.asList("shared-group","shared-schedule","shared-board",
                "shared-album","shared-chat","shared-activity","shared-itinerary").contains(parts[0])) return "";
        return parts[1] + ":" + (parts.length > 2 ? parts[2] : "");
    }
    void selectSharedTab(String next) {
        if (next.equals(route)) return;
        String scope = sharedTabScope(route);
        if (!scope.isEmpty() && scope.equals(sharedTabScope(next))) {
            route = next;
            refresh();
        } else go(next);
    }
    void finishForm(String next){
        if(history.size()>0&&history.get(history.size()-1).equals(next))history.remove(history.size()-1);
        route=next;refresh();
    }
    @Override public void onBackPressed(){back();}
    void back(){
        if(!history.isEmpty()){route=history.remove(history.size()-1);refresh();refreshBookmarkRoute();}
        else if(route.equals("home")||route.equals("login"))super.onBackPressed();
        else go("home");
    }
    void refresh(){
        String[] key=route.split(":",-1);
        String id=key.length>1?key[1]:"";
        if(!"support".equals(key[0]))supportScreen=null;
        if(shared!=null && shared.present(key)) return;
        switch(key[0]){
            case "login":login();break;
            case "home":home();break;
            case "find":browse(false);break;
            case "mine":myGroups();break;
            case "chats":if(signedIn())community.inbox();else guest("대화함","모임과 약속의 대화를 한곳에서");break;
            case "profile":profile();break;
            case "support":
                if(account!=null && account==NativeAccount.current){supportScreen=new NativeSupport(this,account,io);supportScreen.show(id);}
                else login();
                break;
            case "account":if(signedIn())accountSettings();else login();break;
            case "chat":community.chat(id,"");break;
            case "talk":{JSONObject a=find("activities",id);if(a!=null)community.chat(a.optString("groupId"),id);else back();break;}
            case "board":case "album":community.board(id,key[0].equals("album"));break;
            case "group":group(id);break;
            case "activity":activity(id);break;
            case "group-schedule":groupSchedule(id);break;
            case "settlement":showSettlement(id,key.length>2?key[2]:"");break;
            case "calendar":calendar();break;
            case "places":browse(true);break;
            case "businesses":businessSearch().show();break;
            case "place":place(id);break;
            case "saved":savedPlaces();break;
            case "newgroup":if(signedIn())planner.group();else login();break;
            case "editgroup":planner.group(id);break;
            case "new":if(signedIn())planner.appointment(id,"",key.length>2?key[2]:"");else login();break;
            case "edit":{JSONObject a=find("activities",id);if(a!=null&&editable(a))planner.appointment(a.optString("groupId"),id,key.length>2?key[2]:"");else back();break;}
            case "requests":if(shared==null)requests();else accountRequests();break;
            case "licenses":credits();break;
            default:back();
        }
    }
    void refreshSupport(){if(supportScreen!=null)supportScreen.refresh();}
    private void login(){
        LinearLayout page = scroll(screen("로그인", !accountOnly));
        gap(page, 14);
        page.addView(txt("스팟인모임", 22, INK, true));
        gap(page, 8);
        page.addView(txt("로그인하면 모임에 참여하고 약속과 대화를 이어갈 수 있어요.", 14, GRAY, false));
        gap(page, 20);
        if (!authOrigin.isEmpty()) {
            EditText email=input("이메일","",254);
            email.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
            email.setAutofillHints(View.AUTOFILL_HINT_EMAIL_ADDRESS);
            email.setContentDescription("이메일");
            EditText password=passwordInput();
            page.addView(email,MATCH,WRAP);gap(page,8);page.addView(password,MATCH,WRAP);gap(page,12);
            page.addView(btn("이메일로 로그인",true,()->{
                if (processingAccount) return;
                String address=email.getText().toString().trim();
                if (address.isEmpty()) { email.setError("이메일을 입력해 주세요."); return; }
                if (password.length()==0) { password.setError("비밀번호를 입력해 주세요."); return; }
                String pass=password.getText().toString();password.setText("");
                accountChange("로그인 중…",()->{
                    NativeAccount.Session session=NativeAccount.login(authOrigin,address,pass);
                    establishAccount(session);
                });
            }),MATCH,WRAP);
            page.addView(link("비밀번호 찾기", GRAY, () -> recoverPassword(email)), MATCH, WRAP);
            if (oauth != null) {
                oauth.render(page);
                gap(page,12);
                page.addView(btn("회원가입",false,oauth::signup),MATCH,WRAP);
            }
            gap(page,8);
            page.addView(txt("공개 모임, 약속 대화와 게시판을 함께 사용해요.",13,GRAY,false));
            gap(page,16);
        } else if (accountOnly) {
            page.addView(txt("계정 서버 설정을 읽지 못했어요. 관리자에게 앱 설치 파일을 확인해 달라고 요청해 주세요.", 14, GRAY, false));
        }
        if (accountOnly) return;
        page.addView(btn("검수 계정으로 체험하기", authOrigin.isEmpty(), () -> {
            getSharedPreferences("review",MODE_PRIVATE).edit().putBoolean("signed",true).apply();
            recreate();
        }), MATCH, WRAP);
        gap(page, 10);
        page.addView(txt("체험용 약속·대화·정산은 이 기기에만 저장돼요. 체험 중에는 카카오맵에서 길찾기를 이용해 주세요.", 13, GRAY, false));
    }

    private EditText passwordInput(){
        return passwordInput("비밀번호", 256, View.AUTOFILL_HINT_PASSWORD);
    }
    private EditText passwordInput(String label, int maxLength, String autofillHint) {
        EditText password = input(label, "", maxLength);
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setAutofillHints(autofillHint);
        password.setContentDescription(label);
        password.setSaveEnabled(false);
        return password;
    }
    private void recoverPassword(EditText loginEmail) {
        if (processingAccount) return;
        dismissKeys();
        LinearLayout form = col();
        pad(form, 20, 12);
        EditText email = input("가입한 이메일", loginEmail.getText().toString().trim(), 254);
        email.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        email.setAutofillHints(View.AUTOFILL_HINT_EMAIL_ADDRESS);
        email.setContentDescription("가입한 이메일");
        form.addView(email, MATCH, WRAP);
        gap(form, 10);
        TextView notice = txt("가입한 이메일로 인증번호를 받아요.", 14, GRAY, false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        form.addView(notice, MATCH, WRAP);
        View progress = hiddenRecoveryProgress(form);
        AlertDialog dialog = recoveryDialog("비밀번호 찾기", form, "인증번호 받기", null);
        dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(view -> {
            String address = email.getText().toString().trim();
            if (!android.util.Patterns.EMAIL_ADDRESS.matcher(address).matches()) { email.setError("이메일 주소를 다시 확인해 주세요."); return; }
            runRecovery(dialog, notice, progress, false, () -> NativeAccount.requestPasswordReset(authOrigin, address, ""), challenge -> {
                dialog.dismiss();
                confirmRecovery(loginEmail, address, challenge);
            });
        });
    }
    private void confirmRecovery(EditText loginEmail, String email, String initialChallenge) {
        LinearLayout form = col();
        pad(form, 20, 12);
        TextView notice = txt("가입한 이메일이면 인증번호를 보내요. 받은편지함과 스팸함을 확인해 주세요.", 14, GRAY, false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        form.addView(notice, MATCH, WRAP);
        View progress = hiddenRecoveryProgress(form);
        gap(form, 12);
        EditText code = input("이메일 인증번호 6자리", "", 6);
        code.setContentDescription("이메일 인증번호 6자리");
        code.setInputType(InputType.TYPE_CLASS_NUMBER);
        code.setSaveEnabled(false);
        EditText password = passwordInput("새 비밀번호", 128, "newPassword");
        EditText confirmation = passwordInput("새 비밀번호 확인", 128, "newPassword");
        form.addView(code, MATCH, WRAP);
        gap(form, 8);
        form.addView(password, MATCH, WRAP);
        gap(form, 8);
        form.addView(confirmation, MATCH, WRAP);
        String[] challenge = { initialChallenge };
        AlertDialog dialog = recoveryDialog("새 비밀번호", form, "비밀번호 변경", "인증번호 다시 받기");
        dialog.getButton(DialogInterface.BUTTON_NEUTRAL).setOnClickListener(view ->
            runRecovery(dialog, notice, progress, false, () -> NativeAccount.requestPasswordReset(authOrigin, email, challenge[0]), result -> {
                challenge[0] = result;
                code.setText("");
                notice.setText("가입한 이메일이면 새 인증번호를 보내요. 최신 번호를 입력해 주세요.");
            }));
        dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(view -> {
            String suppliedCode = code.getText().toString();
            String pass = password.getText().toString();
            if (!suppliedCode.matches("[0-9]{6}")) { code.setError("6자리 인증번호를 입력해 주세요."); return; }
            if (pass.length() < 10) { password.setError("비밀번호는 10자 이상 입력해 주세요."); return; }
            if (!pass.contentEquals(confirmation.getText())) { confirmation.setError("비밀번호가 서로 달라요."); return; }
            String requestChallenge = challenge[0];
            runRecovery(dialog, notice, progress, true, () -> {
                NativeAccount.resetPassword(authOrigin, email, requestChallenge, suppliedCode, pass);
                return null;
            }, result -> {
                password.setText(""); confirmation.setText(""); code.setText(""); challenge[0] = "";
                dialog.dismiss();
                loginEmail.setText(email);
                toast("비밀번호를 변경했어요. 새 비밀번호로 로그인해 주세요.");
            });
        });
    }
    private AlertDialog recoveryDialog(String title, LinearLayout form, String submit, String resend) {
        ScrollView contents = new ScrollView(this);
        contents.addView(form, MATCH, WRAP);
        AlertDialog.Builder builder = NativeDialogs.builder(this).setTitle(title).setView(contents)
                .setPositiveButton(submit, null).setNegativeButton("취소", null);
        if (resend != null) builder.setNeutralButton(resend, null);
        return builder.show();
    }
    private View hiddenRecoveryProgress(LinearLayout form) {
        View progress = loadingRow(this, "인증 요청 중…");
        progress.setVisibility(View.GONE);
        form.addView(progress, MATCH, WRAP);
        return progress;
    }
    private <T> void runRecovery(AlertDialog dialog, TextView notice, View progress, boolean confirm, Callable<T> request, Consumer<T> completed) {
        Button next = dialog.getButton(DialogInterface.BUTTON_POSITIVE);
        Button resend = dialog.getButton(DialogInterface.BUTTON_NEUTRAL);
        next.setEnabled(false);
        if (resend != null) resend.setEnabled(false);
        View focus = dialog.getCurrentFocus();
        if (focus != null) {
            ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(focus.getWindowToken(), 0);
            focus.clearFocus();
        }
        notice.setVisibility(View.GONE);
        progress.setVisibility(View.VISIBLE);
        io.execute(() -> {
            try {
                T result = request.call();
                runOnUiThread(() -> {
                    if (!dialog.isShowing() || isDestroyed() || isFinishing()) return;
                    next.setEnabled(true);
                    if (resend != null) resend.setEnabled(true);
                    progress.setVisibility(View.GONE);
                    notice.setVisibility(View.VISIBLE);
                    completed.accept(result);
                });
            } catch (Exception error) {
                int status = error instanceof NativeAccount.Failure ? ((NativeAccount.Failure) error).status : 0;
                String copy = confirm && status == 400 ? "인증번호가 맞지 않거나 만료됐어요. 다시 확인해 주세요."
                        : status == 429 ? "요청이 많아요. 잠시 후 다시 시도해 주세요."
                        : status == 503 ? "인증 메일 연결이 준비되면 비밀번호를 재설정할 수 있어요."
                        : "서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.";
                runOnUiThread(() -> {
                    if (!dialog.isShowing() || isDestroyed() || isFinishing()) return;
                    next.setEnabled(true);
                    if (resend != null) resend.setEnabled(true);
                    progress.setVisibility(View.GONE);
                    notice.setVisibility(View.VISIBLE);
                    notice.setText(copy);
                });
            }
        });
    }
    AlertDialog progressDialog(String label, boolean cancelable) {
        return NativeDialogs.builder(this).setView(loadingRow(this, label)).setCancelable(cancelable).show();
    }
    private void dismissAccountProgress() {
        if (accountPending != null) {
            accountPending.dismiss();
            accountPending = null;
        }
    }
    private interface AccountAction { void run() throws Exception; }
    private void accountChange(String title,AccountAction action){
        if(processingAccount)return;
        processingAccount=true;
        if(shared!=null) shared.stop();
        dismissKeys();
        accountPending=progressDialog(title,false);
        io.execute(()->{
            try{
                action.run();
                runOnUiThread(()->{if(!isFinishing()&&!isDestroyed()){dismissAccountProgress();recreate();}});
            }catch(Exception err){
                int status=err instanceof NativeAccount.Failure?((NativeAccount.Failure)err).status:0;
                boolean expired=status==401 && account!=null;
                if (expired) NativeAccount.invalidate(getApplicationContext(), account);
                String message=expired?"로그인이 만료됐어요. 다시 로그인해 주세요."
                        :status==401?"이메일과 비밀번호를 확인해 주세요."
                        :status==403 && account!=null && !"EMAIL".equals(account.provider)?"같은 소셜 계정으로 다시 로그인한 뒤 탈퇴해 주세요."
                        :status==403?"현재 비밀번호를 확인해 주세요. 탈퇴하지 않았어요."
                        :status==409?"운영 중인 모임의 모임장을 먼저 넘기거나 모임을 종료해 주세요."
                        :status==429?"요청이 많아요. 잠시 후 다시 시도해 주세요."
                        :"서버 응답을 확인하지 못했어요. 계정 상태를 확인한 뒤 다시 시도해 주세요.";
                runOnUiThread(()->{
                    if (isDestroyed()||isFinishing()) return;
                    dismissAccountProgress();processingAccount=false;
                    if(expired){toast(message);recreate();}
                    else { if(shared!=null)shared.start();info("계정 확인",message); }
                });
            }
        });
    }
    private void accountSettings(){
        LinearLayout page=scroll(screen("계정 관리",true));gap(page,18);
        page.addView(txt(state.optString("viewerName"),20,INK,true));gap(page,6);
        if(account!=null){
            page.addView(txt(account.email,14,GRAY,false));gap(page,20);
            if (oauth != null) {
                page.addView(txt("소셜 로그인 연결", 17, INK, true));gap(page,9);
                oauth.renderLinkedMethods(page, account);
                gap(page,20);
            }
            page.addView(txt("계정 삭제 안내",17,INK,true));gap(page,9);
            page.addView(txt("탈퇴하면 서버 계정과 이 계정으로 기기에 저장한 활동이 삭제돼요. 운영 중인 모임이 있다면 모임장을 먼저 넘겨주세요. 삭제한 계정은 복구할 수 없어요.",14,GRAY,false));gap(page,14);
            EditText password = "EMAIL".equals(account.provider) ? passwordInput() : null;
            if (password != null) page.addView(password, MATCH, WRAP);
            else page.addView(txt("소셜 계정은 로그인한 뒤 5분 안에 탈퇴를 확인할 수 있어요.", 14, GRAY, false), MATCH, WRAP);
            gap(page,10);
            TextView delete=btn("회원 탈퇴",false,()->{
                if(password!=null && password.length()==0){password.setError("현재 비밀번호를 입력해 주세요.");return;}
                NativeDialogs.builder(this).setTitle("정말 탈퇴할까요?").setMessage("현재 로그인한 계정을 삭제해요.")
                    .setNegativeButton("취소",null).setPositiveButton("탈퇴하기",(d,w)->{
                        String pass=password==null?"":password.getText().toString();
                        if(password!=null)password.setText("");
                        accountChange("탈퇴 처리 중…",()->{
                            account.close(true,pass);
                            NativeAccount.invalidate(getApplicationContext(), account);
                            clearLocalAccount();
                        });
                    }).show();
            });delete.setTextColor(RED);page.addView(delete,MATCH,WRAP);
        }else {
            page.addView(txt("기기에 저장된 체험 기록과 사진 접근 권한을 지워요. 원본 사진과 서버 계정에는 영향이 없어요.",14,GRAY,false));gap(page,16);
            page.addView(btn("체험 기록 삭제",false,()->NativeDialogs.builder(this).setTitle("체험 기록을 삭제할까요?")
                .setMessage("직접 만든 모임, 대화, 사진 연결, 약속과 정산은 복구할 수 없어요.")
                .setNegativeButton("취소",null).setPositiveButton("삭제",(d,w)->accountChange("기록 삭제 중…",this::clearLocalAccount)).show()),MATCH,WRAP);
        }
    }
    private void clearLocalAccount(){
        // Called on the same serial executor as save(), after pending writes and server confirmation.
        prefs.edit().clear().commit();
        if(account!=null)getSharedPreferences("discovery-"+account.id,MODE_PRIVATE).edit().clear().commit();
        store.delete();
        // Android grants may be shared when the same image was attached in two local accounts.
        try {
            Set<String> candidates=new HashSet<>();
            for (android.content.UriPermission grant:getContentResolver().getPersistedUriPermissions()) candidates.add(grant.getUri().toString());
            if(candidates.isEmpty())return;
            File[] files=getFilesDir().listFiles((dir,name)->name.endsWith("-data.json"));
            if(files==null)return;
            for(File file:files){
                String data=new String(new AtomicFile(file).readFully(), StandardCharsets.UTF_8);
                candidates.removeIf(uri->data.contains(JSONObject.quote(uri)));
            }
            for(String uri:candidates)try{
                getContentResolver().releasePersistableUriPermission(Uri.parse(uri),Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }catch(SecurityException ignored){}
        } catch(Exception ignored){ /* A grant in use by another workspace must survive an unreadable file. */ }
    }
    private void signOut(){
        if(account==null){ prefs.edit().putBoolean("signed",false).apply();recreate();return; }
        accountChange("로그아웃 중…",()->{
            NativeAccount.forgetOnDevice(getApplicationContext(), account);
            try { NativePush.signOut(this, account); account.close(false,""); }
            catch(Exception unavailable){ runOnUiThread(()->toast("기기에서 로그아웃했어요. 서버 세션 종료는 확인하지 못했어요.")); }
            finally { NativeAccount.invalidate(getApplicationContext(), account); }
        });
    }

    private void guest(String title, String heading){
        LinearLayout page = scroll(screen(title, false));
        header.addView(action("menu", "메뉴", this::openMenu));
        gap(page, 25);
        page.addView(txt(heading, 20, INK, true));
        gap(page, 8);
        page.addView(txt("로그인하면 내 모임의 약속과 대화를 볼 수 있어요.", 14, GRAY, false));
        gap(page, 14);
        page.addView(btn("로그인", true, () -> go("login")), MATCH, WRAP);
        gap(page, 10);
        page.addView(btn("모임 찾기", false, () -> go("find")), MATCH, WRAP);
    }

    void openMenu(){
        if(shared!=null){
            String[] choices={"내 동네 설정","내 약속","가입 신청 관리","장소 추천","카카오 업체 검색","저장한 장소","계정 관리"};
            String[] destinations={"","shared-calendar","requests","places","businesses","saved","account"};
            NativeDialogs.builder(this).setTitle("전체 메뉴").setItems(choices,(d,i)->{if(i==0)openRegionSettings();else go(destinations[i]);}).show();
            return;
        }
        String[] labels = {"내 동네 설정", "내 약속", "AI 장소 추천", "저장한 장소", "가입 신청 관리", "앱 정보 및 출처"};
        String[] routes = {"", "calendar", "places", "saved", "requests", "licenses"};
        NativeDialogs.builder(this).setTitle("모임 메뉴").setItems(labels, (dialog, index) -> {
            if (index == 0) pickRegion(true);
            else if (index == 2 || index == 5 || signedIn()) go(routes[index]);
            else go("login");
        }).show();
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

    private String appointmentKind(JSONObject item){
        JSONObject group = find("groups", item.optString("groupId"));
        String label = family(group);
        return "취미".equals(label) || "가이드".equals(label) ? "모임" : label;
    }

    private void homeAppointmentRow(LinearLayout page, JSONObject item){
        LinearLayout itemRow = row();
        itemRow.setMinimumHeight(dp(64)); pad(itemRow, 0, 8);
        LinearLayout date = col(); date.setGravity(Gravity.CENTER); date.setBackground(bg(PAPER, 9));
        String raw = item.optString("date");
        if (raw.isEmpty()) date.addView(icon("calendardays", 20, GRAY));
        else if (raw.equals(today().toString())) date.addView(txt("오늘", 14, INK, true));
        else {
            LocalDate localDate = LocalDate.parse(raw);
            date.addView(txt(localDate.getMonthValue() + "월", 11, GRAY, false));
            date.addView(txt(String.valueOf(localDate.getDayOfMonth()), 15, INK, true));
        }
        itemRow.addView(date, lp(dp(42), dp(44))); gap(itemRow, 9);
        LinearLayout copy = col();
        LinearLayout tags = row();
        String kind = appointmentKind(item);
        int color = "가족".equals(kind) ? 0xfff2e8e3 : "친구".equals(kind) ? 0xffe9edf5 : 0xffe9eee9;
        TextView kindView = badge(kind, 0xff36584c, color); pad(kindView, 5, 2);
        tags.addView(kindView); gap(tags, 5);
        String status = obj(item, "participants").optString(uid);
        tags.addView(txt("JOINED".equals(status) ? "참석" : "MAYBE".equals(status) ? "참석 미정" : uid.equals(item.optString("leadId")) ? "내가 잡은 약속" : "응답 전", 12, GRAY, false));
        copy.addView(tags); gap(copy, 2); copy.addView(limit(txt(clean(item.optString("title")), 15, INK, true), 2));
        JSONObject group = find("groups", item.optString("groupId"));
        if (group != null) copy.addView(limit(txt(clean(group.optString("name")) + " · " + when(item), 12, GRAY, false), 2));
        itemRow.addView(copy, fill()); gap(itemRow, 7); itemRow.addView(icon("chevronright", 17, GRAY));
        tappable(itemRow, () -> go("activity:" + item.optString("id"))); page.addView(itemRow, MATCH, WRAP);
    }

    private void home(){
        LinearLayout page = scroll(screen("스팟인모임", false));
        TextView pin = link(!district.isEmpty() ? district : region.isEmpty() ? "내 동네" : region, INK, () -> pickRegion(true));
        withIcon(pin, "mappin", INK, 17); header.addView(pin);
        header.addView(action("menu", "메뉴", this::openMenu));
        gap(page, 12);
        LinearLayout appointments = col(); appointments.setBackground(border(WHITE, 14)); pad(appointments, 12, 7);
        LinearLayout appointmentTitle = row(); appointmentTitle.setMinimumHeight(dp(44));
        appointmentTitle.addView(txt("내 약속", 18, INK, true), fill());
        if (signedIn()) {
            TextView calendar = link("캘린더", INK, () -> go("calendar")); withIcon(calendar, "calendardays", INK, 16);
            appointmentTitle.addView(calendar);
        }
        appointments.addView(appointmentTitle, MATCH, WRAP);
        if (!signedIn()) {
            LinearLayout signIn = row();
            signIn.addView(txt(authOrigin.isEmpty()?"검수 계정으로 모임과 약속을 체험해 보세요.":"로그인 전에는 예시 모임을 표시해요. 로그인하면 내 모임과 약속이 열려요.", 14, GRAY, false), fill());
            gap(signIn, 6); signIn.addView(link("로그인", INK, () -> go("login")));
            appointments.addView(signIn, MATCH, WRAP);
        } else {
            LinearLayout filters = row();
            String[] types = {"전체", "가족", "친구", "모임", "개인", "일회성"};
            for (String type : types) {
                if (filters.getChildCount() > 0) gap(filters, 4);
                boolean selected = type.equals(homeKind);
                TextView item = limit(txt(type, 12, selected ? WHITE : INK, true), 1);
                item.setGravity(Gravity.CENTER); item.setBackground(bg(selected ? INK : LIGHT, 9)); item.setMinHeight(dp(44)); item.setSelected(selected);
                tappable(item, () -> { homeKind = type; homeExpanded = false; refresh(); }); filters.addView(item, fill());
            }
            appointments.addView(filters, MATCH, WRAP); gap(appointments, 4);
            List<JSONObject> planned = events("", true);
            if (!"전체".equals(homeKind)) planned.removeIf(item -> !homeKind.equals(appointmentKind(item)));
            int count = planned.size();
            for (int i = 0; i < Math.min(count, homeExpanded ? count : 3); i++) {
                if (i > 0) line(appointments);
                homeAppointmentRow(appointments, planned.get(i));
            }
            if (count == 0) {
                TextView empty = txt("전체".equals(homeKind) ? "다가오는 약속이나 날짜 미정인 약속이 없어요." : "표시할 " + homeKind + " 약속이 없어요.", 14, GRAY, false);
                pad(empty, 0, 12); appointments.addView(empty, MATCH, WRAP);
            }
            if (count > 3) { line(appointments); appointments.addView(link(homeExpanded ? "약속 목록 접기" : "약속 " + count + "개 모두 보기", INK, () -> { homeExpanded = !homeExpanded; refresh(); }), MATCH, WRAP); }
            line(appointments);
            TextView create = link("일회성 약속 만들기", INK, () -> go("new:")); withIcon(create, "plus", INK, 16); create.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
            appointments.addView(create, MATCH, WRAP);
        }
        page.addView(appointments, MATCH, WRAP); gap(page, 20);
        LinearLayout feature = col(); feature.setBackground(border(WHITE, 14)); pad(feature, 16, 13);
        LinearLayout featureHeading = row();
        ImageView people = icon("users", 40, 0xff3e5d51); pad(people, 9, 9); people.setBackground(bg(0xffedf2ee, 12)); featureHeading.addView(people);
        gap(featureHeading, 12);
        LinearLayout copy = col(); copy.addView(txt("함께할 사람을 찾아요", 20, INK, true)); gap(copy, 6);
        copy.addView(txt("동네 모임을 찾고, 새 모임을 만들어요.", 14, GRAY, false)); featureHeading.addView(copy, fill());
        feature.addView(featureHeading, MATCH, WRAP); gap(feature, 12);
        LinearLayout actions = row();
        TextView make = btn("＋ 모임 만들기", true, () -> go("newgroup"));
        actions.addView(make, new LinearLayout.LayoutParams(0, WRAP, 1.5f)); gap(actions, 8);
        TextView find = btn("모임 찾기  →", false, () -> go("find")); actions.addView(find, fill());
        feature.addView(actions, MATCH, WRAP); page.addView(feature, MATCH, WRAP); gap(page, 12);
        line(page); gap(page, 8);
        LinearLayout discover = row(); discover.addView(txt("공개 모임 추천", 18, INK, true)); gap(discover, 7);
        discover.addView(action("arrowright", "공개 모임 전체 보기", () -> go("find")));
        page.addView(discover, MATCH, WRAP); gap(page, 8);
        String areaLabel = (region + " " + district).trim();
        TextView locality = btn((areaLabel.isEmpty() ? "전체 지역" : areaLabel) + "  ▾", false, () -> pickRegion(false));
        withIcon(locality, "mappin", INK, 17); page.addView(locality, WRAP, WRAP); gap(page, 12);
        topicGrid(page);
        List<JSONObject> recommended = new ArrayList<>();
        for (JSONObject group : ranked("", false)) {
            if (joined(group) || paused(group) || !matchesGroupFilter(group)) continue;
            recommended.add(group);
        }
        for (int i = 0; i < Math.min(3, recommended.size()); i++) { homeGroupRow(page, recommended.get(i)); line(page); }
        if (recommended.isEmpty()) page.addView(txt("이 지역·관심사에 맞는 모집 모임이 없어요.", 14, GRAY, false));
        if (!recommended.isEmpty()) {
            List<JSONObject> next = events(recommended.get(0).optString("id"), true);
            if (!next.isEmpty()) { section(page, "다가오는 번개·정모", null, null); activityRow(page, next.get(0)); }
        }
        page.addView(btn("현재 조건의 모임 더 보기  ›", false, () -> go("find")), MATCH, WRAP);
    }

    private boolean matchesGroupFilter(JSONObject group){
        JSONObject filters = obj(group, "discovery");
        return NativeAreas.matches(group,region+" "+district)
            && (topic.isEmpty() || has(filters.optJSONArray("topics"), topic))
            && (subtopic.isEmpty() || has(filters.optJSONArray("subtopics"), subtopic));
    }

    private void topicGrid(LinearLayout parent){
        String[] ordered = {"OUTDOOR", "SOCIAL", "FOOD", "CAFE", "SPORTS", "BOOK", "CULTURE", "GAME", "TRAVEL", "PHOTO", "WALK", "MUSIC", "LANGUAGE", "CRAFT", "PETS", "FAMILY"};
        List<JSONObject> topics = new ArrayList<>();
        for (String id : ordered) { JSONObject item = find("topics", id); if (item != null) topics.add(item); }
        int count = Math.min(topics.size(), expandedTopics ? topics.size() : 9);
        for (int start = 0; start <= count; start += 5) {
            LinearLayout row = row();
            for (int i = start; i < start + 5; i++) {
                if (i > count) { row.addView(new Space(this), fill()); continue; }
                boolean toggle = i == count;
                JSONObject category = toggle ? null : topics.get(i);
                String id = toggle ? "" : category.optString("id");
                String label = toggle ? expandedTopics ? "접기" : "전체 " + topics.size() : category.optString("label");
                String emoji = toggle ? expandedTopics ? "⌃" : "⋯" : category.optString("emoji", "👥");
                LinearLayout cell = col(); cell.setGravity(Gravity.CENTER); cell.setMinimumHeight(dp(60));
                TextView picture = txt(emoji, 21, GRAY, false); picture.setGravity(Gravity.CENTER); cell.addView(picture);
                gap(cell, 3); TextView text = limit(txt(label, 11, INK, false), 1); text.setGravity(Gravity.CENTER);
                cell.addView(text, MATCH, WRAP);
                if (!toggle && topic.equals(id)) { cell.setSelected(true); cell.setBackground(bg(LIGHT, 9)); }
                tappable(cell, () -> {
                    if (toggle) expandedTopics = !expandedTopics;
                    else { topic = topic.equals(id) ? "" : id; subtopic = ""; }
                    refresh();
                });
                row.addView(cell, fill());
            }
            parent.addView(row, MATCH, WRAP);
        }
        if (!topic.isEmpty()) {
            LinearLayout children = strip(parent);
            children.addView(chip("전체", subtopic.isEmpty(), () -> { subtopic = ""; refresh(); }));
            for (JSONObject child : rows("subtopics")) if (topic.equals(child.optString("parent"))) {
                String id = child.optString("id"); gap(children, 6);
                children.addView(chip(child.optString("emoji") + " " + child.optString("label"), subtopic.equals(id), () -> { subtopic = subtopic.equals(id) ? "" : id; refresh(); }));
            }
        }
        gap(parent, 8);
    }

    private void homeGroupRow(LinearLayout parent, JSONObject group){
        String id = group.optString("id");
        LinearLayout result = row(); pad(result, 0, 8);
        FrameLayout thumbnail = new FrameLayout(this);
        thumbnail.addView(photo(group.optString("cover"), 56, 10), MATCH, MATCH);
        if ("EXAMPLE".equals(group.optString("sourceKind"))) {
            TextView tag = badge("예시", GRAY, PAPER); pad(tag, 3, 1);
            FrameLayout.LayoutParams bottom = new FrameLayout.LayoutParams(WRAP, WRAP, Gravity.BOTTOM | Gravity.START);
            bottom.setMargins(dp(3), 0, 0, dp(3)); thumbnail.addView(tag, bottom);
        }
        result.addView(thumbnail, lp(dp(56), dp(56))); gap(result, 10);
        LinearLayout title = col();
        title.addView(limit(txt(clean(group.optString("name")), 15, INK, true), 1)); gap(title, 3);
        title.addView(limit(txt(location(group) + " · " + topicLabel(group) + " · " + group.optJSONArray("memberIds").length() + "명", 12, GRAY, false), 1));
        List<JSONObject> planned = events(id, true);
        if (!planned.isEmpty()) {
            TextView next = limit(txt(when(planned.get(0)) + " · " + clean(planned.get(0).optString("title")), 11, GRAY, false), 1);
            withIcon(next, "calendardays", GRAY, 12); title.addView(next);
        }
        result.addView(title, fill()); gap(result, 5);
        TextView join = link(membershipLabel(group), GRAY, () -> join(group)); join.setTextSize(12);
        result.addView(join, WRAP, WRAP);
        tappable(result, () -> go("group:" + id)); parent.addView(result, MATCH, WRAP);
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
    String currentRegionLabel() {
        return !district.isEmpty() ? district.substring(district.lastIndexOf(' ')+1) : !region.isEmpty() ? region : "내 동네";
    }
    void openRegionSettings() { pickRegion(true); }
    private void pickRegion(boolean home){
        NativeAccount.Session session = account;
        if (!home || shared == null || session == null) {
            showRegionPicker(home, ranked("", false));
            return;
        }
        if (regionPending != null) return;
        String source = route;
        AlertDialog pending = progressDialog("지역 정보를 불러오는 중…", true);
        regionPending = pending;
        pending.setOnCancelListener(dialog -> {
            if (regionPending == pending) regionPending = null;
        });
        io.execute(() -> {
            try {
                JSONArray groups = (JSONArray) session.request("/api/rpc/moimin_group_feed", new JSONObject());
                runOnUiThread(() -> {
                    if (!finishRegionProgress(pending)) return;
                    if (!isDestroyed() && source.equals(route) && NativeAccount.current == session) {
                        showRegionPicker(true, rows(groups));
                    }
                });
            } catch (Exception unavailable) {
                runOnUiThread(() -> {
                    if (!finishRegionProgress(pending)) return;
                    if (!isDestroyed() && source.equals(route) && NativeAccount.current == session) {
                        toast("모임 지역을 불러오지 못해 기본 지역을 표시해요.");
                        showRegionPicker(true,Collections.emptyList());
                    }
                });
            }
        });
    }
    private boolean finishRegionProgress(AlertDialog pending) {
        if (regionPending != pending || isDestroyed() || isFinishing()) return false;
        regionPending = null;
        pending.dismiss();
        return true;
    }
    private void showRegionPicker(boolean home, List<JSONObject> groups){
        if(home){manageSavedRegions(groups);return;}
        showRegionChoices(groups,"지역 선택",area->{
            String[] parts=area.split(" ",2);
            chooseRegion(parts[0],parts.length>1?parts[1]:"",home);
        });
    }
    private List<String> savedRegions(){
        LinkedHashSet<String> values=new LinkedHashSet<>();
        try{JSONArray rows=new JSONArray(prefs.getString("savedRegions","[]"));for(int i=0;i<rows.length();i++){String value=NativeAreas.format(rows.optString(i));if(!value.isEmpty())values.add(value);}}catch(JSONException ignored){}
        String active=NativeAreas.format(prefs.getString("region",""),prefs.getString("district",""));if(!active.isEmpty()&&!values.contains(active))values.add(active);
        List<String> result=new ArrayList<>(values);return result.subList(0,Math.min(3,result.size()));
    }
    private void activateSavedRegion(String value){
        String[] parts=value.split(" ",2);chooseRegion(parts[0],parts.length>1?parts[1]:"",true);
    }
    private void manageSavedRegions(List<JSONObject> groups){
        List<String> regions=new ArrayList<>(savedRegions());String active=NativeAreas.format(prefs.getString("region",""),prefs.getString("district",""));
        ArrayList<String> labels=new ArrayList<>();for(String item:regions)labels.add(item+(item.equals(active)?" · 현재 사용 중":""));
        labels.add(regions.size()<3?"+ 관심 지역 추가":"관심 지역 관리 (최대 3곳)");labels.add("전체 지역 사용");
        NativeDialogs.builder(this).setTitle("내 동네 · 관심 지역").setItems(labels.toArray(new String[0]),(dialog,index)->{
            if(index<regions.size()){
                String area=regions.get(index);
                NativeDialogs.builder(this).setTitle(area).setItems(new String[]{"이 지역 사용","관심 지역에서 삭제"},(action,choice)->{
                    if(choice==0){activateSavedRegion(area);return;}
                    regions.remove(area);prefs.edit().putString("savedRegions",new JSONArray(regions).toString()).apply();
                    if(area.equals(active))activateSavedRegion(regions.isEmpty()?"":regions.get(0));
                    else manageSavedRegions(groups);
                }).setNegativeButton("닫기",null).show();
            }else if(index==regions.size()+1)activateSavedRegion("");
            else if(regions.size()>=3)toast("관심 지역은 3곳까지 저장할 수 있어요. 사용하지 않는 지역을 삭제해 주세요.");
            else showRegionChoices(groups,"관심 지역 추가",area->{if(area.isEmpty()){manageSavedRegions(groups);return;}if(!regions.contains(area))regions.add(area);prefs.edit().putString("savedRegions",new JSONArray(regions).toString()).apply();activateSavedRegion(area);});
        }).setNegativeButton("닫기",null).show();
    }
    void showRegionChoices(List<JSONObject> groups,String title,Consumer<String> selected){
        Set<String> areas=new TreeSet<>();
        for(JSONObject group:groups)areas.add(NativeAreas.group(group));
        areas.add(NativeAreas.format(region,district));
        regionLevel(areas,title,"",selected);
    }
    private void regionLevel(Set<String> areas,String title,String parent,Consumer<String> selected){
        List<String> labels=NativeAreas.children(areas,parent);
        if(labels.isEmpty()&&!parent.isEmpty()){selected.accept(parent);return;}
        if(parent.isEmpty())labels.add(0,"현재 위치로 찾기");
        labels.add(0,parent.isEmpty()?"전체 지역":parent+" 전체");
        NativeDialogs.builder(this).setTitle(parent.isEmpty()?title:parent).setItems(labels.toArray(new String[0]),(d,i)->{
            if(i==0){selected.accept(parent);return;}
            if(parent.isEmpty()&&i==1){
                NativeDialogs.builder(this).setTitle("현재 위치로 동네 찾기")
                    .setMessage("동네 이름을 확인하려고 위도·경도를 BigDataCloud에 한 번 전송해요. 제공업체는 위치와 IP를 익명화해 위치 데이터 품질 개선에 사용해요. 앱에는 정밀 좌표를 저장하지 않아요.")
                    .setPositiveButton("동의하고 찾기",(dialog,which)->locateRegion(selected)).setNegativeButton("취소",null).show();
                return;
            }
            regionLevel(areas,title,(parent+" "+labels.get(i)).trim(),selected);
        }).setNegativeButton("취소",null).show();
    }
    private NativePlaceDistance regionLookup;
    private void locateRegion(Consumer<String> selected){
        if(regionPending!=null)return;
        NativeAccount.Session session=account;
        String source=route;
        AlertDialog pending=progressDialog("현재 위치에서 동네를 찾고 있어요…",true);
        regionPending=pending;
        NativePlaceDistance lookup=new NativePlaceDistance(this);regionLookup=lookup;
        pending.setOnDismissListener(d->{
            lookup.cancelLookup();
            if(regionPending==pending)regionPending=null;
            if(regionLookup==lookup)regionLookup=null;
            if(recommendationLocation==lookup)recommendationLocation=null;
        });
        Runnable failed=()->{if(finishRegionProgress(pending))toast("현재 동네를 확인하지 못했어요. 위치 권한을 확인하거나 직접 선택해 주세요.");};
        lookup.requestRegion(pending.getWindow().getDecorView(),location->{
            if(regionPending!=pending||!pending.isShowing())return;
            io.execute(()->{
                try{
                    String area=NativeAreas.lookup(location.getLatitude(),location.getLongitude(),location.getAccuracy());
                    if(area.isEmpty()){runOnUiThread(failed);return;}
                    runOnUiThread(()->{
                        if(!finishRegionProgress(pending)||!source.equals(route)||session!=account)return;
                        NativeDialogs.builder(this).setTitle("이 지역이 맞나요?")
                            .setMessage(area+"\n\n위치 오차 약 "+Math.round(location.getAccuracy())+"m · BigDataCloud")
                            .setPositiveButton("이 지역 선택",(dialog,which)->{if(source.equals(route)&&session==account)selected.accept(area);})
                            .setNegativeButton("취소",null).show();
                    });
                }catch(Exception unavailable){runOnUiThread(failed);}
            });
        },failed);
    }
    private void chooseRegion(String reg,String dist,boolean home){
        region=reg;district=dist;
        if(home){
            prefs.edit().putString("region",reg).putString("district",dist).apply();
            List<String> regions=new ArrayList<>(savedRegions());String area=NativeAreas.format(reg,dist);if(!area.isEmpty()&&!regions.contains(area)&&regions.size()<3)regions.add(area);
            prefs.edit().putString("savedRegions",new JSONArray(regions).toString()).apply();
            if(shared!=null)shared.applyArea(NativeAreas.format(reg,dist));
        }
        if(!home)search="";refresh();
    }
    String placeLabel(JSONObject place){return PlaceRecommendation.displayLabel(place);}
    private String groupIndex(JSONObject g){
        JSONObject discovery=obj(g,"discovery");
        StringBuilder text=new StringBuilder(g.optString("name")+" "+location(g)+" "+discovery.optString("neighborhood")
                +" "+g.optString("introduction")+" "+discovery.optString("welcome"));
        for(String k:new String[]{"topics","subtopics"}){
            JSONArray codes=discovery.optJSONArray(k);
            if(codes!=null)for(int i=0;i<codes.length();i++){
                JSONObject label=find(k,codes.optString(i));if(label!=null)text.append(" ").append(label.optString("label")).append(" ").append(label.optString("keywords"));
            }
        }
        return text.toString();
    }
    String requestedKind(String query){return placeCriteria(query,"").singleKind();}
    int costSuggestion(String prompt, String[] labels){
        KoreanSearch semantic = model;
        if (semantic == null || prompt == null || prompt.trim().length() < 2) return -1;
        float[] query = semantic.encode(prompt);
        int index = -1;
        float highest = 0;
        float runnerUp = 0;
        for (int i = 0; i < labels.length; i++) {
            float score = KoreanSearch.dot(query, semantic.encode(labels[i]));
            if (score > highest) { runnerUp = highest; highest = score; index = i; }
            else if (score > runnerUp) runnerUp = score;
        }
        return highest >= .52f && highest - runnerUp >= .075f ? index : -1;
    }

    List<JSONObject> ranked(String query,boolean places){
        return ranked(query,places,places?requestedKind(query):"");
    }
    boolean placeSearchUsesAI(){return model!=null;}
    private List<JSONObject> ranked(String query,boolean places,String kind){
        if(places)return recommendedPlaces(placeCriteria(query,kind));
        List<JSONObject> candidates=rows("groups");
        candidates.removeIf(item->!"PUBLIC".equals(item.optString("visibility"))||!item.optBoolean("promotionPublished")
                ||item.optBoolean("archived")||has(item.optJSONArray("blockedMemberIds"),uid));
        return rankCandidates(query,false,"",candidates);
    }
    List<JSONObject> rankPublicGroups(String query,List<JSONObject> groups){
        if(model==null)throw new IllegalStateException("Local semantic search unavailable");
        List<JSONObject> candidates=new ArrayList<>(groups);
        candidates.removeIf(group->!group.optBoolean("published")||group.optBoolean("archived")
                ||!"OPEN".equals(obj(group,"discovery").optString("recruitment")));
        return rankCandidates(query,false,"",candidates);
    }
    private List<JSONObject> rankCandidates(String query,boolean places,String kind,List<JSONObject> candidates){
        String q=query.trim().toLowerCase(Locale.ROOT);
        List<JSONObject> out=new ArrayList<>();
        Map<JSONObject,Double> scores=new HashMap<>();
        KoreanSearch semantic=model;
        float[] request=semantic==null||q.isEmpty()?null:semantic.encode(q);
        String located="";
        for(String city:new String[]{"서울","부산","강원","인천","제주","경기","대구","대전","울산","광주","경남","전주","강릉","속초","여수"})if(q.contains(city)){located=city;break;}
        for(JSONObject item:candidates){
            if(places&&!kind.isEmpty()&&!kind.equals(PlaceRecommendation.recommendationKind(item)))continue;
            if(q.isEmpty()){out.add(item);continue;}
            String name=item.optString("name");
            String candidateText=places?name+" "+item.optString("area")+" "+item.optString("address")+" "+placeLabel(item)+" "+item.optString("description")+" "+item.optString("tags"):groupIndex(item);
            String sample=candidateText.toLowerCase(Locale.ROOT);
            if(!located.isEmpty()&&!sample.contains(located))continue;
            double score=request==null?0:KoreanSearch.dot(request,semantic.encode(candidateText));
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
        if(places)header.addView(action("bookmark","저장한 장소",()->go(signedIn()?"saved":"login")));
        else header.addView(action("plus","모임 만들기",()->go("newgroup")));
        gap(page,12);
        if(places){
            page.addView(btn("카카오 업체 검색", false, () -> go("businesses")), MATCH, WRAP);
            gap(page, 12);
        }
        LinearLayout bar=row();bar.setBackground(bg(LIGHT,14));bar.setPadding(dp(13),0,dp(3),0);bar.addView(icon("sparkles",19,RED));
        EditText field=input(places?"부산에서 바다 보이는 카페":"서울에서 퇴근 후 산책",places?placeSearch:search,120);
        field.setImeOptions(EditorInfo.IME_ACTION_SEARCH);field.setContentDescription(places?"장소 검색어":"모임 검색어");
        field.setSelection(field.length());bar.addView(field,fill());
        Runnable run=()->{dismissKeys();if(places){placeSearch=field.getText().toString().trim();placeKind=requestedKind(placeSearch);}else search=field.getText().toString().trim();refresh();};
        bar.addView(action("search","검색",run));page.addView(bar,MATCH,WRAP);
        field.setOnEditorActionListener((v,id,key)->{if(id==EditorInfo.IME_ACTION_SEARCH||key!=null&&key.getKeyCode()==KeyEvent.KEYCODE_ENTER&&key.getAction()==KeyEvent.ACTION_DOWN){run.run();return true;}return false;});
        gap(page,8);page.addView(txt(places?"지역·업종·업체명에 맞는 장소를 찾고, 거리 기준도 선택할 수 있어요.":model==null?"이름이나 지역을 입력해 보세요.":"기기 내 AI가 문장의 뜻을 비교해 가까운 결과부터 보여줘요.",12,GRAY,false));
        gap(page,12);
        if((places?placeSearch:search).isEmpty()){
            LinearLayout prompts=strip(page);
            for(String sample:(places?new String[]{"부산 바다 카페","서울숲 산책","해운대 맛집"}:new String[]{"서울 퇴근 후 산책","부산 보드게임","제주 여행"})){
                TextView prompt=link(sample,RED,()->{
                    if(places){placeSearch=sample;placeKind=requestedKind(sample);}else{search=sample;region="";district="";topic="";subtopic="";}
                    refresh();
                });
                prompt.setTextSize(13);prompt.setMinHeight(dp(35));prompt.setBackground(border(WHITE,11));pad(prompt,10,7);
                prompts.addView(prompt);gap(prompts,7);
            }
            gap(page,16);
        }
        LinearLayout chips=strip(page);
        if(!places){
            String label=region.isEmpty()?"전체 지역":region+(district.isEmpty()?"":" "+district);
            TextView area=chip(label+"  ▾",false,()->pickRegion(false));area.setTextColor(RED);area.setBackground(bg(BLUSH,20));chips.addView(area);gap(chips,8);
        }
        chips.addView(chip("전체",places?placeKind.isEmpty():topic.isEmpty(),()->{if(places)placeKind="";else {topic="";subtopic="";}refresh();}));
        if(places){
            for(int i=0;i<kinds.length;i++){
                String kind=kinds[i];gap(chips,7);chips.addView(chip(kindNames[i],kind.equals(placeKind),()->{placeKind=kind;placeSearch=field.getText().toString().trim();refresh();}));
            }
        }
        else for(JSONObject t:rows("topics")){
            String tid=t.optString("id");if(tid.equals("ALL"))continue;gap(chips,7);chips.addView(chip(t.optString("label"),tid.equals(topic),()->{topic=tid;subtopic="";search=field.getText().toString().trim();refresh();}));
        }
        gap(page,12);
        final PlaceRecommendation.Criteria criteria;
        final List<JSONObject> list;
        if(places){
            if(placeDistance==null)placeDistance=new NativePlaceDistance(this);
            placeDistance.addControls(page,()->{placeSearch=field.getText().toString().trim();refresh();});
            gap(page,12);criteria=placeDistance.apply(placeCriteria(placeSearch,placeKind));
            if(!placeSearch.isEmpty()||!placeKind.isEmpty()||criteria.hasOrigin()){page.addView(txt(criteria.summary(),13,INK,true));gap(page,8);}
            if(!criteria.issue.isEmpty() || criteria.needsOrigin()){
                page.addView(txt(!criteria.issue.isEmpty()?criteria.issue:(criteria.originHint.isEmpty()?"거리 조건에 사용할 현재 위치나 기준 장소를 선택해 주세요.":"거리 기준 장소를 골라 주세요. 요청한 위치: "+criteria.originHint),14,GRAY,false));return;
            }
            if(!criteria.unverifiedNote().isEmpty()){page.addView(txt(criteria.unverifiedNote(),12,GRAY,false));gap(page,8);}
            if(canSearchBusinesses()) {
                page.addView(btn("후기·예산 근거로 추천",true,()->venueKnowledge().show(field.getText().toString(),placeKind,"","",criteria,null)),MATCH,WRAP);
                gap(page,8);
            }
            list=recommendedPlaces(criteria);
        }else{criteria=null;list=ranked(search,false,"");list.removeIf(x->!matchesGroupFilter(x));}
        boolean liveBusinesses=places && canSearchBusinesses() && (!placeSearch.isEmpty()||!placeKind.isEmpty()) && !criteria.searchQuery().isEmpty();
        if(liveBusinesses) {
            LinearLayout live=col();page.addView(live,MATCH,WRAP);
            businessSearch().recommend(live,criteria,null,null);
            gap(page,14);line(page);gap(page,10);
        }
        LinearLayout resultHeader=section(page,(places?(liveBusinesses?"등록·저장 장소 ":"장소 "):"공개 모임 ")+list.size()+(places?"곳":"개"),"초기화",()->{
            if(places){placeSearch="";placeKind="";placeDistance=null;}else{topic="";subtopic="";region="";district="";search="";}refresh();
        });
        resultHeader.setMinimumHeight(dp(44));
        if(list.isEmpty()){gap(page,16);page.addView(txt(liveBusinesses?"조건에 맞는 등록·저장 장소가 없어요.":"조건에 맞는 결과가 없어요.\n지역이나 검색어를 바꿔보세요.",15,GRAY,false));return;}
        more(page,list,0,places,criteria);
    }
    private void more(LinearLayout page,List<JSONObject> list,int offset,boolean places,PlaceRecommendation.Criteria criteria){
        int end=Math.min(list.size(),offset+12);
        for(int i=offset;i<end;i++){if(places)placeRow(page,list.get(i),criteria);else groupRow(page,list.get(i),true);line(page);}
        if(end<list.size()){
            TextView next=btn("더 보기  ("+end+"/"+list.size()+")",false,()->{});
            next.setOnClickListener(v->{page.removeView(next);more(page,list,end,places,criteria);});gap(page,12);page.addView(next,MATCH,WRAP);
        }
    }
    private boolean paused(JSONObject g){return "PAUSED".equals(obj(g,"discovery").optString("recruitment"));}
    private JSONObject pending(JSONObject g){
        if (!signedIn()) return null;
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
        if (!signedIn()) { go("login"); return; }
        if(joined(g)||pending(g)!=null||paused(g)||!"PUBLIC".equals(g.optString("visibility")))return;
        boolean approval="APPROVAL".equals(obj(g,"discovery").optString("joinMode"));
        AlertDialog.Builder dialog=NativeDialogs.builder(this).setTitle(g.optString("name")).setMessage(approval?"모임장 승인 후 참여할 수 있어요. 신청은 이 기기에만 남아요.":"모임에 바로 가입할까요? 정모 참석 여부는 나중에 정할 수 있어요.");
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
        if (!signedIn()) { guest("내 모임", "가입한 모임을 한곳에서"); return; }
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

    void addGroupTabs(LinearLayout body, String id, String selected){
        String[] pages = {"group", "group-schedule", "board", "album", "chat"};
        String[] labels = {"홈", "약속", "게시판", "앨범", "대화"};
        LinearLayout tabs = row(); tabs.setPadding(dp(10), 0, dp(10), 0);
        for (int i = 0; i < pages.length; i++) {
            String page = pages[i]; boolean active = selected.equals(page);
            LinearLayout tab = col();
            TextView label = txt(labels[i], 14, active ? INK : GRAY, active);
            label.setGravity(Gravity.CENTER); label.setMinHeight(dp(43));
            tab.addView(label, MATCH, WRAP);
            View underline = new View(this); underline.setBackgroundColor(active ? INK : PAPER);
            LinearLayout.LayoutParams indicator = lp(MATCH, dp(2)); indicator.setMargins(dp(5), 0, dp(5), 0);
            tab.addView(underline, indicator); tab.setSelected(active);
            tab.setContentDescription(labels[i]); label.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            tappable(tab, () -> go(page + ":" + id)); tabs.addView(tab, fill());
        }
        body.addView(tabs, MATCH, WRAP); line(body);
    }

    private void groupSchedule(String id){
        JSONObject group = find("groups", id);
        if (!joined(group)) { back(); return; }
        LinearLayout body = screen(clean(group.optString("name")), true);
        addGroupTabs(body, id, "group-schedule");
        LinearLayout page = scroll(body);
        gap(page, 12);
        LinearLayout filters = row();
        filters.addView(chip("예정", !pastGroupSchedule, () -> { pastGroupSchedule = false; refresh(); })); gap(filters, 6);
        filters.addView(chip("지난 약속", pastGroupSchedule, () -> { pastGroupSchedule = true; refresh(); }));
        filters.addView(new Space(this), fill());
        if (!pastGroupSchedule) filters.addView(btn("약속 만들기", true, () -> go("new:" + id)));
        page.addView(filters, MATCH, WRAP); gap(page, 12);
        List<JSONObject> appointments = events(id, !pastGroupSchedule);
        if (appointments.isEmpty()) {
            gap(page, 12); page.addView(txt(pastGroupSchedule ? "지난 약속이 없어요." : "아직 정해진 약속이 없어요.", 14, GRAY, false));
        }
        for (JSONObject item : appointments) { activityRow(page, item); line(page); }
        gap(page, 10);
        option(page, "calendardays", "전체 캘린더에서 보기", null, () -> go("calendar"));
    }

    private void showSettlement(String scope, String id){
        if ("group".equals(scope)) {
            JSONObject group = find("groups", id);
            if (!joined(group)) { back(); return; }
            settlement.show("group:" + id, clean(group.optString("name")), group.optJSONArray("memberIds").length());
            return;
        }
        JSONObject item = find("activities", id);
        JSONObject group = item == null ? null : find("groups", item.optString("groupId"));
        if (!joined(group)) { back(); return; }
        JSONObject attendance = obj(item, "participants"); int people = 0;
        for (Iterator<String> ids = attendance.keys(); ids.hasNext(); ) {
            if ("JOINED".equals(attendance.optString(ids.next()))) people++;
        }
        if (people == 0) people = group.optJSONArray("memberIds").length();
        settlement.show("activity:" + id, clean(item.optString("title")), Math.max(1, people));
    }

    private void group(String id){
        JSONObject g=find("groups",id);
        if(g==null||(!joined(g)&&!"PUBLIC".equals(g.optString("visibility")))){back();return;}
        boolean member=joined(g);
        LinearLayout body=screen(clean(g.optString("name")),true);
        boolean regular = member && !"ACTIVITY".equals(g.optString("spaceType"));
        if (regular) addGroupTabs(body, id, "group");
        LinearLayout page=scroll(body);
        if("EXAMPLE".equals(g.optString("sourceKind"))&&"PUBLIC".equals(g.optString("visibility")))
            header.addView(action("share2","모임 링크 공유",()->share(g.optString("name"),"https://giry02.github.io/moimin/#group-"+id)));
        boolean canPlan=member&&!"ACTIVITY".equals(g.optString("spaceType"));
        if(canPlan&&uid.equals(g.optString("ownerId"))&&"PRIVATE".equals(g.optString("visibility")))header.addView(link("수정",RED,()->go("editgroup:"+id)));
        if(canPlan)header.addView(action("calendarplus","약속 만들기",()->go("new:"+id)));
        gap(page,5);
        if (!regular) {
            if (!g.optString("cover").isEmpty()) { page.addView(photo(g.optString("cover"),430,14),MATCH,dp(170)); gap(page,16); }
            page.addView(txt(location(g)+" · "+topicLabel(g)+" · 멤버 "+g.optJSONArray("memberIds").length()+"명",13,GRAY,false)); gap(page,6);
            page.addView(txt(clean(g.optString("name")),22,INK,true)); gap(page,10);
            page.addView(txt(g.optString("introduction"),15,INK,false)); gap(page,14);
        }
        if(member&&"ACTIVITY".equals(g.optString("spaceType"))){
            for(JSONObject x:rows("activities"))if(id.equals(x.optString("groupId"))){
                page.addView(btn("약속 대화방",true,()->go("talk:"+x.optString("id"))),MATCH,WRAP);
                break;
            }
        }else if(member){
            for(JSONObject notice:rows("notices"))if(id.equals(notice.optString("groupId"))&&notice.optString("activityId").isEmpty()){
                option(page,"bell",notice.optString("title"),null,()->info(notice.optString("title"),notice.optString("body")));break;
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
            section(page, regular ? "다음 약속" : "다가오는 약속", canPlan ? "약속 만들기" : null, () -> go("new:"+id));
            if (planned.isEmpty()) page.addView(txt("아직 정해진 약속이 없어요.",14,GRAY,false));
            for (int i = 0; i < Math.min(planned.size(), regular ? 2 : planned.size()); i++) { activityRow(page,planned.get(i)); line(page); }
            if (regular && planned.size() > 2) page.addView(link("약속 전체 보기", INK, () -> go("group-schedule:" + id)), MATCH, WRAP);
        }
        if(member){
            if (regular) {
                section(page, "최근 이야기", "게시판  ›", () -> go("board:" + id));
                for (JSONObject post : rows("posts")) if (id.equals(post.optString("groupId")) && !post.optBoolean("deleted")) {
                    option(page, "notebookpen", post.optString("title", "최근 글"), null, () -> go("board:" + id)); break;
                }
            }
            option(page, "wallet", "모임 정산", "지출·예치금과 예상 비용", () -> go("settlement:group:" + id));
            if (regular) option(page, "clipboardlist", "모임 소개", null, () -> info(clean(g.optString("name")), g.optString("introduction")));
            line(page);option(page,"users","멤버 "+g.optJSONArray("memberIds").length()+"명",null,()->{
                StringBuilder memberList=new StringBuilder();JSONArray ids=g.optJSONArray("memberIds");
                for(int i=0;i<ids.length();i++){JSONObject person=find("members",ids.optString(i));if(person!=null)memberList.append(person.optString("name")).append(g.optString("ownerId").equals(ids.optString(i))?"  ·  모임장":"").append("\n");}
                info("멤버",memberList.toString().trim());
            });
            if(uid.equals(g.optString("ownerId")))option(page,"userround","가입 신청 관리",null,()->go("requests"));
        }
    }
    private void withdraw(JSONObject g){
        NativeDialogs.builder(this).setTitle("가입 신청을 취소할까요?").setNegativeButton("닫기",null).setPositiveButton("신청 취소",(dialog,i)->{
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
        LinearLayout page=scroll(screen(clean(item.optString("title")),true));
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
        option(page, "wallet", "정산", "날짜별 내역과 예상 비용", () -> go("settlement:activity:" + id));
        for(JSONObject notice:rows("notices"))if(id.equals(notice.optString("activityId"))){
            gap(page,9);option(page,"bell",notice.optString("title"),notice.optString("body"),()->info(notice.optString("title"),notice.optString("body")));
        }
        JSONArray days=obj(item,"journey").optJSONArray("days");
        if(days!=null)for(JSONObject day:rows(days)){
            JSONArray stops=day.optJSONArray("places");if(stops==null||stops.length()==0)continue;
            line(page);section(page,"DAY "+day.optInt("day")+"  ·  "+day.optString("title"),null,null);
            JSONArray positions = new JSONArray();
            List<JSONObject> dayPlaces = new ArrayList<>();
            for (JSONObject p : rows(stops)) {
                JSONObject full = find("places",p.optString("id"));
                if (full == null) continue;
                dayPlaces.add(full);
                double lat = full.optDouble("lat"), lng = full.optDouble("lng");
                if (lat>=32 && lat<=40 && lng>=123 && lng<=133) positions.put(full);
            }
            String label="DAY "+day.optInt("day");
            if (positions.length()>0 && positions.length()<=32 && positions.length()==stops.length())
                page.addView(new NativeDayPreview(this,positions,label,()->MeetingMap.openDay(this,label+" 동선",positions)),MATCH,WRAP);
            for (JSONObject full : dayPlaces) placeRow(page,full);
            if (positions.length() > 0) option(page, "map", "DAY " + day.optInt("day") + " 동선 지도", null,
                () -> MeetingMap.openDay(this, "DAY " + day.optInt("day") + " 동선", positions));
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
    private boolean isBookmarkRoute(){return "saved".equals(route)||"places".equals(route)||route.startsWith("place:");}
    private boolean bookmarkSessionActive(NativeAccount.Session session){return !isDestroyed()&&!isFinishing()&&account==session&&NativeAccount.current==session;}
    private void refreshBookmarkRoute(){
        if(account!=null&&isBookmarkRoute()){
            if("places".equals(route)||"saved".equals(route))loadAccountPlaces(account);
            loadAccountBookmarks(account);
        }
    }
    private JSONObject legacyBookmarkMigration(){
        if(prefs.getBoolean("serverBookmarksInitialized",false)||bookmarks().length()==0)return null;
        JSONArray legacy=new JSONArray();Set<String> unique=new LinkedHashSet<>();
        for(int index=0;index<bookmarks().length()&&unique.size()<1000;index++){
            String id=bookmarks().optString(index);if(id.matches("[A-Za-z0-9_-]{1,180}"))unique.add(id);
        }
        for(String id:unique)legacy.put(id);
        if(legacy.length()==0)return null;
        JSONObject body=new JSONObject();put(body,"action","MIGRATE");put(body,"placeIds",legacy);return body;
    }
    private boolean acceptServerBookmarks(JSONArray ids){
        bookmarksLoaded=true;bookmarkSyncFailed=false;
        prefs.edit().putBoolean("serverBookmarksInitialized",true).apply();
        if(ids.toString().equals(bookmarks().toString()))return false;
        put(state,"savedPlaces",ids);save();return true;
    }
    private void loadAccountBookmarks(NativeAccount.Session session){
        if(!bookmarkSessionActive(session)||loadingBookmarks||savingBookmark)return;
        loadingBookmarks=true;JSONObject migration=legacyBookmarkMigration();
        bookmarkIo.execute(()->{
            try{
                JSONArray ids=session.bookmarks(migration);
                runOnUiThread(()->{if(!bookmarkSessionActive(session))return;loadingBookmarks=false;
                    boolean statusChanged=!bookmarksLoaded||bookmarkSyncFailed;boolean changed=acceptServerBookmarks(ids);
                    if(!savingBookmark&&((changed&&isBookmarkRoute())||(statusChanged&&"saved".equals(route)))&&!(getCurrentFocus() instanceof EditText))refresh();});
            }catch(Exception failure){runOnUiThread(()->{if(!bookmarkSessionActive(session))return;loadingBookmarks=false;bookmarkSyncFailed=true;
                if(!savingBookmark&&"saved".equals(route))refresh();});}
        });
    }
    void setPlaceBookmark(String id,boolean desired,Consumer<Boolean> complete){
        if(account==null){
            JSONArray ids=bookmarks();boolean exists=has(ids,id);
            if(desired&&!exists)ids.put(id);
            if(!desired&&exists)for(int i=0;i<ids.length();i++)if(id.equals(ids.optString(i))){ids.remove(i);break;}
            save();toast(desired?"마이의 저장한 장소에 담았어요.":"저장 목록에서 뺐어요.");complete.accept(true);return;
        }
        NativeAccount.Session session=account;
        if(!bookmarkSessionActive(session)||savingBookmark){toast("저장 상태를 확인 중이에요. 잠시 뒤 다시 시도해 주세요.");complete.accept(false);return;}
        savingBookmark=true;JSONObject migration=legacyBookmarkMigration();
        JSONObject body=new JSONObject();put(body,"action",desired?"SAVE":"UNSAVE");put(body,"placeId",id);
        bookmarkIo.execute(()->{
            try {
                if(migration!=null)session.bookmarks(migration);
                JSONArray ids=session.bookmarks(body);
                if(has(ids,id)!=desired)throw new IOException("Bookmark not acknowledged");
                runOnUiThread(()->{if(!bookmarkSessionActive(session))return;savingBookmark=false;acceptServerBookmarks(ids);
                    venueKnowledge().preference(desired?"SAVE":"UNSAVE",id);toast(desired?"마이의 저장한 장소에 담았어요.":"저장 목록에서 뺐어요.");complete.accept(true);});
            }catch(Exception failure){runOnUiThread(()->{if(!bookmarkSessionActive(session))return;savingBookmark=false;
                toast("저장 상태를 확인하지 못했어요. 연결을 확인해 주세요.");complete.accept(false);loadAccountBookmarks(session);});}
        });
    }
    private void placeRow(LinearLayout page,JSONObject p){placeRow(page,p,null);}
    private void placeRow(LinearLayout page,JSONObject p,PlaceRecommendation.Criteria criteria){
        String id=p.optString("id");LinearLayout r=row();pad(r,0,12);
        r.addView(photo(p.optString("image"),70,13));gap(r,12);
        LinearLayout text=col();text.addView(txt(placeLabel(p)+"  ·  "+p.optString("area"),12,GRAY,false));gap(text,4);
        text.addView(limit(txt(p.optString("name"),16,INK,true),2));gap(text,4);
        if(criteria!=null&&!criteria.distanceLabel(p).isEmpty())text.addView(txt(criteria.distanceLabel(p),12,RED,true));
        text.addView(limit(txt(p.optString("description"),13,GRAY,false),1));
        r.addView(text,fill());gap(r,4);
        ImageView b=action(has(bookmarks(),id)?"circlecheck":"bookmark",has(bookmarks(),id)?"저장 취소":"장소 저장",()->{});
        if(has(bookmarks(),id))b.setColorFilter(RED);b.setOnClickListener(v->{
            b.setEnabled(false);setPlaceBookmark(id,!has(bookmarks(),id),done->{
                if(done&&route.equals("saved")){refresh();return;}
                if(!b.isAttachedToWindow())return;b.setEnabled(true);boolean kept=has(bookmarks(),id);
                b.setImageDrawable(iconDraw(kept?"circlecheck":"bookmark",kept?RED:INK,22));b.setContentDescription(kept?"저장 취소":"장소 저장");
            });
        });r.addView(b);tappable(r,()->go("place:"+id));page.addView(r,MATCH,WRAP);
    }
    private void place(String id){
        JSONObject p=find("places",id);if(p==null){back();return;}
        LinearLayout page=scroll(screen("장소 상세",true));
        header.addView(action("share2","장소 공유",()->share(p.optString("name"),p.optString("address")+"\nhttps://map.kakao.com/link/map/"+Uri.encode(p.optString("name"))+","+p.optString("lat")+","+p.optString("lng"))));
        gap(page,12);
        if(!p.optString("image").isEmpty()){
            page.addView(photo(p.optString("image"),430,16),MATCH,dp(211));
            if(!p.optString("imageCredit").isEmpty()){gap(page,4);page.addView(txt(p.optString("imageCredit"),11,GRAY,false));}
            gap(page,16);
        }
        page.addView(txt(placeLabel(p)+"  ·  "+p.optString("area"),13,RED,true));gap(page,4);page.addView(txt(p.optString("name"),23,INK,true));gap(page,8);
        page.addView(txt(p.optString("address"),14,GRAY,false));gap(page,16);page.addView(txt(p.optString("description"),15,INK,false));
        if("KAKAO".equals(p.optString("source"))){
            gap(page,8);page.addView(txt("정보 제공 · 카카오맵",12,GRAY,false));
            String phone=p.optString("phone");if(!phone.isEmpty())page.addView(link(phone,INK,()->{
                try{startActivity(new Intent(Intent.ACTION_DIAL,Uri.fromParts("tel",phone,null)));}catch(ActivityNotFoundException ignored){toast("전화 앱을 열 수 없어요.");}
            }),MATCH,WRAP);
            Uri detail=Uri.parse(p.optString("url"));
            if("https".equals(detail.getScheme())&&"place.map.kakao.com".equals(detail.getHost()))page.addView(link("카카오맵 상세·후기 보기",INK,()->{
                try{startActivity(new Intent(Intent.ACTION_VIEW,detail));}catch(ActivityNotFoundException ignored){toast("카카오맵 상세를 열 수 없어요.");}
            }),MATCH,WRAP);
        }
        gap(page,24);
        LinearLayout actions=row();boolean saved=has(bookmarks(),id);
        TextView b=btn(saved?"저장됨":"장소 저장",false,()->{});withIcon(b,saved?"circlecheck":"bookmark",saved?RED:INK,17);
        b.setOnClickListener(v->{b.setEnabled(false);setPlaceBookmark(id,!has(bookmarks(),id),done->{
            if(done&&route.equals("place:"+id))refresh();else if(b.isAttachedToWindow())b.setEnabled(true);
        });});
        actions.addView(b,fill());gap(actions,8);TextView nav=btn("길찾기",true,()->map(p,p.optString("name")));withIcon(nav,"navigation",WHITE,17);actions.addView(nav,fill());page.addView(actions,MATCH,WRAP);
        gap(page,8);page.addView(btn("약속에 사용하기",false,()->chooseAppointment(p)),MATCH,WRAP);
        if(canSearchBusinesses()){gap(page,8);page.addView(btn("방문 기록",false,()->venueKnowledge().visit(id)),MATCH,WRAP);}
        gap(page,16);
        for(JSONObject post:rows("posts"))for(JSONObject rating:rows(post.optJSONArray("placeRatings")))if(rating.optString("placeId").equals(id)&&joined(find("groups",post.optString("groupId")))){
            option(page,"star",rating.optInt("rating")+"점  ·  "+post.optString("title"),clean(post.optString("body").split("\n")[0]),()->go("board:"+post.optString("groupId")));
        }
    }
    void chooseAppointment(JSONObject place){
        if(shared!=null){shared.offerPlace(place);return;}
        List<JSONObject> items=events("",true);items.removeIf(a->!editable(a));
        ArrayList<String> labels=new ArrayList<>();labels.add("+ 새 약속 만들기");
        for(JSONObject x:items)labels.add(clean(x.optString("title"))+"  ·  "+when(x));
        NativeDialogs.builder(this).setTitle("어느 약속에 쓸까요?").setItems(labels.toArray(new String[0]),(d,i)->{
            String id=place.optString("id");go(i==0?"new::"+id:"edit:"+items.get(i-1).optString("id")+":"+id);
        }).show();
    }
    private void savedPlaces(){
        LinearLayout page=scroll(screen("저장한 장소",true));header.addView(action("search","장소 추천",()->go("places")));
        gap(page,8);
        if(account!=null&&bookmarkSyncFailed){page.addView(txt("서버에서 저장 목록을 가져오지 못했어요. 마지막으로 확인한 목록이에요.",13,RED,false),MATCH,WRAP);
            page.addView(btn("다시 불러오기",false,()->loadAccountBookmarks(account)),MATCH,WRAP);gap(page,8);}
        else if(account!=null&&!bookmarksLoaded){page.addView(loadingRow(this,"저장한 장소를 확인하는 중…"),MATCH,WRAP);gap(page,8);}
        JSONArray ids=bookmarks();
        LinearLayout chips=row(),results=col();
        HorizontalScrollView categories=new HorizontalScrollView(this);categories.setHorizontalScrollBarEnabled(false);categories.addView(chips,WRAP,WRAP);
        final String[] selected={""};final Runnable[] redraw={null};
        redraw[0]=()->{
            chips.removeAllViews();results.removeAllViews();
            chips.addView(chip("전체",selected[0].isEmpty(),()->{selected[0]="";redraw[0].run();}));
            for(int i=0;i<kinds.length;i++){
                final String kind=kinds[i];gap(chips,7);chips.addView(chip(kindNames[i],selected[0].equals(kind),()->{selected[0]=kind;redraw[0].run();}));
            }
            int visible=0;
            for(int i=ids.length()-1;i>=0;i--){
                JSONObject p=find("places",ids.optString(i));
                if(p!=null&&(selected[0].isEmpty()||selected[0].equals(p.optString("kind")))){placeRow(results,p);line(results);visible++;}
            }
            if(visible==0&&ids.length()>0)results.addView(txt("선택한 종류의 저장 장소가 없어요.",14,GRAY,false),MATCH,WRAP);
        };
        page.addView(categories,MATCH,WRAP);gap(page,12);page.addView(results,MATCH,WRAP);redraw[0].run();
        if(ids.length()==0){gap(page,16);page.addView(txt("마음에 드는 장소를 저장하면 약속을 만들 때 다시 쓸 수 있어요.",15,GRAY,false));}
        gap(page,16);
        page.addView(btn("장소 추천받기",false,()->go("places")),MATCH,WRAP);
    }

    private void profile(){
        LinearLayout page=scroll(screen("마이",false));
        header.addView(action("menu", "메뉴", this::openMenu));
        gap(page, 16);
        int profileWidth = Math.min(460, getResources().getConfiguration().screenWidthDp);
        int cardPadding = profileWidth < 360 ? 12 : 16;
        LinearLayout card = col(); card.setBackground(border(WHITE, 14)); pad(card, cardPadding, 16);
        LinearLayout identity = row();
        identity.addView(icon("circleuserround", 32, 0xff587165)); gap(identity, 12);
        LinearLayout who = col();
        TextView name = txt(signedIn() ? state.optString("viewerName") : "내 계정", 18, INK, true);
        name.setBreakStrategy(android.text.Layout.BREAK_STRATEGY_BALANCED);
        who.addView(name,MATCH,WRAP);
        String regionLabel = (region + " " + district).trim();
        if (!regionLabel.isEmpty()) { gap(who, 4); who.addView(txt(regionLabel, 14, GRAY, false)); }
        identity.addView(who, fill());
        TextView accountAction = btn(signedIn() ? "계정 관리" : "로그인", false, () -> {
            if (!signedIn()) go("login");
            else go("account");
        });
        accountAction.setMinHeight(dp(48));
        float required = dp(32 + 12 + 8) + name.getPaint().measureText(name.getText().toString())
                + accountAction.getPaint().measureText(accountAction.getText().toString())
                + accountAction.getPaddingLeft() + accountAction.getPaddingRight();
        card.addView(identity,MATCH,WRAP);
        if (required <= dp(profileWidth - 32 - 2 * cardPadding)) {
            gap(identity,8); identity.addView(accountAction,WRAP,WRAP);
        } else {
            gap(card,8);
            LinearLayout actions = row(); actions.setGravity(Gravity.END);
            actions.addView(accountAction,WRAP,WRAP); card.addView(actions,MATCH,WRAP);
        }
        page.addView(card, MATCH, WRAP); gap(page, 16);
        section(page,"내 활동",null,null).setMinimumHeight(dp(36));
        option(page,"mappin","내 동네 설정",(prefs.getString("region","")+" "+prefs.getString("district","")).trim(),this::openRegionSettings);
        line(page);
        if(shared!=null){option(page,"calendarcheck","관심 약속·최근 본 모임",null,shared::openDiscoveryRecords);line(page);}
        option(page,"calendarcheck","내 약속","다가오는 약속과 지난 약속",()->go(signedIn()?(shared==null?"calendar":"shared-calendar"):"login"));
        line(page);
        option(page,"users","가입 신청 관리","받은 신청과 내 신청 내역",()->go(signedIn()?"requests":"login"));
        line(page);
        option(page,"bookmark","저장한 장소",null,()->go(signedIn()?"saved":"login"));
        line(page);
        if(account!=null && account==NativeAccount.current){
            option(page,"messagecircle","고객지원·신고 결과","문의, 신고 처리와 받은 조치 확인",()->go("support"));
            line(page);
        }
        if(canSearchBusinesses()){
            option(page,"sparkles","개인 추천 활용 설정","검색·방문 기록 사용 및 공개 평가 관리",()->venueKnowledge().settings());
            line(page);
        }
        option(page,"sparkles","AI 장소 추천",null,()->go("places"));
        line(page);
        option(page,"search","카카오 업체 검색","음식점·카페·숙소 실제 업체 검색",()->go("businesses"));
        line(page);
        gap(page,12);
        option(page,"clipboardlist","앱 정보 및 출처","스팟인모임 " + installedVersion(),()->go("licenses"));
        if(signedIn()){line(page);option(page,"logout","로그아웃","이 기기에 저장한 내용은 유지돼요.",this::signOut);}
        if (!signedIn()) return;
        gap(page,16);page.addView(txt(review?"체험 계정으로 이용 중이에요. 모임 가입, 대화, 글과 약속은 이 기기에만 저장돼요."
            :"서버 계정으로 로그인했어요. 이 기기의 보관함과 내 동네 설정을 사용할 수 있어요.",13,GRAY,false));
    }
    private void accountRequests() {
        LinearLayout page = scroll(screen("가입 신청 관리", true));
        NativeAccount.Session session = account;
        View loading = loadingRow(this, "가입 신청을 불러오는 중…");
        page.addView(loading, MATCH, WRAP);
        io.execute(() -> {
            try {
                JSONObject result = (JSONObject) session.request("/api/rpc/moimin_membership_requests", new JSONObject());
                runOnUiThread(() -> {
                    if (isDestroyed() || !page.isAttachedToWindow() || !route.equals("requests") || NativeAccount.current != session) return;
                    page.removeAllViews();
                    section(page, "받은 신청", null, null);
                    List<JSONObject> received = rows(result.optJSONArray("received"));
                    for (JSONObject row : received) {
                        String groupId = row.optString("groupId");
                        String details = "대기 " + row.optInt("pending") + "건 · 처리 완료 " + row.optInt("processed") + "건";
                        option(page, "users", row.optString("name"), details, () -> go("shared-applications:" + groupId));
                    }
                    if (received.isEmpty()) page.addView(txt("받은 가입 신청이 없어요.", 14, GRAY, false));
                    gap(page, 12);
                    line(page);
                    section(page, "내 신청 내역", null, null);
                    List<JSONObject> sent = rows(result.optJSONArray("sent"));
                    for (JSONObject row : sent) {
                        String groupId = row.optString("groupId");
                        String status = row.optString("status");
                        String label = status.equals("APPROVED") ? "가입 승인" : status.equals("DECLINED") ? "가입 거절" : "승인 대기";
                        String submitted = row.optString("createdAt");
                        try { submitted = Instant.parse(submitted).atZone(KST).format(DateTimeFormatter.ofPattern("M월 d일")); }
                        catch (DateTimeException invalid) { submitted = ""; }
                        String detail = submitted.isEmpty() ? label : label + " · " + submitted;
                        if (row.optBoolean("openable")) {
                            option(page, "users", row.optString("name"), detail, () -> go("shared-group:" + groupId));
                        } else {
                            TextView record = txt(row.optString("name") + " · " + detail, 14, GRAY, false);
                            pad(record, 0, 12);
                            page.addView(record);
                        }
                    }
                    if (sent.isEmpty()) page.addView(txt("보낸 가입 신청이 없어요.", 14, GRAY, false));
                });
            } catch (Exception unavailable) {
                runOnUiThread(() -> {
                    if (!isDestroyed() && page.isAttachedToWindow() && route.equals("requests") && NativeAccount.current == session) {
                        page.removeView(loading);
                        TextView errorNote = txt("가입 신청을 불러오지 못했어요.", 14, GRAY, false);
                        pad(errorNote, 0, 14);
                        page.addView(errorNote, MATCH, WRAP);
                        page.addView(btn("다시 불러오기", false, this::accountRequests), MATCH, WRAP);
                    }
                });
            }
        });
    }
    private boolean processedRequests;

    private void requests() {
        LinearLayout page = scroll(screen("가입 신청 관리", true));
        gap(page, 14);
        LinearLayout filters = row();
        filters.addView(chip("승인 대기", !processedRequests, () -> {
            processedRequests = false;
            refresh();
        }), fill());
        gap(filters, 8);
        filters.addView(chip("처리 완료", processedRequests, () -> {
            processedRequests = true;
            refresh();
        }), fill());
        page.addView(filters, MATCH, WRAP);
        int count = 0;
        for (JSONObject request : rows("applications")) {
            String status = request.optString("status");
            boolean pending = "PENDING".equals(status);
            if (processedRequests ? !"APPROVED".equals(status) && !"REJECTED".equals(status) && !"DECLINED".equals(status) : !pending) continue;

            JSONObject group = find("groups", request.optString("groupId"));
            if (group == null) continue;
            String applicant = request.optString("userId");
            String label = pending ? "승인 대기 중" : "APPROVED".equals(status) ? "가입 승인" : "신청 거절";
            if (uid.equals(applicant)) {
                option(page, pending ? "clock" : "users", group.optString("name"), label,
                        () -> go("group:" + group.optString("id")));
            } else if (uid.equals(group.optString("ownerId")) && joined(group)) {
                JSONObject person = find("members", applicant);
                if (person == null) continue;
                gap(page, 14);
                page.addView(txt(group.optString("name"), 13, GRAY, false));
                gap(page, 6);
                page.addView(txt(person.optString("name") + (pending ? "" : " · " + label), 17, INK, true));
                if (pending) {
                    gap(page, 10);
                    LinearLayout tools = row();
                    tools.addView(btn("거절", false, () -> decideLocalRequest(request, group, false)), fill());
                    gap(tools, 10);
                    tools.addView(btn("승인", true, () -> decideLocalRequest(request, group, true)), fill());
                    page.addView(tools, MATCH, WRAP);
                }
                gap(page, 14);
                line(page);
            } else continue;
            count++;
        }
        if (count == 0) {
            gap(page, 20);
            page.addView(txt(processedRequests ? "아직 처리한 신청이 없어요." : "대기 중인 가입 신청이 없어요.", 15, GRAY, false));
        }
    }

    private void decideLocalRequest(JSONObject request, JSONObject group, boolean approved) {
        if (!"PENDING".equals(request.optString("status")) || !uid.equals(group.optString("ownerId")) || !joined(group)) return;
        String applicant = request.optString("userId");
        if (approved && !has(group.optJSONArray("memberIds"), applicant)) group.optJSONArray("memberIds").put(applicant);
        put(request, "status", approved ? "APPROVED" : "REJECTED");
        processedRequests = true;
        save();
        refresh();
        toast(approved ? "멤버로 추가했어요." : "가입 신청을 거절했어요.");
    }
    private String installedVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
        catch (android.content.pm.PackageManager.NameNotFoundException ignored) { return ""; }
    }
    private void credits(){
        LinearLayout page=scroll(screen("앱 정보 및 출처",true));
        section(page,"스팟인모임 " + installedVersion(),null,null);
        String intro = accountOnly ? "" : "검수 계정에서는 예시 모임과 글이 표시됩니다. ";
        page.addView(txt(intro + "지도와 길찾기는 인터넷에 연결해야 사용할 수 있어요. 길찾기를 요청하면 현 위치와 목적지 좌표를 경로 서버로 보내요.",14,GRAY,false));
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
    private void info(String title,String body){NativeDialogs.builder(this).setTitle(title).setMessage(body).setPositiveButton("확인",null).show();}
    private void share(String name,String text){
        Intent send=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,name+"\n"+text).putExtra(Intent.EXTRA_SUBJECT,name);
        try{startActivity(Intent.createChooser(send,"공유하기"));}catch(ActivityNotFoundException e){toast("공유할 앱이 없어요.");}
    }
}
