package kr.moimin.android;

import android.app.AlertDialog;
import android.content.Context;
import android.text.InputType;
import android.view.Gravity;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.CheckBox;
import android.widget.RatingBar;
import android.net.Uri;
import org.json.JSONArray;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONObject;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.function.Consumer;
import static kr.moimin.android.NativeUi.*;

/** Authenticated recommendations over the same scoped evidence as room Q&A. */
final class NativeVenueKnowledge {
    private final MainActivity app;
    private final NativeAccount.Session account;
    private final ExecutorService io;
    private Runnable openPhotoReview;
    NativeVenueKnowledge(MainActivity app,NativeAccount.Session account,ExecutorService io) {
        this.app=app;this.account=account;this.io=io;
    }
    boolean active(){return account!=null&&account==NativeAccount.current&&!app.isDestroyed()&&!app.isFinishing();}
    private JSONObject object(Object... values){JSONObject body=new JSONObject();for(int i=0;i<values.length;i+=2)MainActivity.put(body,(String)values[i],values[i+1]);return body;}
    private interface Request { JSONObject run() throws Exception; }
    private void run(Request request,Consumer<JSONObject> success,Runnable failure){
        io.execute(()->{try{JSONObject data=request.run();app.runOnUiThread(()->{if(active())success.accept(data);});}
            catch(Exception error){app.runOnUiThread(()->{if(active())failure.run();});}});
    }
    void preference(String action,String placeId){
        if(!active())return;
        run(()->(JSONObject)account.request("/api/rag/preferences",object("action",action,"placeId",placeId)),data->{},()->{});
    }
    void visit(String id){
        if(!active())return;
        NativeDialogs.builder(app).setTitle("방문 기록")
            .setMessage("추천 활용을 켠 경우 직접 방문한 장소를 오늘의 개인 방문 기록으로 저장할 수 있어요.")
            .setItems(new String[]{"오늘 방문 기록하기","오늘 방문 기록 지우기","추천 활용 설정"},(dialog,index)->{
                if(index==2){settings();return;}
                run(()->(JSONObject)account.request("/api/rag/preferences",object("action",index==0?"VISIT":"UNVISIT","placeId",id)),
                    data->app.toast(data.optBoolean("enabled")?(index==0?"방문 기록을 저장했어요.":"방문 기록을 지웠어요."):"추천 활용을 먼저 켜 주세요."),()->app.toast("방문 기록을 처리하지 못했어요."));
            }).setNegativeButton("닫기",null).show();
    }
    void settings(){
        if(!active()){app.toast("계정으로 로그인해 주세요.");return;}
        LinearLayout page=app.col();app.pad(page,20,12);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("개인 추천 활용 설정").setView(page).setNegativeButton("닫기",null).show();
        page.addView(NativeUi.loadingRow(app,"설정을 불러오는 중…"),MATCH,WRAP);
        run(account::venuePreferences,data->{if(!dialog.isShowing())return;page.removeAllViews();boolean enabled=data.optBoolean("enabled");
            page.addView(app.txt("지역·업종 검색 횟수와 내가 직접 기록한 방문을 내 추천에 활용해요. 모임 밖의 이용 기록은 다른 회원에게 공개되지 않아요.",14,GRAY,false),MATCH,WRAP);
            app.gap(page,12);page.addView(app.btn(enabled?"추천 활용 끄기":"추천 활용 켜기",true,()->{
                dialog.dismiss();run(()->(JSONObject)account.request("/api/rag/preferences",object("action","SET_TRACKING","enabled",!enabled)),result->settings(),()->app.toast("설정을 저장하지 못했어요."));
            }),MATCH,WRAP);
            app.gap(page,8);page.addView(app.btn("개인 추천 기록 지우기",false,()->NativeDialogs.builder(app).setTitle("개인 추천 기록 삭제")
                .setMessage("서버의 추천용 저장·검색·방문 기록을 삭제할까요?").setNegativeButton("취소",null).setPositiveButton("삭제",(d,i)->{
                    dialog.dismiss();run(()->(JSONObject)account.request("/api/rag/preferences",object("action","CLEAR")),result->settings(),()->app.toast("삭제하지 못했어요."));}).show()),MATCH,WRAP);
            if(data.optJSONArray("publicRatingPlaceIds")!=null&&data.optJSONArray("publicRatingPlaceIds").length()>0){
                app.gap(page,12);page.addView(app.txt("공개 별점 공유 철회",13,INK,true),MATCH,WRAP);
                for(int i=0;i<data.optJSONArray("publicRatingPlaceIds").length();i++){
                    String id=data.optJSONArray("publicRatingPlaceIds").optString(i);JSONObject place=app.find("places",id);
                    page.addView(app.btn((place!=null?place.optString("name"):id)+" · 철회",false,()->{
                        dialog.dismiss();run(()->(JSONObject)account.request("/api/rag/preferences",object("action","WITHDRAW_PUBLIC_RATING","placeId",id)),result->settings(),()->app.toast("공개 평가를 철회하지 못했어요."));
                    }),MATCH,WRAP);
                }
            }
        },()->{if(dialog.isShowing()){page.removeAllViews();page.addView(app.txt("설정을 불러오지 못했어요.",14,RED,false));}});
    }
    void show(String initial,String kind,String group,String activity,PlaceRecommendation.Criteria initialCriteria,Consumer<String> choose){
        if(!active()){app.toast("계정으로 로그인해 주세요.");return;}
        app.dismissKeys();LinearLayout page=app.col();app.pad(page,18,8);
        page.addView(app.txt(group.isEmpty()?"내 후기·공개 평가와 이용 기록 기반":"이 모임의 후기·정산 기록과 공개 평가 기반",13,TEAL,true),MATCH,WRAP);
        app.gap(page,8);EditText query=app.input("예: 부산에서 8명 회식, 고기, 1인당 4만원",initial,500);
        query.setSingleLine(false);query.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);query.setMinLines(2);query.setMaxLines(4);query.setGravity(Gravity.TOP);page.addView(query,MATCH,WRAP);
        NativePlaceDistance distance=new NativePlaceDistance(app);distance.inherit(initialCriteria);app.gap(page,8);
        LinearLayout results=app.col();TextView button=app.btn("조건별 장소·예상 비용 추천",true,()->{});
        int[] generation={0};distance.addControls(page,()->{generation[0]++;button.setEnabled(true);query.setEnabled(true);results.removeAllViews();});
        app.gap(page,10);page.addView(button,MATCH,WRAP);
        if(group.isEmpty())page.addView(app.link("개인 추천 활용 설정",GRAY,this::settings),MATCH,WRAP);
        app.gap(page,10);page.addView(results,MATCH,WRAP);
        ScrollView scroll=new ScrollView(app);scroll.addView(page,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("후기 기반 장소 추천").setView(scroll).setNegativeButton("닫기",null).show();
        if(dialog.getWindow()!=null)dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE|WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        button.setOnClickListener(view->{
            String question=query.getText().toString().trim();if(question.isEmpty()){query.setError("원하는 장소나 상황을 입력해 주세요.");return;}
            PlaceRecommendation.Criteria criteria=distance.apply(app.placeCriteria(question,kind));
            if(!criteria.issue.isEmpty()||criteria.needsOrigin()){query.setError(criteria.issue.isEmpty()?"거리 기준을 선택해 주세요.":criteria.issue);return;}
            JSONObject body=object("question",question,"groupId",group,"activityId",activity,"kind",kind,"limit",8,"mode","answer");
            if(criteria.hasOrigin())MainActivity.put(body,"origin",object("lat",criteria.originLat,"lng",criteria.originLng));
            if(criteria.radiusKm>0)MainActivity.put(body,"radiusMeters",(int)Math.round(criteria.radiusKm*1000));
            int token=++generation[0];button.setEnabled(false);
            InputMethodManager keyboard=(InputMethodManager)app.getSystemService(Context.INPUT_METHOD_SERVICE);
            if(keyboard!=null)keyboard.hideSoftInputFromWindow(query.getWindowToken(),0);query.clearFocus();query.setEnabled(false);
            results.removeAllViews();results.addView(NativeUi.loadingRow(app,"기록을 비교하고 AI 설명을 만들고 있어요…"),MATCH,WRAP);
            run(()->account.venueRecommendation(body),data->{
                if(!dialog.isShowing()||token!=generation[0])return;button.setEnabled(true);query.setEnabled(true);results.removeAllViews();
                JSONObject normalized=data.optJSONObject("criteria");if(normalized!=null&&normalized.optJSONArray("issues")!=null&&normalized.optJSONArray("issues").length()>0){
                    for(int i=0;i<normalized.optJSONArray("issues").length();i++)results.addView(app.txt(normalized.optJSONArray("issues").optString(i),14,RED,false));return;}
                if(group.isEmpty()&&normalized!=null)recordSearch(normalized);
                results.addView(app.txt(data.optString("note"),12,GRAY,false),MATCH,WRAP);app.gap(results,8);
                showAnswer(results,data);
                for(JSONObject budget:MainActivity.rows(data.optJSONArray("budget"))){
                    JSONObject total=budget.optJSONObject("total");if(total==null)continue;
                    results.addView(app.txt(budget.optString("label")+" · "+budget.optInt("people")+"명 예상 "+money(total.optLong("low"))+"~"+money(total.optLong("high")),14,INK,true),MATCH,WRAP);
                    results.addView(app.txt(budget.optString("source")+" · "+budget.optString("description"),12,GRAY,false),MATCH,WRAP);app.gap(results,8);
                }
                if(MainActivity.rows(data.optJSONArray("candidates")).isEmpty())results.addView(app.txt("조건에 맞는 등록 장소가 없어요. 지역·업종을 확인하거나 카카오 업체 검색을 이용해 보세요.",14,GRAY,false));
                for(JSONObject candidate:MainActivity.rows(data.optJSONArray("candidates"))){
                    JSONObject place=candidate.optJSONObject("place");if(place==null)continue;String id=place.optString("id");
                    LinearLayout card=app.col();app.pad(card,12,12);card.setBackground(app.border(WHITE,12));
                    card.addView(app.txt(place.optString("name"),17,INK,true),MATCH,WRAP);
                    card.addView(app.txt(place.optString("area")+" · "+app.placeLabel(place),12,GRAY,false),MATCH,WRAP);
                    app.gap(card,6);card.addView(app.txt("추천 점수 "+candidate.optString("score")+"/100 · 근거 비중 "+candidate.optString("coverage")+"%",13,TEAL,true),MATCH,WRAP);
                    for(JSONObject evidence:MainActivity.rows(candidate.optJSONArray("evidence")))card.addView(app.txt(evidence.optString("label"),13,GRAY,false),MATCH,WRAP);
                    JSONObject budget=candidate.optJSONObject("budget");if(budget!=null&&budget.optJSONObject("perPerson")!=null){JSONObject range=budget.optJSONObject("perPerson");
                        app.gap(card,6);card.addView(app.txt("1인 예상 "+money(range.optLong("low"))+"~"+money(range.optLong("high"))+" · "+budget.optString("source"),13,INK,true),MATCH,WRAP);
                        card.addView(app.txt(budget.optString("description"),12,GRAY,false),MATCH,WRAP);}
                    if(candidate.optJSONArray("unknowns")!=null&&candidate.optJSONArray("unknowns").length()>0){StringBuilder needs=new StringBuilder("확인 필요 · ");for(int i=0;i<candidate.optJSONArray("unknowns").length();i++){if(i>0)needs.append(", ");needs.append(candidate.optJSONArray("unknowns").optString(i));}card.addView(app.txt(needs.toString(),12,GRAY,false),MATCH,WRAP);}
                    if(!id.isEmpty()&&(choose!=null||app.find("places",id)!=null)){app.gap(card,8);card.addView(app.btn(choose!=null?"이 장소 사용":"장소 상세",true,()->{dialog.dismiss();if(choose!=null)choose.accept(id);else app.go("place:"+id);}),MATCH,WRAP);}
                    results.addView(card,MATCH,WRAP);app.gap(results,8);
                }
                scroll.post(()->{if(dialog.isShowing())scroll.smoothScrollTo(0,results.getTop());});
            },()->{if(dialog.isShowing()&&token==generation[0]){button.setEnabled(true);query.setEnabled(true);results.removeAllViews();results.addView(app.txt("추천 근거를 불러오지 못했어요. 다시 시도해 주세요.",14,RED,false));}});
        });
    }
    private void showAnswer(LinearLayout results,JSONObject data){
        JSONObject ai=data.optJSONObject("ai");
        boolean modelAvailable=ai!=null&&Boolean.TRUE.equals(ai.opt("modelAvailable"));
        String reason=ai==null?"MODEL_NOT_CONFIGURED":ai.optString("reason");
        if(ai!=null&&"generated".equals(ai.optString("mode"))&&modelAvailable){
            if(validAnswer(data,ai)){
                LinearLayout card=app.col();app.pad(card,12,12);card.setBackground(app.border(WHITE,12));
                card.addView(app.txt("AI 추천 설명",14,TEAL,true),MATCH,WRAP);app.gap(card,6);
                card.addView(app.txt(ai.optString("answer"),15,INK,false),MATCH,WRAP);app.gap(card,8);
                card.addView(app.txt("AI가 참고한 근거",12,GRAY,true),MATCH,WRAP);
                for(JSONObject ref:MainActivity.rows(ai.optJSONArray("references"))){
                    String kind="place".equals(ref.optString("kind"))?"장소 후보":"예상 비용";
                    card.addView(app.txt("근거 "+ref.optInt("ref")+" · "+kind+" · "+ref.optString("label"),12,GRAY,false),MATCH,WRAP);
                }
                results.addView(card,MATCH,WRAP);app.gap(results,8);return;
            }
            reason="INVALID_MODEL_RESULT";
        }
        String message=venueAnswerStatus(reason,modelAvailable);
        if(!message.isEmpty()){results.addView(app.txt(message,12,GRAY,false),MATCH,WRAP);app.gap(results,8);}
    }
    private static String venueAnswerStatus(String reason,boolean modelAvailable){
        if("INSUFFICIENT_EVIDENCE".equals(reason))return "";
        if(!modelAvailable||"MODEL_NOT_CONFIGURED".equals(reason))return "AI 모델 연결 전이에요. 확인된 기록과 예상 비용을 보여드려요.";
        if("DAILY_AI_LIMIT".equals(reason))return NativeAccount.DAILY_AI_LIMIT_MESSAGE+" 확인된 기록과 예상 비용을 먼저 보여드려요.";
        if("MODEL_BUSY".equals(reason))return "지금은 AI 설명을 만들기 어려워요. 확인된 기록과 예상 비용을 먼저 보여드려요.";
        if("SOURCE_CHANGED".equals(reason))return "추천 근거가 바뀌었어요. 최신 기록을 보여드려요.";
        if("INSUFFICIENT_MODEL_EVIDENCE".equals(reason))return "AI 설명에 사용할 근거가 부족해요. 아래 기록을 확인해 주세요.";
        return "AI 설명을 만들지 못했어요. 확인된 기록을 보여드려요.";
    }
    /** Only show generated explanations whose citations resolve to the server result already in view. */
    private static boolean validAnswer(JSONObject data,JSONObject ai){
        Object value=ai.opt("answer");JSONArray refs=ai.optJSONArray("references");
        if(!(value instanceof String)||((String)value).trim().isEmpty()||((String)value).length()>300||containsControls((String)value,true)
                ||refs==null||refs.length()==0||refs.length()>5)return false;
        Set<String> places=new HashSet<>(),budgets=new HashSet<>();
        for(JSONObject candidate:MainActivity.rows(data.optJSONArray("candidates"))){JSONObject place=candidate.optJSONObject("place");if(place!=null&&!place.optString("id").isEmpty())places.add(place.optString("id"));}
        for(JSONObject budget:MainActivity.rows(data.optJSONArray("budget")))if(budget.optJSONObject("total")!=null&&!budget.optString("category").isEmpty())budgets.add(budget.optString("category"));
        Set<Integer> seen=new HashSet<>();
        for(int i=0;i<refs.length();i++){
            JSONObject ref=refs.optJSONObject(i);if(ref==null)return false;
            Object n=ref.opt("ref"),label=ref.opt("label");int number=ref.optInt("ref",0);
            if(!(n instanceof Number)||((Number)n).doubleValue()!=number||number<1||number>10||!seen.add(number)
                    ||!(label instanceof String)||((String)label).trim().isEmpty()||((String)label).length()>200||containsControls((String)label,false))return false;
            String kind=ref.optString("kind");
            if("place".equals(kind)){if(!places.contains(ref.optString("placeId")))return false;}
            else if("budget".equals(kind)){if(!budgets.contains(ref.optString("category")))return false;}
            else return false;
        }
        return true;
    }
    private static boolean containsControls(String value,boolean allowWhitespace){
        for(int i=0;i<value.length();i++){char c=value.charAt(i);if((c<32||c==127)&&!(allowWhitespace&&(c=='\t'||c=='\n'||c=='\r')))return true;}
        return false;
    }
    void assessment(String group,String activity,String id,String title,Runnable photoReview){
        openPhotoReview=photoReview;assessment(group,activity,id,title);
    }
    void assessment(String group,String activity,String id,String title){
        if(!active())return;
        JSONObject scope=object("groupId",group,"activityId",activity,"placeId",id);
        String path="/api/rag/assessment?groupId="+Uri.encode(group)+"&activityId="+Uri.encode(activity)+"&placeId="+Uri.encode(id);
        LinearLayout page=app.col();app.pad(page,18,10);ScrollView scroll=new ScrollView(app);scroll.addView(page,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle(title+" · 후기·메뉴").setView(scroll).setNegativeButton("닫기",null).show();
        page.addView(NativeUi.loadingRow(app,"평가를 불러오는 중…"),MATCH,WRAP);
        Consumer<JSONObject> draw=data->{
            if(!dialog.isShowing())return;page.removeAllViews();JSONObject summary=data.optJSONObject("summary");
            java.util.List<JSONObject> boardReviews=MainActivity.rows(data.optJSONArray("boardReviews"));
            String emptyAssessment=boardReviews.isEmpty()?(activity.isEmpty()?"등록된 모임 평가가 없어요.":"이 약속에 등록된 평가가 없어요."):"별도로 등록된 이용 평가가 없어요.";
            page.addView(app.txt(summary!=null&&summary.optInt("reviewCount")>0?(activity.isEmpty()?"모임 별점 ":"이 약속 별점 ")+summary.optString("averageRating")+" · "+summary.optInt("reviewCount")+"명":emptyAssessment,15,INK,true),MATCH,WRAP);
            for(JSONObject review:MainActivity.rows(data.optJSONArray("reviews"))){app.gap(page,6);page.addView(app.txt(review.optInt("rating")+"점 · "+review.optString("note"),14,GRAY,false),MATCH,WRAP);}
            if(!boardReviews.isEmpty()){
                app.gap(page,14);page.addView(app.txt("게시판 장소 후기",15,INK,true),MATCH,WRAP);
                for(JSONObject post:boardReviews){
                    app.gap(page,8);String photos=post.optInt("photoCount")>0?" · 사진 "+post.optInt("photoCount")+"장":"";
                    page.addView(app.txt("★ "+post.optInt("rating")+" · "+post.optString("title")+photos,14,INK,true),MATCH,WRAP);
                    page.addView(app.limit(app.txt(post.optString("excerpt"),13,GRAY,false),3),MATCH,WRAP);
                }
            }
            if(openPhotoReview!=null&&data.optBoolean("canReview")){
                app.gap(page,8);page.addView(app.btn("사진·별점 후기 쓰기",true,()->{dialog.dismiss();openPhotoReview.run();}),MATCH,WRAP);
            }
            JSONObject own=data.optJSONObject("ownReview");
            if(data.optBoolean("canReview")){
                app.gap(page,14);page.addView(app.txt("내 이용 후기",15,INK,true));
                RatingBar stars=new RatingBar(app);stars.setNumStars(5);stars.setStepSize(1);stars.setRating(own==null?0:own.optInt("rating"));page.addView(stars,WRAP,WRAP);
                EditText note=app.input("이용 후기",own==null?"":own.optString("note"),2000);note.setSingleLine(false);note.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);note.setMinLines(2);note.setMaxLines(5);note.setGravity(Gravity.TOP);page.addView(note,MATCH,WRAP);
                CheckBox recommended=new CheckBox(app);recommended.setText("다른 모임원에게 추천");recommended.setChecked(own!=null&&own.optBoolean("recommended"));page.addView(recommended,MATCH,WRAP);
                String[] purposeCodes={"TEAM_DINNER","CLIENT_MEETING","FAMILY","FRIENDS","DATE","SOLO","GROUP_TRIP"},purposeLabels={"회식","접대·미팅","가족","친구","데이트","혼자","단체 여행"};
                String[] tagCodes={"QUIET","PARKING","CHILD_FRIENDLY","LOW_WALK","RETURN_VISIT","GROUP_FRIENDLY"},tagLabels={"대화하기 조용함","주차 편함","아이 동반","이동 부담 적음","재방문 의향","단체 이용"};
                boolean[] purposes=chosen(own==null?null:own.optJSONArray("purposes"),purposeCodes),tags=chosen(own==null?null:own.optJSONArray("experienceTags"),tagCodes);
                multiChoice(page,"이용 목적 선택",purposeLabels,purposes);app.gap(page,6);
                multiChoice(page,"이용 경험 선택",tagLabels,tags);app.gap(page,8);
                page.addView(app.btn("모임 후기 저장",true,()->{
                    if(stars.getRating()<1){app.toast("별점을 선택해 주세요.");return;}
                    JSONObject input=object("rating",(int)stars.getRating(),"note",note.getText().toString(),"recommended",recommended.isChecked(),"purposes",selected(purposeCodes,purposes),"experienceTags",selected(tagCodes,tags),"expectedRevision",own==null?0:own.optInt("revision"));
                    assessmentChange(dialog,object("action","SAVE_FEEDBACK","scope",scope,"input",input),group,activity,id,title);
                }),MATCH,WRAP);
                if(own!=null&&!own.has("withdrawnAt")){
                    app.gap(page,6);page.addView(app.btn("내 후기 삭제",false,()->NativeDialogs.builder(app).setTitle("내 후기 삭제").setMessage("작성한 평가와 공개 동의를 삭제할까요?").setNegativeButton("취소",null).setPositiveButton("삭제",(d,i)->assessmentChange(dialog,object("action","WITHDRAW_FEEDBACK","scope",scope,"expectedRevision",own.optInt("revision")),group,activity,id,title)).show()),MATCH,WRAP);
                    if(data.optBoolean("canPublishPublicRating")){
                        boolean published=data.optBoolean("ownPublicRating");app.gap(page,6);page.addView(app.btn(published?"공개 별점 공유 철회":"별점만 공개 추천에 반영",false,()->NativeDialogs.builder(app).setTitle(published?"공개 별점 철회":"공개 별점 동의").setMessage("3명 이상이 동의한 별점 평균과 평가자 수만 공개 추천에 활용해요.").setNegativeButton("취소",null).setPositiveButton(published?"철회":"동의",(d,i)->assessmentChange(dialog,object("action",published?"WITHDRAW_PUBLIC_RATING":"PUBLISH_PUBLIC_RATING","scope",scope,"expectedRevision",own.optInt("revision")),group,activity,id,title)).show()),MATCH,WRAP);
                    }
                }
            }
            app.gap(page,16);page.addView(app.txt("메뉴·이용 가격",15,INK,true));
            for(JSONObject menu:MainActivity.rows(data.optJSONArray("menus"))){
                app.gap(page,8);page.addView(app.txt(menu.optString("name")+" · "+menu.optString("priceText")+" · "+menu.optString("checkedOn"),13,GRAY,false),MATCH,WRAP);
                if(data.optBoolean("canMenuEdit")&&account.id.equals(menu.optString("authorId")))page.addView(app.link("수정 · 삭제",TEAL,()->menuForm(dialog,scope,group,activity,id,title,menu)),MATCH,WRAP);
            }
            if(data.optBoolean("canMenuEdit")){app.gap(page,8);page.addView(app.btn("확인한 메뉴·가격 등록",false,()->menuForm(dialog,scope,group,activity,id,title,null)),MATCH,WRAP);}
            if(openPhotoReview==null)page.addView(app.txt("사진과 별점을 함께 쓰는 후기는 모임 게시판에서 작성할 수 있어요.",12,GRAY,false),MATCH,WRAP);
        };
        run(()->account.venueAssessment(path),draw,()->{if(dialog.isShowing()){page.removeAllViews();page.addView(app.txt("후기를 조회할 수 없어요. 모임·장소 상태를 확인해 주세요.",14,RED,false));}});
    }
    private void menuForm(AlertDialog parent,JSONObject scope,String group,String activity,String id,String title,JSONObject menu){
        LinearLayout page=app.col();app.pad(page,18,10);EditText name=app.input("메뉴 이름",menu==null?"":menu.optString("name"),100),price=app.input("가격 (예: 1인당 35,000원)",menu==null?"":menu.optString("priceText"),80),note=app.input("가격 참고 사항",menu==null?"":menu.optString("note"),600);
        for(EditText field:new EditText[]{name,price,note}){page.addView(field,MATCH,WRAP);app.gap(page,8);}
        EditText date=app.input("확인일 YYYY-MM-DD",menu==null?java.time.LocalDate.now(java.time.ZoneId.of("Asia/Seoul")).toString():menu.optString("checkedOn"),10);page.addView(date,MATCH,WRAP);
        AlertDialog form=NativeDialogs.builder(app).setTitle("메뉴·가격").setView(page).setNegativeButton("취소",null).setPositiveButton("저장",null).create();
        if(menu!=null)form.setButton(AlertDialog.BUTTON_NEUTRAL,"삭제",(d,i)->assessmentChange(parent,object("action","WITHDRAW_MENU","scope",scope,"menuId",menu.optString("id"),"expectedRevision",menu.optInt("revision")),group,activity,id,title));form.show();
        form.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{if(name.getText().toString().trim().isEmpty()){name.setError("메뉴명을 입력해 주세요.");return;}
            String checked=date.getText().toString().trim();try{if(!checked.equals(java.time.LocalDate.parse(checked).toString())||java.time.LocalDate.parse(checked).isAfter(java.time.LocalDate.now(java.time.ZoneId.of("Asia/Seoul"))))throw new Exception();}catch(Exception invalid){date.setError("확인한 날짜를 입력해 주세요.");return;}
            JSONObject input=object("name",name.getText().toString(),"priceText",price.getText().toString(),"note",note.getText().toString(),"checkedOn",checked,"expectedRevision",menu==null?0:menu.optInt("revision"));if(menu!=null)MainActivity.put(input,"id",menu.optString("id"));form.dismiss();assessmentChange(parent,object("action","SAVE_MENU","scope",scope,"input",input),group,activity,id,title);
        });
    }
    private void assessmentChange(AlertDialog dialog,JSONObject body,String group,String activity,String id,String title){
        if(!dialog.isShowing())return;dialog.dismiss();run(()->(JSONObject)account.request("/api/rag/assessment",body),data->assessment(group,activity,id,title),()->{app.toast("평가를 저장하지 못했어요. 최신 정보와 권한을 확인해 주세요.");assessment(group,activity,id,title);});
    }
    private void multiChoice(LinearLayout page,String title,String[] labels,boolean[] values){
        TextView button=app.btn(choiceLabel(title,labels,values),false,()->{});
        button.setOnClickListener(v->{boolean[] draft=values.clone();NativeDialogs.builder(app).setTitle(title)
            .setMultiChoiceItems(labels,draft,(dialog,index,checked)->draft[index]=checked).setNegativeButton("취소",null)
            .setPositiveButton("확인",(dialog,index)->{System.arraycopy(draft,0,values,0,values.length);button.setText(choiceLabel(title,labels,values));}).show();});
        page.addView(button,MATCH,WRAP);
    }
    private static String choiceLabel(String title,String[] labels,boolean[] values){
        StringBuilder chosen=new StringBuilder();for(int i=0;i<values.length;i++)if(values[i]){if(chosen.length()>0)chosen.append(", ");chosen.append(labels[i]);}
        return chosen.length()==0?title:chosen.toString();
    }
    private static boolean[] chosen(JSONArray current,String[] codes){boolean[] values=new boolean[codes.length];if(current!=null)for(int i=0;i<codes.length;i++)for(int j=0;j<current.length();j++)if(codes[i].equals(current.optString(j)))values[i]=true;return values;}
    private static JSONArray selected(String[] codes,boolean[] values){JSONArray result=new JSONArray();for(int i=0;i<codes.length;i++)if(values[i])result.put(codes[i]);return result;}
    private void recordSearch(JSONObject criteria){
        String region=criteria.optString("region"), category="ALL", cuisine="ALL";
        if(criteria.optJSONArray("kinds")!=null&&criteria.optJSONArray("kinds").length()==1)category=criteria.optJSONArray("kinds").optString(0,"ALL");
        if(criteria.optJSONArray("cuisines")!=null&&criteria.optJSONArray("cuisines").length()==1){
            String value=criteria.optJSONArray("cuisines").optString(0);
            if(value.matches("PORK|BEEF|MEAT|FISH|KOREAN|CHINESE|JAPANESE|WESTERN|CHICKEN|VEGETARIAN|OTHER"))cuisine=value;
        }
        JSONObject body=object("action","SEARCH","region",region,"category",category,"cuisine",cuisine);
        run(()->account.venuePreferences().optBoolean("enabled")?(JSONObject)account.request("/api/rag/preferences",body):new JSONObject(),data->{},()->{});
    }
    private static String money(long value){return String.format(java.util.Locale.KOREA,"%,d원",value);}
}
