package kr.moimin.android;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.ArrayAdapter;
import android.widget.AdapterView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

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
    private final Supplier<JSONArray> summarySources;
    private final Function<String,String> speakerName;
    private final Supplier<JSONArray> members;
    private final Supplier<Set<String>> unreadSources;
    private final Consumer<String> addTask,draftNotice;
    private Dialog dialog;
    private EditText question;
    private TextView retrieve,answer,summarize,heading,returnToQuestion;
    private LinearLayout form,results;
    private ScrollView scroll;
    private Spinner purpose,range,author;
    private EditText firstDate,lastDate;
    private LinearLayout dateFields;
    private final List<String> authorIds=new ArrayList<>();
    private Future<?> pending;
    private int generation;

    NativeRoomKnowledge(MainActivity app,NativeAccount.Session session,ExecutorService executor,
                        String group,String activity,BooleanSupplier active,Consumer<JSONObject> openSource,
                        Runnable localSummary,Runnable expired,Supplier<JSONArray> summarySources,
                        Function<String,String> speakerName,Supplier<JSONArray> members,Supplier<Set<String>> unreadSources,
                        Consumer<String> addTask,Consumer<String> draftNotice) {
        this.app=app;
        this.session=session;
        this.executor=executor;
        this.group=group;
        this.activity=activity;
        this.active=active;
        this.openSource=openSource;
        this.localSummary=localSummary;
        this.expired=expired;
        this.summarySources=summarySources;
        this.speakerName=speakerName;
        this.members=members;this.unreadSources=unreadSources;this.addTask=addTask;this.draftNotice=draftNotice;
    }

    void show() {
        app.dismissKeys();
        dialog=new Dialog(app);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout root=app.col();
        root.setBackground(app.bg(PAPER,20));
        root.setClipToOutline(true);
        root.setFocusableInTouchMode(true);

        LinearLayout header=app.row();
        header.setBackgroundColor(WHITE);
        header.setPadding(app.dp(20),app.dp(8),app.dp(12),app.dp(8));
        LinearLayout headerText=app.col();
        heading=app.txt("방 기록에 질문하기",20,INK,true);
        if(Build.VERSION.SDK_INT>=28)heading.setAccessibilityHeading(true);
        headerText.addView(heading,MATCH,WRAP);
        app.gap(headerText,4);
        headerText.addView(app.txt(activity.isEmpty()?"모임 전체 기록":"이 약속의 기록",12,GRAY,false),MATCH,WRAP);
        header.addView(headerText,app.fill());
        app.gap(header,8);
        ImageView close=app.action("x","닫기",dialog::dismiss);
        app.pad(close,13,13);
        close.setBackground(app.bg(LIGHT,24));
        header.addView(close,app.dp(48),app.dp(48));
        root.addView(header,MATCH,WRAP);
        app.line(root);

        LinearLayout page=app.col();
        page.setPadding(app.dp(16),app.dp(16),app.dp(16),app.dp(24));
        form=app.col();
        page.addView(form,MATCH,WRAP);
        LinearLayout summaryCard=app.col();
        app.pad(summaryCard,14,14);
        summaryCard.setBackground(app.border(WHITE,12));
        summaryCard.addView(app.txt("요약 조건",16,INK,true),MATCH,WRAP);app.gap(summaryCard,8);
        purpose=summaryChoice(summaryCard,"요약 목적",new String[]{"핵심 내용","준비물·할 일","미정·질문","특정 멤버 대화"});
        range=summaryChoice(summaryCard,"요약 기간",new String[]{"현재 불러온 원문","오늘","최근 7일","날짜 직접 선택","입장 당시 안 읽은 대화"});
        ArrayList<String> names=new ArrayList<>();names.add("모든 멤버");authorIds.add("");
        for(JSONObject member:MainActivity.rows(members.get())){names.add(member.optString("name"));authorIds.add(member.optString("id"));}
        author=summaryChoice(summaryCard,"멤버 선택",names.toArray(new String[0]));
        dateFields=app.col();firstDate=app.input("시작일 YYYY-MM-DD",LocalDate.now(NativeChatQuery.SEOUL).minusDays(6).toString(),10);lastDate=app.input("종료일 YYYY-MM-DD",LocalDate.now(NativeChatQuery.SEOUL).toString(),10);
        dateFields.addView(firstDate,MATCH,WRAP);app.gap(dateFields,6);dateFields.addView(lastDate,MATCH,WRAP);dateFields.setVisibility(View.GONE);summaryCard.addView(dateFields,MATCH,WRAP);
        range.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){public void onItemSelected(AdapterView<?> parent,View view,int index,long id){dateFields.setVisibility(index==3?View.VISIBLE:View.GONE);}public void onNothingSelected(AdapterView<?> parent){dateFields.setVisibility(View.GONE);}});
        app.gap(summaryCard,8);
        summarize=app.btn("AI 대화 요약",true,this::requestSummary);
        app.withIcon(summarize,"sparkles",WHITE,17);
        summarize.setMinHeight(app.dp(48));
        summaryCard.addView(summarize,MATCH,WRAP);
        app.gap(summaryCard,8);
        summaryCard.addView(app.txt("현재 페이지에서 선택한 원문을 요약해요. 최대 80개·12,000자까지 AI에 전달해요.",12,GRAY,false),MATCH,WRAP);
        TextView originals=app.link("현재 대화 정리",GRAY,this::openOriginals);
        originals.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
        originals.setMinHeight(app.dp(48));
        summaryCard.addView(originals,MATCH,WRAP);
        form.addView(summaryCard,MATCH,WRAP);
        app.gap(form,20);

        TextView questionLabel=app.txt("직접 질문하기",17,INK,true);
        if(Build.VERSION.SDK_INT>=28)questionLabel.setAccessibilityHeading(true);
        form.addView(questionLabel,MATCH,WRAP);
        app.gap(form,8);
        form.addView(app.txt(activity.isEmpty()?"모임 대화·공지·게시글과 약속에서 관련 내용을 찾아요."
            :"이 약속의 대화·공지·게시글과 일정에서 관련 내용을 찾아요.",13,GRAY,false),MATCH,WRAP);
        app.gap(form,12);
        question=app.input("어떤 내용이 궁금하세요?","",MAX_QUESTION);
        question.setContentDescription("방 기록 질문");
        question.setSingleLine(false);
        question.setHorizontallyScrolling(false);
        question.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE|InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        question.setMinLines(2);
        question.setMaxLines(4);
        question.setGravity(Gravity.TOP);
        question.setBackground(app.border(WHITE,12));
        form.addView(question,MATCH,WRAP);
        app.gap(form,8);
        String[] prompts={"일정·장소?","준비할 일?","최근 공지?","8명 회식 장소·예산 추천"};
        for(int i=0;i<prompts.length;i+=2) {
            LinearLayout suggestions=app.row();
            for(int j=i;j<i+2;j++) {
                String prompt=prompts[j];
                TextView suggestion=app.chip(prompt,false,()->{if(question.isEnabled()){question.setText(prompt);question.setSelection(question.length());}});
                suggestion.setMinHeight(app.dp(48));
                app.pad(suggestion,8,8);
                suggestions.addView(suggestion,app.fill());
                if(j==i)app.gap(suggestions,8);
            }
            form.addView(suggestions,MATCH,WRAP);
            if(i==0)app.gap(form,8);
        }
        app.gap(form,16);
        LinearLayout actions=app.row();
        retrieve=app.btn("관련 기록 찾기",false,()->request("retrieve"));
        answer=app.btn("AI 답변 받기",true,()->request("answer"));
        retrieve.setTextSize(13);
        answer.setTextSize(13);
        retrieve.setMinHeight(app.dp(48));
        answer.setMinHeight(app.dp(48));
        app.pad(retrieve,8,10);
        app.pad(answer,8,10);
        actions.addView(retrieve,app.fill());
        app.gap(actions,8);
        actions.addView(answer,app.fill());
        form.addView(actions,MATCH,WRAP);
        app.gap(form,8);
        form.addView(app.txt("기록 찾기는 서버에서, AI 답변은 관련 기록 일부를 설정된 모델에 전달해요.",12,GRAY,false),MATCH,WRAP);

        results=app.col();
        results.setVisibility(View.GONE);
        page.addView(results,MATCH,WRAP);
        scroll=new ScrollView(app);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.addView(page,MATCH,WRAP);
        root.addView(scroll,app.rest());
        returnToQuestion=app.link("다른 질문하기",TEAL,this::showQuestionForm);
        returnToQuestion.setBackgroundColor(WHITE);
        returnToQuestion.setMinHeight(app.dp(56));
        returnToQuestion.setVisibility(View.GONE);
        root.addView(returnToQuestion,MATCH,WRAP);

        dialog.setContentView(root);
        dialog.setOnDismissListener(ignored->{generation++;if(pending!=null)pending.cancel(true);pending=null;});
        Window window=dialog.getWindow();
        if(window!=null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE|WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        }
        dialog.show();
        if(window!=null)app.sizeModalPanel(window,520,760);
        root.requestFocus();
    }

    private boolean visible(int request) {
        return generation==request && dialog!=null && dialog.isShowing() && session==NativeAccount.current && !app.isDestroyed() && active.getAsBoolean();
    }
    private Spinner summaryChoice(LinearLayout parent,String label,String[] values){
        parent.addView(app.txt(label,12,GRAY,false),MATCH,WRAP);Spinner spinner=new Spinner(app);spinner.setContentDescription(label);spinner.setAdapter(new ArrayAdapter<>(app,android.R.layout.simple_spinner_dropdown_item,values));parent.addView(spinner,MATCH,app.dp(48));return spinner;
    }

    private void setLoading(boolean loading) {
        question.setEnabled(!loading);
        retrieve.setEnabled(!loading);
        answer.setEnabled(!loading);
        summarize.setEnabled(!loading);
        retrieve.setAlpha(loading?.55f:1f);
        answer.setAlpha(loading?.55f:1f);
        summarize.setAlpha(loading?.55f:1f);
    }

    private void showQuestionForm() {
        heading.setText("방 기록에 질문하기");
        results.removeAllViews();
        results.setVisibility(View.GONE);
        returnToQuestion.setVisibility(View.GONE);
        form.setVisibility(View.VISIBLE);
        scroll.post(()->{if(dialog.isShowing())scroll.scrollTo(0,0);});
    }

    private void showResultPage(String title,boolean loading) {
        heading.setText(title);
        form.setVisibility(View.GONE);
        results.setVisibility(View.VISIBLE);
        results.removeAllViews();
        returnToQuestion.setVisibility(loading?View.GONE:View.VISIBLE);
        scroll.post(()->{if(dialog.isShowing())scroll.scrollTo(0,0);});
    }

    private void showLoading(String title,String message) {
        showResultPage(title,true);
        LinearLayout status=app.row();
        app.pad(status,14,16);
        status.setBackground(app.border(WHITE,12));
        status.addView(NativeUi.spinner(app,22));
        app.gap(status,12);
        TextView text=app.txt(message,14,GRAY,false);
        text.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.addView(text,app.fill());
        results.addView(status,MATCH,WRAP);
    }

    private void openOriginals() {
        if(active.getAsBoolean()){dialog.dismiss();localSummary.run();}
    }

    private void requestSummary() {
        if(!active.getAsBoolean()||!summarize.isEnabled())return;
        NativeChatSummary.Snapshot snapshot;
        String purposeValue=new String[]{"KEY_POINTS","PREPARATION","OPEN_QUESTIONS","PERSON"}[purpose.getSelectedItemPosition()];
        String scopeValue=new String[]{"latest","today","recent7","date","unread"}[range.getSelectedItemPosition()];
        String authorId=authorIds.get(author.getSelectedItemPosition());
        if(purposeValue.equals("PERSON")&&authorId.isEmpty()){app.toast("요약할 멤버를 선택해 주세요.");return;}
        try{
            LocalDate today=LocalDate.now(NativeChatQuery.SEOUL),first=null,last=today;
            if(scopeValue.equals("today"))first=today;
            if(scopeValue.equals("recent7"))first=today.minusDays(6);
            if(scopeValue.equals("date")){first=LocalDate.parse(firstDate.getText().toString());last=LocalDate.parse(lastDate.getText().toString());}
            NativeChatQuery dateScope=first==null?null:new NativeChatQuery("","",0,first,last);
            snapshot=NativeChatSummary.capture(session.id,group,activity,summarySources.get(),Instant.now(),purposeValue,scopeValue,authorId,dateScope==null?null:dateScope.from,dateScope==null?null:dateScope.to,scopeValue.equals("unread")?unreadSources.get():null);
        }catch(Exception invalid){app.toast("요약 조건과 날짜 범위를 확인해 주세요. 최대 90일까지 선택할 수 있어요.");return;}
        if(snapshot.sources.isEmpty()){showSummaryFallback("현재 불러온 대화에 요약할 원문이 없어요.");return;}
        app.dismissKeys();
        question.clearFocus();
        int request=++generation;
        setLoading(true);
        showLoading("AI 대화 요약","대화 원문을 AI로 요약하고 있어요…");
        try {
            pending=executor.submit(()->{
                try{
                    JSONObject output=session.chatSummary(snapshot);
                    app.runOnUiThread(()->{if(visible(request)){
                        pending=null;setLoading(false);
                        if(snapshot.matches(summarySources.get()))drawSummary(snapshot,output);
                        else showSummaryFallback("대화 원문이 변경됐어요. 다시 요약해 주세요.");
                    }});
                }catch(Exception failure){
                    app.runOnUiThread(()->{if(visible(request)){
                        pending=null;setLoading(false);summaryError(failure);
                    }});
                }
            });
        }catch(RuntimeException failure){setLoading(false);summaryError(failure);}
    }

    private void summaryError(Exception error) {
        int status=error instanceof NativeAccount.Failure?((NativeAccount.Failure)error).status:0;
        if(status==401||status==403){showError(error);return;}
        String reason=error instanceof NativeAccount.Failure&&((NativeAccount.Failure)error).isDailyAiLimit()?NativeAccount.DAILY_AI_LIMIT_MESSAGE
            :status==503?"생성형 AI 요약 모델이 아직 연결되지 않았어요."
            :status==429?"AI 요약 요청이 많아요. 잠시 후 다시 시도해 주세요."
            :status==409?"대화 원문이 변경됐어요. 다시 요약해 주세요."
            :status==413?"요약할 대화가 너무 많아요. 대화 범위를 확인해 주세요."
            :"AI 요약을 받지 못했어요. 다시 시도해 주세요.";
        showSummaryFallback(reason);
    }

    private void showSummaryFallback(String reason) {
        showResultPage("AI 대화 요약",false);
        results.addView(app.txt(reason,14,GRAY,false),MATCH,WRAP);
        app.gap(results,12);
        TextView originals=app.btn("현재 대화 정리 보기",false,this::openOriginals);
        originals.setMinHeight(app.dp(48));
        results.addView(originals,MATCH,WRAP);
    }

    private void drawSummary(NativeChatSummary.Snapshot snapshot,JSONObject output) {
        showResultPage("AI 대화 요약 · 원문 근거",false);
        results.addView(app.txt(output.optString("title"),17,INK,true),MATCH,WRAP);
        app.gap(results,6);
        results.addView(app.txt("요청 시점 대화 원문 "+snapshot.sources.size()+"개를 정리했어요.",12,GRAY,false),MATCH,WRAP);
        app.gap(results,4);
        results.addView(app.txt("항목 아래 원문 번호를 누르면 해당 대화로 이동해요.",12,GRAY,false),MATCH,WRAP);
        app.gap(results,16);
        Map<String,Integer> sourceNumbers=new LinkedHashMap<>();
        StringBuilder notice=new StringBuilder(output.optString("title"));
        for(JSONObject section:MainActivity.rows(output.optJSONArray("sections"))) {
            LinearLayout card=app.col();
            app.pad(card,12,12);
            card.setBackground(app.border(WHITE,12));
            TextView sectionHeading=app.txt(section.optString("heading"),15,TEAL,true);
            if(Build.VERSION.SDK_INT>=28)sectionHeading.setAccessibilityHeading(true);
            card.addView(sectionHeading,MATCH,WRAP);
            notice.append("\n\n").append(section.optString("heading"));
            boolean first=true;
            for(JSONObject item:MainActivity.rows(section.optJSONArray("items"))) {
                if(!first){app.gap(card,10);app.line(card);}
                app.gap(card,10);
                first=false;
                String speaker=item.optString("speakerId");
                String text=(speaker.isEmpty()?"":speakerName.apply(speaker)+" · ")+item.optString("text");
                card.addView(app.txt(text,15,INK,false),MATCH,WRAP);
                notice.append("\n- ").append(text);
                if(addTask!=null&&(section.optString("kind").equals("PREPARATION")||section.optString("kind").equals("OPEN_QUESTIONS"))){
                    card.addView(app.link("할 일로 등록",TEAL,()->{if(active.getAsBoolean()&&snapshot.matches(summarySources.get())){dialog.dismiss();addTask.accept(item.optString("text"));}}),MATCH,WRAP);
                }
                app.gap(card,8);
                JSONArray refs=item.optJSONArray("sourceIds");
                int columns=app.getResources().getConfiguration().screenWidthDp>=360
                    &&app.getResources().getConfiguration().fontScale<=1.3f?2:1;
                LinearLayout links=null;
                for(int i=0;i<refs.length();i++) {
                    String id=refs.optString(i);JSONObject source=snapshot.sources.get(id);
                    int number=sourceNumbers.computeIfAbsent(id,ignored->sourceNumbers.size()+1);
                    String label="원문 "+number+" · "+speakerName.apply(source.optString("authorId"));
                    if(i%columns==0){
                        if(i>0)app.gap(card,8);
                        links=app.row();card.addView(links,MATCH,WRAP);
                    }else app.gap(links,8);
                    TextView link=app.txt(label,12,TEAL,true);
                    link.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
                    link.setMinHeight(app.dp(48));
                    link.setMinWidth(app.dp(48));
                    link.setBackground(app.bg(LIGHT,8));
                    app.pad(link,10,6);
                    link.setContentDescription(label+" 대화로 이동");
                    app.tappable(link,()->openSummarySource(snapshot,id));
                    links.addView(link,app.fill());
                }
                if(columns==2&&refs.length()%2==1){app.gap(links,8);links.addView(new View(app),app.fill());}
            }
            results.addView(card,MATCH,WRAP);app.gap(results,12);
        }
        if(draftNotice!=null)results.addView(app.btn("공지 초안으로 사용",false,()->{if(active.getAsBoolean()&&snapshot.matches(summarySources.get())){dialog.dismiss();draftNotice.accept(notice.toString());}}),MATCH,WRAP);
    }

    private void openSummarySource(NativeChatSummary.Snapshot snapshot,String id) {
        if(!active.getAsBoolean())return;
        if(!snapshot.matches(summarySources.get())){showSummaryFallback("대화 원문이 변경됐어요. 다시 요약해 주세요.");return;}
        JSONObject source=new JSONObject();
        try{source.put("id",id).put("kind","message").put("groupId",group).put("activityId",activity);}
        catch(Exception invalid){return;}
        dialog.dismiss();openSource.accept(source);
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
        boolean askingAi="answer".equals(mode);
        showLoading(askingAi?"AI 답변":"관련 기록 검색",askingAi?"관련 기록을 찾아 AI 답변을 만들고 있어요…":"관련 기록을 찾고 있어요…");
        try {
            pending=executor.submit(()->{
                try {
                    JSONObject body=new JSONObject().put("groupId",group).put("activityId",activity).put("question",query).put("mode",mode);
                    JSONObject data=session.roomKnowledge(body);
                    app.runOnUiThread(()->{if(visible(request)){pending=null;setLoading(false);draw(data,mode,query);}});
                }catch(Exception failure){
                    app.runOnUiThread(()->{if(visible(request)){pending=null;setLoading(false);showError(failure);}});
                }
            });
        }catch(RuntimeException failure){setLoading(false);showError(failure);}
    }

    private void showError(Exception error) {
        int status=error instanceof NativeAccount.Failure?((NativeAccount.Failure)error).status:0;
        if(status==401){dialog.dismiss();expired.run();return;}
        showResultPage("기록 조회",false);
        String message=status==403?"이 방의 기록을 볼 권한이 없어요. 모임 참여 상태를 확인해 주세요."
            :status==429?"요청이 많아요. 잠시 후 다시 시도해 주세요."
            :status==400?"질문과 방 정보를 확인해 주세요."
            :"연결 상태를 확인한 뒤 다시 시도해 주세요.";
        results.addView(app.txt(message,14,RED,false),MATCH,WRAP);
    }

    private void draw(JSONObject response,String requestedMode,String query) {
        String mode=response.optString("mode");
        if(!"generated".equals(mode)&&!"retrieval".equals(mode)){
            showError(new IllegalStateException("Unexpected response"));return;
        }
        List<JSONObject> evidence=visibleSources(response.optJSONArray("evidence"));
        String text=response.optString("answer","").trim();
        boolean generated="generated".equals(mode)&&response.optBoolean("modelAvailable")&&!evidence.isEmpty()&&!text.isEmpty();
        boolean validGenerated=generated&&evidence.size()==response.optJSONArray("evidence").length();
        showResultPage(validGenerated?"AI 답변 · 기록 근거":"관련 기록 검색",false);
        LinearLayout questionCard=app.col();
        app.pad(questionCard,12,12);
        questionCard.setBackground(app.bg(LIGHT,12));
        questionCard.addView(app.txt("질문",12,GRAY,true),MATCH,WRAP);
        app.gap(questionCard,6);
        questionCard.addView(app.txt(query,15,INK,true),MATCH,WRAP);
        results.addView(questionCard,MATCH,WRAP);
        app.gap(results,16);
        if(validGenerated) {
            LinearLayout answerCard=app.col();
            app.pad(answerCard,14,14);
            answerCard.setBackground(app.border(WHITE,12));
            answerCard.addView(app.txt(text,15,INK,false),MATCH,WRAP);
            results.addView(answerCard,MATCH,WRAP);
            app.gap(results,20);
        }else if("answer".equals(requestedMode)) {
            String reason=response.optString("reason");
            String status="SOURCE_CHANGED".equals(reason)?"기록이 변경되어 현재 검색된 근거를 보여줘요."
                :"DAILY_AI_LIMIT".equals(reason)?NativeAccount.DAILY_AI_LIMIT_MESSAGE+" 관련 기록을 확인해 주세요."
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
            TextView sourcesHeading=app.txt((validGenerated?"답변 근거 ":"관련 기록 ")+evidence.size()+"개",15,INK,true);
            if(Build.VERSION.SDK_INT>=28)sourcesHeading.setAccessibilityHeading(true);
            results.addView(sourcesHeading,MATCH,WRAP);
            app.gap(results,10);
            for(JSONObject source:evidence)drawSource(source);
        }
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
        app.pad(card,12,12);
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
            LinearLayout sourceAction=app.row();
            sourceAction.addView(app.txt(link,12,TEAL,true),app.fill());
            sourceAction.addView(app.icon("chevronright",16,TEAL));
            card.addView(sourceAction,MATCH,WRAP);
            card.setMinimumHeight(app.dp(48));
            app.tappable(card,()->{if(active.getAsBoolean()){dialog.dismiss();openSource.accept(source);}});
        }
        results.addView(card,MATCH,WRAP);
        app.gap(results,8);
    }
}
