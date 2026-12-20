package kr.moimin.android;

import android.app.AlertDialog;
import android.content.Context;
import android.text.InputType;
import android.view.Gravity;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

import static kr.moimin.android.NativeUi.*;

/** Room-scoped server retrieval and optional grounded model answers. */
final class NativeRoomKnowledge {
    private static final int MAX_QUESTION=500;
    private final MainActivity app;
    private final NativeAccount.Session session;
    private final ExecutorService executor;
    private final String group,activity;
    private final BooleanSupplier active;
    private final Consumer<JSONObject> openSource;
    private final Runnable localSummary,expired;
    private AlertDialog dialog;
    private EditText question;
    private TextView retrieve,answer;
    private LinearLayout results;
    private ScrollView scroll;
    private Future<?> pending;
    private int generation;

    NativeRoomKnowledge(MainActivity app,NativeAccount.Session session,ExecutorService executor,
                        String group,String activity,BooleanSupplier active,Consumer<JSONObject> openSource,
                        Runnable localSummary,Runnable expired) {
        this.app=app;
        this.session=session;
        this.executor=executor;
        this.group=group;
        this.activity=activity;
        this.active=active;
        this.openSource=openSource;
        this.localSummary=localSummary;
        this.expired=expired;
    }

    void show() {
        app.dismissKeys();
        LinearLayout content=app.col();
        app.pad(content,18,12);
        content.setFocusableInTouchMode(true);
        content.addView(app.txt(activity.isEmpty()?"모임 전체 기록":"이 약속의 기록",13,TEAL,true),MATCH,WRAP);
        app.gap(content,5);
        content.addView(app.txt(activity.isEmpty()?"모임 전체 대화·공지·게시글과 약속에서 관련 내용을 찾아요."
            :"이 약속의 대화·공지·게시글과 일정에서 관련 내용을 찾아요.",13,GRAY,false),MATCH,WRAP);
        app.gap(content,12);
        question=app.input("어떤 내용이 궁금하세요?","",MAX_QUESTION);
        question.setContentDescription("방 기록 질문");
        question.setSingleLine(false);
        question.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE|InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        question.setMinLines(2);
        question.setMaxLines(4);
        question.setGravity(Gravity.TOP);
        content.addView(question,MATCH,WRAP);
        app.gap(content,6);
        LinearLayout suggestions=app.strip(content);
        for(String prompt:new String[]{"일정·장소?","준비할 일?","최근 공지?","8명 회식 장소·예산 추천"}) {
            suggestions.addView(app.chip(prompt,false,()->{if(question.isEnabled()){question.setText(prompt);question.setSelection(question.length());}}));
            app.gap(suggestions,6);
        }
        app.gap(content,12);
        LinearLayout actions=app.row();
        retrieve=app.btn("관련 기록 찾기",false,()->request("retrieve"));
        answer=app.btn("AI 답변 받기",true,()->request("answer"));
        retrieve.setTextSize(13);
        answer.setTextSize(13);
        actions.addView(retrieve,app.fill());
        app.gap(actions,8);
        actions.addView(answer,app.fill());
        content.addView(actions,MATCH,WRAP);
        app.gap(content,6);
        content.addView(app.txt("기록 찾기는 서버에서, AI 답변은 관련 기록 일부를 설정된 모델에 전달해요.",12,GRAY,false),MATCH,WRAP);
        content.addView(app.link("현재 대화 정리",GRAY,()->{dialog.dismiss();localSummary.run();}),MATCH,WRAP);
        app.gap(content,8);
        results=app.col();
        content.addView(results,MATCH,WRAP);
        scroll=new ScrollView(app);
        scroll.addView(content,MATCH,WRAP);
        dialog=new AlertDialog.Builder(app).setTitle("방 기록에 질문하기").setView(scroll).setNegativeButton("닫기",null).create();
        dialog.setOnDismissListener(ignored->{generation++;if(pending!=null)pending.cancel(true);pending=null;});
        dialog.show();
        if(dialog.getWindow()!=null)dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE|WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        content.requestFocus();
    }

    private boolean visible(int request) {
        return generation==request && dialog!=null && dialog.isShowing() && session==NativeAccount.current && !app.isDestroyed() && active.getAsBoolean();
    }

    private void setLoading(boolean loading) {
        question.setEnabled(!loading);
        retrieve.setEnabled(!loading);
        answer.setEnabled(!loading);
        retrieve.setAlpha(loading?.55f:1f);
        answer.setAlpha(loading?.55f:1f);
    }

    private void request(String mode) {
        if(!active.getAsBoolean()||!question.isEnabled())return;
        String query=question.getText().toString().trim();
        if(query.length()<2||query.length()>MAX_QUESTION){question.setError("질문을 2~500자로 입력해 주세요.");return;}
        InputMethodManager keyboard=(InputMethodManager)app.getSystemService(Context.INPUT_METHOD_SERVICE);
        if(keyboard!=null)keyboard.hideSoftInputFromWindow(question.getWindowToken(),0);
        question.clearFocus();
        int request=++generation;
        setLoading(true);
        results.removeAllViews();
        results.addView(NativeUi.loadingRow(app,"관련 기록을 찾고 있어요…"),MATCH,WRAP);
        try {
            pending=executor.submit(()->{
                try {
                    JSONObject body=new JSONObject().put("groupId",group).put("activityId",activity).put("question",query).put("mode",mode);
                    JSONObject data=session.roomKnowledge(body);
                    app.runOnUiThread(()->{if(visible(request)){pending=null;setLoading(false);draw(data,mode);}});
                }catch(Exception failure){
                    app.runOnUiThread(()->{if(visible(request)){pending=null;setLoading(false);showError(failure);}});
                }
            });
        }catch(RuntimeException failure){setLoading(false);showError(failure);}
    }

