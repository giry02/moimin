package kr.moimin.android;

import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

import static kr.moimin.android.NativeUi.*;

/** Searches live Kakao business listings. Requests are sent through the authenticated server. */
final class NativeBusinessSearch {
    private static final String[] LABELS = {"전체", "음식점", "카페", "숙소", "명소", "문화시설", "주차장", "마트", "편의점"};
    private static final String[] CODES = {"", "FD6", "CE7", "AD5", "AT4", "CT1", "PK6", "MT1", "CS2"};
    private final MainActivity app;
    private final NativeAccount.Session session;
    private final Executor io;
    private LinearLayout results;
    private EditText query;
    private TextView submit;
    private TextView[] categoryButtons;
    private int category = 0;
    private boolean loading;
    private String lastQuery = "";
    private AlertDialog picker;
    private String groupId;
    private String selectLabel="약속에 사용하기";
    private Consumer<JSONObject> selected;
    private boolean registering;

    NativeBusinessSearch(MainActivity app, NativeAccount.Session session, Executor io) {
        this.app = app;
        this.session = session;
        this.io = io;
    }

    void show() {
        LinearLayout page = app.scroll(app.screen("카카오 업체 검색", true));
        build(page,"","");
    }

    void pick(String initialQuery, String group, String label, Consumer<JSONObject> callback) {
        groupId=group; selected=callback; selectLabel=label;
        LinearLayout content=app.col(); app.pad(content,16,12);
        ScrollView scroll=new ScrollView(app); scroll.addView(content,MATCH,WRAP);
        picker=new AlertDialog.Builder(app).setTitle("카카오 업체 검색").setView(scroll).setNegativeButton("닫기",null).show();
        build(content,initialQuery,"");
    }

    private void build(LinearLayout page,String initialQuery,String kind) {
        app.gap(page, 10);
        if (session == null || NativeAccount.current != session) {
            page.addView(app.txt("실제 업체 검색은 로그인 후 이용할 수 있어요.", 14, GRAY, false));
            app.gap(page, 12);
            page.addView(app.btn("로그인", true, () -> app.go("login")), MATCH, WRAP);
            return;
        }
        LinearLayout search = app.row();
        query = app.input("업체명 또는 지역 + 업종", initialQuery.length()>100?initialQuery.substring(0,100):initialQuery, 100);
        query.setContentDescription("업체 검색어");
        query.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        search.addView(query, app.fill());
        app.gap(search, 8);
        submit = app.btn("검색", true, () -> search(1));
        search.addView(submit, app.lp(app.dp(72), app.dp(50)));
        page.addView(search, MATCH, WRAP);
        query.setOnEditorActionListener((view, action, event) -> {
            if (action != EditorInfo.IME_ACTION_SEARCH) return false;
            search(1);
            return true;
        });
        app.gap(page, 8);
        page.addView(app.txt("예: 서울 성수동 카페, 인천 구월동 횟집", 12, GRAY, false));
        app.gap(page, 12);
        LinearLayout chips = app.strip(page);
        category=categoryIndex(kind);
        categoryButtons = new TextView[CODES.length];
        for (int i = 0; i < CODES.length; i++) {
            int selected = i;
            TextView button = app.chip(LABELS[i], i == category, () -> {
                if (loading || category == selected) return;
                category = selected;
                updateCategories();
                if (query.length() > 0) search(1);
            });
            categoryButtons[i] = button;
            chips.addView(button);
            app.gap(chips, 7);
        }
        app.gap(page, 14);
        results = app.col();
        page.addView(results, MATCH, WRAP);
        results.addView(app.txt("업체명이나 지역을 검색해 보세요.", 14, GRAY, false));
    }

    private void updateCategories() {
        for (int i = 0; i < categoryButtons.length; i++) {
            boolean selected = i == category;
            TextView item = categoryButtons[i];
            item.setSelected(selected);
            item.setTextColor(selected ? WHITE : INK);
            item.setBackground(app.bg(selected ? INK : LIGHT, 20));
        }
    }

