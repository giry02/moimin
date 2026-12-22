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
import java.util.LinkedHashMap;
import java.util.Map;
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
    private boolean originOnly;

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
        openPicker(initialQuery,group,label,callback,false);
    }

    /** A live provider coordinate lookup for distance filtering. No place is registered or bookmarked. */
    void pickOrigin(String initialQuery, Consumer<JSONObject> callback) {
        openPicker(initialQuery,null,"기준 장소로 선택",callback,true);
    }

    private void openPicker(String initialQuery, String group, String label, Consumer<JSONObject> callback, boolean origin) {
        groupId=group; selected=callback; selectLabel=label; originOnly=origin;
        LinearLayout content=app.col(); app.pad(content,16,12);
        ScrollView scroll=new ScrollView(app); scroll.addView(content,MATCH,WRAP);
        picker=NativeDialogs.builder(app).setTitle(origin?"카카오 기준 장소 검색":"카카오 업체 검색").setView(scroll).setNegativeButton("닫기",null).show();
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
        use.setOnClickListener(v->choosePlace(place,use,()->{if(detail[0]!=null)detail[0].dismiss();}));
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
        detail[0]=NativeDialogs.builder(app).setTitle(place.optString("name")).setView(body).setPositiveButton("닫기", null).show();
    }

    private void renderActions(LinearLayout target,JSONObject place) {
        LinearLayout actions=app.row(); app.gap(actions,4);
        TextView use=app.btn(selectLabel,true,()->{});
        use.setTextSize(13);
        use.setOnClickListener(v->choosePlace(place,use,()->{}));
        if(selected==null && !originOnly){
            TextView save=app.btn("저장",false,()->{});save.setTextSize(13);
            save.setOnClickListener(v->register(place,save,true,()->{}));
            actions.addView(save,app.fill()); app.gap(actions,8);
        }
        actions.addView(use,app.fill()); target.addView(actions,MATCH,WRAP); app.gap(target,10);
    }

    private void choosePlace(JSONObject result, TextView button, Runnable beforeSelection) {
        if (!originOnly) {
            register(result,button,false,beforeSelection);
            return;
        }
        if (session != NativeAccount.current || app.isDestroyed() || !button.isAttachedToWindow()
                || selected == null || picker == null || !picker.isShowing()) return;
        double lat = result.optDouble("lat", Double.NaN), lng = result.optDouble("lng", Double.NaN);
        if (result.optString("providerId").isEmpty() || result.optString("selectionToken").isEmpty()
                || !Double.isFinite(lat) || !Double.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180
                || (lat == 0 && lng == 0)) {
            app.toast("검색 결과의 위치를 다시 확인해 주세요.");
            return;
        }
        beforeSelection.run();
        picker.dismiss();
        selected.accept(result);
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
                    if(app.isDestroyed() || session!=NativeAccount.current)return;
                    app.rememberBusiness(place);
                    if(save){
                        app.setPlaceBookmark(place.optString("id"),true,done->{
                            registering=false;if(!button.isAttachedToWindow())return;
                            button.setEnabled(true);button.setText(done?"저장됨":label);
                        });return;
                    }
                    registering=false;
                    if(!button.isAttachedToWindow())return;
                    button.setEnabled(true);button.setText(label);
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
        switch(kind){case "FOOD":return 1;case "CAFE":return 2;case "STAY":return 3;case "LANDMARK":return 4;case "CULTURE":case "LEISURE":return 5;case "SHOP":return 7;default:return 0;}
    }
    private static String providerCategory(String kind){
        if("SHOP".equals(kind)||"LEISURE".equals(kind))return "";
        return CODES[categoryIndex(kind)];
    }

    private JSONObject searchPage(PlaceRecommendation.Criteria criteria,String kind,int page) throws Exception {
        return searchPage(criteria,kind,page,criteria.searchQuery(kind));
    }
    private JSONObject searchPage(PlaceRecommendation.Criteria criteria,String kind,int page,String query) throws Exception {
        JSONObject request=new JSONObject().put("query",query).put("category",providerCategory(kind)).put("page",page);
        if(criteria.hasOrigin()){
            request.put("lat",criteria.originLat).put("lng",criteria.originLng).put("sort","distance");
            if(criteria.radiusKm>0 && criteria.radiusKm<=20)request.put("radius",Math.max(1,(int)Math.round(criteria.radiusKm*1000)));
        }
        return (JSONObject)session.request("/api/business/search",request);
    }

    private void collectCandidates(JSONObject data,Map<String,JSONObject> candidates) throws Exception {
        for(JSONObject item:MainActivity.rows(data.optJSONArray("results"))){
            item.put("kind",PlaceRecommendation.kindOfProvider(item.optString("categoryCode"),item.optString("category")))
                .put("area",item.optString("area",item.optString("address")))
                .put("description",item.optString("category")).put("tags",item.optString("category"));
            String id=item.optString("providerId"); if(!id.isEmpty())candidates.put(id,item);
        }
    }

    /** Live results use the same constraints and scoring as the registered catalog. */
    void recommend(LinearLayout target,PlaceRecommendation.Criteria criteria,String group,Consumer<JSONObject> callback) {
        if(session==null || session!=NativeAccount.current || !criteria.issue.isEmpty() || criteria.needsOrigin())return;
        this.groupId=group; this.selected=callback; this.selectLabel=callback==null?"약속에 사용하기":"이 장소 선택";
        results=target;
        target.removeAllViews(); app.section(target,"카카오 실제 업체",null,null);
        LinearLayout body=app.col();target.addView(body,MATCH,WRAP);
        if(criteria.searchQuery().isEmpty()){
            body.addView(app.txt("찾고 싶은 업종이나 업체명을 입력해 주세요.",13,GRAY,false));return;
        }
        body.addView(loadingRow(app,"조건에 맞는 실제 업체를 찾고 있어요…"),MATCH,WRAP);
        io.execute(()->{
            Map<String,JSONObject> candidates=new LinkedHashMap<>();
            try {
                List<String> kinds=new ArrayList<>(criteria.kinds);
                if(kinds.isEmpty())kinds.add("");
                List<String> extraPages=new ArrayList<>();
                for(String kind:kinds){
                    if(criteria.searchQuery(kind).isEmpty())continue;
                    JSONObject data=searchPage(criteria,kind,1);collectCandidates(data,candidates);
                    if(data.optBoolean("hasMore"))extraPages.add(kind);
                }
                List<JSONObject> ranked=app.rankBusinesses(criteria,new ArrayList<>(candidates.values()));
                // Inspect a second genuine page if the first page did not contain enough matching places.
                for(int i=0;i<Math.min(extraPages.size(),2)&&ranked.size()<5;i++){
                    collectCandidates(searchPage(criteria,extraPages.get(i),2),candidates);
                    ranked=app.rankBusinesses(criteria,new ArrayList<>(candidates.values()));
                }
                // Vary the provider keywords only. Re-check the original neighborhood, cuisine,
                // station, name and distance constraints on every result from the second query.
                if(ranked.isEmpty())for(String kind:kinds){
                    String retry=criteria.retryQuery(kind);
                    if(retry.isEmpty()||retry.equals(criteria.searchQuery(kind)))continue;
                    collectCandidates(searchPage(criteria,kind,1,retry),candidates);
                    ranked=app.rankBusinesses(criteria,new ArrayList<>(candidates.values()));
                }
                final List<JSONObject> matches=ranked;
                app.runOnUiThread(()->{
                    if(!current())return;
                    body.removeAllViews();
                    if(matches.isEmpty())body.addView(app.txt("조건에 맞는 실제 업체가 없어요. 지역·업종·거리 조건을 바꿔 보세요.",13,GRAY,false));
                    else {
                        body.addView(app.txt("조건에 맞는 업체 "+matches.size()+"곳 · "+(criteria.hasOrigin()?"직선거리순":"관련도순"),12,GRAY,false));
                        app.gap(body,8);renderRecommendations(body,matches,0,criteria);
                    }
                });
            }catch(Exception unavailable){
                app.runOnUiThread(()->{if(current()){body.removeAllViews();body.addView(app.txt("실제 업체를 불러오지 못했어요.",13,GRAY,false));body.addView(app.btn("다시 조회",false,()->recommend(target,criteria,group,callback)),MATCH,WRAP);}});
            }
        });
    }

    private void renderRecommendations(LinearLayout body,List<JSONObject> matches,int offset,PlaceRecommendation.Criteria criteria){
        int end=Math.min(offset+5,matches.size());
        for(int i=offset;i<end;i++){
            JSONObject item=matches.get(i);String name=item.optString("name");
            LinearLayout row=app.row();app.pad(row,0,8);row.addView(app.photo("",48,10));app.gap(row,10);
            LinearLayout info=app.col();info.addView(app.txt(name,15,INK,true));
            String category=item.optString("category"), area=item.optString("area");
            info.addView(app.txt(area.isEmpty()?category:category+" · "+area,12,GRAY,false));
            info.addView(app.txt(item.optString("address"),12,GRAY,false));
            String distance=criteria.distanceLabel(item);if(!distance.isEmpty())info.addView(app.txt(distance,12,RED,true));
            row.addView(info,app.fill());row.addView(app.action("navigation",name+" 길찾기",()->openDirections(item)));
            app.tappable(info,()->details(item));body.addView(row,MATCH,WRAP);renderActions(body,item);app.line(body);
        }
        if(end<matches.size()){
            TextView more=app.btn("조건에 맞는 업체 더 보기",false,()->{});
            more.setOnClickListener(view->{body.removeView(more);renderRecommendations(body,matches,end,criteria);});
            body.addView(more,MATCH,WRAP);
        }
    }

    private void openDirections(JSONObject place) {
        MeetingMap.open(app, place.optString("name"), place.optDouble("lat"), place.optDouble("lng"));
    }
}