    private void showError(Exception error) {
        results.removeAllViews();
        int status=error instanceof NativeAccount.Failure?((NativeAccount.Failure)error).status:0;
        if(status==401){dialog.dismiss();expired.run();return;}
        String message=status==403?"이 방의 기록을 볼 권한이 없어요. 모임 참여 상태를 확인해 주세요."
            :status==429?"요청이 많아요. 잠시 후 다시 시도해 주세요."
            :status==400?"질문과 방 정보를 확인해 주세요."
            :"연결 상태를 확인한 뒤 다시 시도해 주세요.";
        results.addView(app.txt(message,14,RED,false),MATCH,WRAP);
    }

    private void draw(JSONObject response,String requestedMode) {
        results.removeAllViews();
        String mode=response.optString("mode");
        if(!"generated".equals(mode)&&!"retrieval".equals(mode)){
            showError(new IllegalStateException("Unexpected response"));return;
        }
        List<JSONObject> evidence=visibleSources(response.optJSONArray("evidence"));
        String text=response.optString("answer","").trim();
        boolean generated="generated".equals(mode)&&response.optBoolean("modelAvailable")&&!evidence.isEmpty()&&!text.isEmpty();
        boolean validGenerated=generated&&evidence.size()==response.optJSONArray("evidence").length();
        results.addView(app.txt(validGenerated?"AI 답변 · 기록 근거":"관련 기록 검색",16,INK,true),MATCH,WRAP);
        app.gap(results,8);
        if(validGenerated) {
            results.addView(app.txt(text,15,INK,false),MATCH,WRAP);
            app.gap(results,12);
        }else if("answer".equals(requestedMode)) {
            String reason=response.optString("reason");
            String status="SOURCE_CHANGED".equals(reason)?"기록이 변경되어 현재 검색된 근거를 보여줘요."
                :"MODEL_BUSY".equals(reason)?"AI 답변 요청이 많아요. 관련 기록을 먼저 확인해 주세요."
                :"INSUFFICIENT_MODEL_EVIDENCE".equals(reason)?"기록만으로 답을 확정하기 어려워요. 관련 기록을 확인해 주세요."
                :!response.optBoolean("modelAvailable")||"MODEL_NOT_CONFIGURED".equals(reason)?"AI 답변 모델 연결 전이에요. 관련 기록을 확인해 주세요."
                :"AI 답변을 받지 못했어요. 관련 기록을 먼저 확인해 주세요.";
            results.addView(app.txt(status,13,GRAY,false),MATCH,WRAP);
            app.gap(results,10);
        }
        if(evidence.isEmpty()) {
            results.addView(app.txt("질문에 맞는 기록을 찾지 못했어요. 다른 단어로 질문해 보세요.",14,GRAY,false),MATCH,WRAP);
        }else {
            results.addView(app.txt((validGenerated?"답변 근거 ":"관련 기록 ")+evidence.size()+"개",13,GRAY,true),MATCH,WRAP);
            app.gap(results,7);
            for(JSONObject source:evidence)drawSource(source);
        }
        scroll.post(()->{if(dialog.isShowing())scroll.smoothScrollTo(0,results.getTop());});
    }

    private List<JSONObject> visibleSources(JSONArray rows) {
        List<JSONObject> evidence=new ArrayList<>();
        for(JSONObject source:MainActivity.rows(rows)) {
            String id=source.optString("id");
            String kind=source.optString("kind");
            String relatedGroup=source.optString("groupId");
            String relatedActivity=source.optString("activityId");
            if(!group.equals(relatedGroup)||!id.matches("[a-zA-Z0-9_-]{1,128}")||source.optString("excerpt").trim().isEmpty())continue;
            if("appointment".equals(kind)) {
                if(!relatedActivity.matches("[a-zA-Z0-9_-]{1,128}")||!activity.isEmpty()&&!activity.equals(relatedActivity))continue;
            }else if(!kind.matches("message|notice|post|place|budget")||!activity.equals(relatedActivity))continue;
            evidence.add(source);
            if(evidence.size()==12)break;
        }
        return evidence;
    }

    private void drawSource(JSONObject source) {
        String kind=source.optString("kind");
        String type="appointment".equals(kind)?"약속":"notice".equals(kind)?"공지":"post".equals(kind)?"게시글":"place".equals(kind)?"장소 추천":"budget".equals(kind)?"비용·조건":"대화";
        LinearLayout card=app.col();
        app.pad(card,12,10);
        card.setBackground(app.border(WHITE,12));
        String label=source.optString("label").trim();
        int ref=source.optInt("ref",0);
        String caption=label.isEmpty()||label.equals(type)?type:type+" · "+label;
        if(ref>=1&&ref<=12)caption="근거 "+ref+" · "+caption;
        card.addView(app.txt(caption,13,TEAL,true),MATCH,WRAP);
        String date=source.optString("createdAt");
        if(!date.isEmpty())try {
            date=Instant.parse(date).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("M.d HH:mm"));
            card.addView(app.txt(date,12,GRAY,false),MATCH,WRAP);
        }catch(Exception invalid){ /* The source may not have a timestamp. */ }
        app.gap(card,6);
        card.addView(app.txt(source.optString("excerpt"),14,INK,false),MATCH,WRAP);
        app.gap(card,4);
        if(!"budget".equals(kind)){
            String link="appointment".equals(kind)?"약속 열기":"message".equals(kind)?"대화에서 보기":"place".equals(kind)?"장소 상세":"게시판에서 보기";
            card.addView(app.link(link,TEAL,()->{if(active.getAsBoolean()){dialog.dismiss();openSource.accept(source);}}),MATCH,WRAP);
        }
        results.addView(card,MATCH,WRAP);
        app.gap(results,8);
    }
}