    private void search(int page) {
        if (loading) return;
        String text = page == 1 ? query.getText().toString().trim() : lastQuery;
        if (text.isEmpty()) { query.setError("검색어를 입력해 주세요."); return; }
        if (text.length() > 100) { query.setError("100자 이내로 입력해 주세요."); return; }
        app.dismissKeys();
        loading = true;
        submit.setEnabled(false);
        for (TextView button : categoryButtons) button.setEnabled(false);
        results.removeAllViews();
        results.addView(loadingRow(app, "카카오에서 업체를 찾고 있어요…"), MATCH, WRAP);
        final String code = CODES[category];
        io.execute(() -> {
            try {
                JSONObject body = new JSONObject().put("query", text).put("category", code).put("page", page);
                JSONObject data = (JSONObject) session.request("/api/business/search", body);
                app.runOnUiThread(() -> {
                    if (!current()) return;
                    finishLoading();
                    lastQuery = text;
                    renderResults(data, page);
                });
            } catch (Exception error) {
                app.runOnUiThread(() -> {
                    if (!current()) return;
                    finishLoading();
                    results.removeAllViews();
                    int status = error instanceof NativeAccount.Failure ? ((NativeAccount.Failure) error).status : 0;
                    String notice = status == 429 ? "검색 요청이 많아요. 잠시 뒤 다시 시도해 주세요." : status == 401
                        ? "로그인 상태를 확인해 주세요." : "업체를 불러오지 못했어요. 연결을 확인해 주세요.";
                    results.addView(app.txt(notice, 14, GRAY, false));
                    app.gap(results, 8);
                    results.addView(app.btn("다시 검색", false, () -> search(page)), MATCH, WRAP);
                });
            }
        });
    }

    private boolean current() {
        return results != null && results.isAttachedToWindow() && !app.isDestroyed() && session == NativeAccount.current;
    }

    private void finishLoading() {
        loading = false;
        submit.setEnabled(true);
        for (TextView button : categoryButtons) button.setEnabled(true);
    }

    private void renderResults(JSONObject data, int page) {
        results.removeAllViews();
        JSONArray list = data.optJSONArray("results");
        int count = list == null ? 0 : list.length();
        app.section(results, "검색 결과 " + count + "곳", null, null);
        results.addView(app.txt("카카오맵 · 검색 결과의 정확도순", 12, GRAY, false));
        app.gap(results, 10);
        if (count == 0) results.addView(app.txt("검색 결과가 없어요. 지역이나 업종을 바꿔 보세요.", 14, GRAY, false));
        for (int i = 0; i < count; i++) {
            JSONObject item = list.optJSONObject(i);
            if (item == null) continue;
            LinearLayout row = app.row();
            app.pad(row, 0, 13);
            LinearLayout marker = app.col();
            marker.setGravity(android.view.Gravity.CENTER);
            marker.setBackground(app.bg(LIGHT, 10));
            marker.addView(app.icon("mappin", 23, INK));
            row.addView(marker, app.lp(app.dp(48), app.dp(48)));
            app.gap(row, 11);
            LinearLayout info = app.col();
            info.addView(app.txt(item.optString("category"), 12, GRAY, false));
            app.gap(info, 3);
            info.addView(app.txt(item.optString("name"), 16, INK, true));
            app.gap(info, 5);
            info.addView(app.txt(item.optString("address"), 13, GRAY, false));
            row.addView(info, app.fill());
            row.addView(app.action("navigation", item.optString("name") + " 길찾기", () -> openDirections(item)));
            app.tappable(info, () -> details(item));
            app.tappable(marker, () -> details(item));
            results.addView(row, MATCH, WRAP);
            renderActions(results,item);
            app.line(results);
        }
        if (page > 1 || data.optBoolean("hasMore")) {
            app.gap(results, 12);
            LinearLayout nav = app.row();
            if (page > 1) { nav.addView(app.btn("이전", false, () -> search(page - 1)), app.fill()); app.gap(nav, 8); }
            TextView indicator = app.txt(page + " 페이지", 13, GRAY, false);
            indicator.setGravity(android.view.Gravity.CENTER);
            nav.addView(indicator, app.fill());
            if (data.optBoolean("hasMore")) { app.gap(nav, 8); nav.addView(app.btn("다음", false, () -> search(page + 1)), app.fill()); }
            results.addView(nav, MATCH, WRAP);
        }
    }

    private void details(JSONObject place) {
        LinearLayout body = app.col();
        app.pad(body, 20, 12);
        body.addView(app.txt(place.optString("category"), 13, GRAY, false));
        app.gap(body, 8);
        body.addView(app.txt("주소", 13, GRAY, true));
        body.addView(app.txt(place.optString("address"), 15, INK, false));
        String phone = place.optString("phone");
        if (!phone.isEmpty()) {
            app.gap(body, 12);
            body.addView(app.txt("전화번호", 13, GRAY, true));
            body.addView(app.link(phone, INK, () -> app.startActivity(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", phone, null)))), MATCH, WRAP);
        }
        app.gap(body, 12);
        AlertDialog[] detail={null};
        TextView use=app.btn(selectLabel,true,()->{});
        use.setOnClickListener(v->register(place,use,false,()->{if(detail[0]!=null)detail[0].dismiss();}));
        body.addView(use,MATCH,WRAP);
        app.gap(body,8);
        body.addView(app.btn("앱에서 길찾기", false, () -> openDirections(place)), MATCH, WRAP);
        app.gap(body, 8);
        body.addView(app.btn("카카오맵 상세·후기 보기", false, () -> {
            Uri uri = Uri.parse(place.optString("url"));
            if ("https".equals(uri.getScheme()) && "place.map.kakao.com".equals(uri.getHost())) {
                try { app.startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                catch (RuntimeException unavailable) { app.toast("카카오맵 상세 페이지를 열지 못했어요."); }
            }
        }), MATCH, WRAP);
        app.gap(body, 8);
        body.addView(app.txt("정보 제공 · 카카오맵", 12, GRAY, false));
        detail[0]=new AlertDialog.Builder(app).setTitle(place.optString("name")).setView(body).setPositiveButton("닫기", null).show();
    }

    private void renderActions(LinearLayout target,JSONObject place) {
        LinearLayout actions=app.row(); app.gap(actions,4);
        TextView use=app.btn(selectLabel,true,()->{});
        use.setTextSize(13);
        use.setOnClickListener(v->register(place,use,false,()->{}));
        if(selected==null){
            TextView save=app.btn("저장",false,()->{});save.setTextSize(13);
            save.setOnClickListener(v->register(place,save,true,()->{}));
            actions.addView(save,app.fill()); app.gap(actions,8);
        }
        actions.addView(use,app.fill()); target.addView(actions,MATCH,WRAP); app.gap(target,10);
    }

    private void register(JSONObject result,TextView button,boolean save,Runnable beforeSelection) {
        if(registering || session!=NativeAccount.current)return;
        String token=result.optString("selectionToken");
        if(token.isEmpty()){app.toast("검색 결과를 다시 불러와 주세요.");return;}
        registering=true; CharSequence label=button.getText(); button.setEnabled(false); button.setText("저장 중…");
        io.execute(()->{
            try {
                JSONObject request=new JSONObject().put("selectionToken",token);
                // The selected place is private until the appointment command is confirmed.
                JSONObject place=((JSONObject)session.request("/api/business/register",request)).getJSONObject("place");
                app.runOnUiThread(()->{
                    registering=false;
                    if(app.isDestroyed() || session!=NativeAccount.current)return;
                    app.rememberBusiness(place,save);
                    if(!button.isAttachedToWindow())return;
                    button.setEnabled(true);button.setText(label);
                    if(save){app.toast("저장한 장소에 담았어요.");return;}
                    beforeSelection.run();
                    if(picker!=null)picker.dismiss();
                    if(selected!=null)selected.accept(place);else app.chooseAppointment(place);
                });
            }catch(Exception failure){
                app.runOnUiThread(()->{
                    registering=false;
                    if(app.isDestroyed() || session!=NativeAccount.current || !button.isAttachedToWindow())return;
                    button.setEnabled(true);button.setText(label);
                    int status=failure instanceof NativeAccount.Failure?((NativeAccount.Failure)failure).status:0;
                    app.toast(status==400||status==409||status==410?"검색 결과를 다시 불러와 주세요.":"장소를 저장하지 못했어요. 다시 시도해 주세요.");
                });
            }
        });
    }

    private static int categoryIndex(String kind) {
        switch(kind){case "FOOD":return 1;case "CAFE":return 2;case "STAY":return 3;case "LANDMARK":return 4;case "LEISURE":return 5;case "SHOP":return 7;default:return 0;}
    }
    private static String kindOf(String code) {
        switch(code){case "FD6":return "FOOD";case "CE7":return "CAFE";case "AD5":return "STAY";case "AT4":return "LANDMARK";case "CT1":return "LEISURE";case "MT1":case "CS2":return "SHOP";default:return "LANDMARK";}
    }
    private static String searchWords(String prompt) {
        String words=prompt.trim().replaceAll("(에서|으로|근처에서)(?=\\s|$)"," ")
            .replaceAll("(?:찾아\\s*줘|추천\\s*해\\s*줘|알려\\s*줘|가고\\s*싶어|가고\\s*싶은|갈\\s*만한|좋은\\s*곳|추천|찾기)(?=\\s|$)"," ")
            .replaceAll("[?!.,]+"," ").replaceAll("\\s+"," ").trim();
        if(words.isEmpty())words=prompt.trim();
        return words.length()>100?words.substring(0,100):words;
    }

    private String compactSearchWords(String prompt,String kind) {
        if(kind.isEmpty())return "";
        Set<String> known=new LinkedHashSet<>();
        for(JSONObject place:app.rows("places"))for(String word:place.optString("area").split("\\s+"))
            if(word.length()>=2)known.add(word);
        Set<String> locality=new LinkedHashSet<>();
        for(String word:prompt.split("[\\s,·]+")){
            String token=word.replaceFirst("(근처에서|에서|으로|근처|의)$", "");
            if(known.contains(token) || token.matches("[가-힣]{2,}(?:시|구|동|읍|면|군|역)"))locality.add(token);
        }
        if(locality.isEmpty())return "";
        Matcher cuisine=Pattern.compile("국밥|갈비|횟집|고깃집|삼겹살|한정식|브런치|초밥|파스타|치킨|중식|한식|일식|베이커리|디저트").matcher(prompt);
        locality.add(cuisine.find()?cuisine.group():app.placeLabel(kind));
        return String.join(" ",locality);
    }

    /** Live candidates remain transient until a user explicitly selects one. */
    void recommend(LinearLayout target,String prompt,String kind,String group,Consumer<JSONObject> callback) {
        if(session==null || session!=NativeAccount.current || prompt.trim().length()<2)return;
        this.groupId=group; this.selected=callback; this.selectLabel=callback==null?"약속에 사용하기":"이 장소 선택";
        results=target;
        target.removeAllViews(); app.section(target,"카카오 실제 업체",null,null);
        LinearLayout body=app.col();target.addView(body,MATCH,WRAP);
        String keyword=searchWords(prompt),compact=compactSearchWords(prompt,kind);
        String code="SHOP".equals(kind)||"LEISURE".equals(kind)?"":CODES[categoryIndex(kind)];
        body.addView(loadingRow(app,"실제 업체를 찾고 있어요…"),MATCH,WRAP);
        io.execute(()->{
            List<JSONObject> candidates=new ArrayList<>();
            try {
                JSONObject data=(JSONObject)session.request("/api/business/search",new JSONObject().put("query",keyword).put("category",code).put("page",1));
                if(MainActivity.rows(data.optJSONArray("results")).isEmpty()&&!compact.isEmpty()&&!compact.equals(keyword))
                    data=(JSONObject)session.request("/api/business/search",new JSONObject().put("query",compact).put("category",code).put("page",1));
                for(JSONObject item:MainActivity.rows(data.optJSONArray("results"))){
                    item.put("kind",kindOf(item.optString("categoryCode"))).put("area",item.optString("area",item.optString("address")))
                        .put("description",item.optString("category")).put("tags",item.optString("category"));
                    candidates.add(item);
                }
                List<JSONObject> ranked=app.rankBusinesses(prompt,candidates);
                // Keep real results even when the semantic model has no confident match.
                for(JSONObject item:candidates)if(!ranked.contains(item))ranked.add(item);
                app.runOnUiThread(()->{
                    if(!current())return;
                    body.removeAllViews();
                    if(ranked.isEmpty())body.addView(app.txt("실제 업체 결과가 없어요. 검색어를 간단히 바꿔 보세요.",13,GRAY,false));
                    else {
                        body.addView(app.txt("카카오맵 검색 · 가격과 시설 조건은 상세에서 확인",12,GRAY,false));app.gap(body,8);
                        for(int i=0;i<Math.min(5,ranked.size());i++){
                            JSONObject item=ranked.get(i);String name=item.optString("name");
                            LinearLayout row=app.row();app.pad(row,0,8);row.addView(app.photo("",48,10));app.gap(row,10);
                            LinearLayout info=app.col();info.addView(app.txt(name,15,INK,true));
                            info.addView(app.txt(item.optString("category"),12,GRAY,false));info.addView(app.txt(item.optString("address"),12,GRAY,false));
                            row.addView(info,app.fill());row.addView(app.action("navigation",name+" 길찾기",()->openDirections(item)));
                            app.tappable(info,()->details(item));body.addView(row,MATCH,WRAP);renderActions(body,item);app.line(body);
                        }
                    }
                    app.gap(body,8);body.addView(app.btn("카카오 업체 더 찾기",false,()->{
                        NativeBusinessSearch next=new NativeBusinessSearch(app,session,io);
                        next.pick(keyword,groupId,selectLabel,selected==null?app::chooseAppointment:selected);
                    }),MATCH,WRAP);
                });
            }catch(Exception unavailable){
                app.runOnUiThread(()->{if(current()){body.removeAllViews();body.addView(app.txt("실제 업체를 불러오지 못했어요.",13,GRAY,false));body.addView(app.btn("다시 조회",false,()->recommend(target,prompt,kind,group,callback)),MATCH,WRAP);}});
            }
        });
    }

    private void openDirections(JSONObject place) {
        MeetingMap.open(app, place.optString("name"), place.optDouble("lat"), place.optDouble("lng"));
    }
}
