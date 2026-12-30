package kr.moimin.android;

import android.app.AlertDialog;
import android.text.InputType;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONObject;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

final class NativeSupport {
    private static final String BASE="/api/support";
    private static final String[] TABS={"문의", "신고 결과", "받은 조치"};
    private static final DateTimeFormatter DATE=DateTimeFormatter.ofPattern("M월 d일 HH:mm",Locale.KOREA)
        .withZone(ZoneId.of("Asia/Seoul"));
    private final MainActivity app;
    private final NativeAccount.Session session;
    private final Executor io;
    private LinearLayout page, sections, content;
    private JSONObject overview;
    private int selected;
    private boolean loading, reloadPending;

    NativeSupport(MainActivity app,NativeAccount.Session session,Executor io) {
        this.app=app; this.session=session; this.io=io;
    }

    void show(String initial) {
        selected="reports".equals(initial)?1:0;
        page=app.scroll(app.screen("고객지원",true));
        app.header.addView(app.action("refreshcw","고객지원 새로고침",this::refresh));
        app.gap(page,12);
        sections=app.row();page.addView(sections,MATCH_PARENT,WRAP_CONTENT);
        app.gap(page,10);app.line(page);
        content=app.col();page.addView(content,MATCH_PARENT,WRAP_CONTENT);
        tabs();page.post(this::refresh);
    }

    void refresh() {
        if(!active())return;
        if(loading){reloadPending=true;return;}
        load("");
    }

    private void tabs() {
        sections.removeAllViews();
        for(int i=0;i<TABS.length;i++) {
            final int index=i;
            if(i>0)app.gap(sections,6);
            TextView item=app.chip(TABS[i],i==selected,()->{selected=index;tabs();render();});
            item.setMinHeight(app.dp(44));item.setSelected(i==selected);
            sections.addView(item,app.fill());
        }
    }

    private boolean active() {
        return !app.isDestroyed()&&!app.isFinishing()&&NativeAccount.current==session&&page!=null&&page.isAttachedToWindow();
    }

    private void load(String cursor) {
        if(loading)return;
        loading=true;
        final View progress=NativeUi.loadingRow(app,"고객지원 내역을 불러오는 중…");
        if(overview==null)content.removeAllViews();
        content.addView(progress,MATCH_PARENT,WRAP_CONTENT);
        run(()->session.supportOverview(cursor),result->{
            loading=false;
            if(!cursor.isEmpty()&&overview!=null) {
                org.json.JSONArray tickets=overview.optJSONArray("tickets");
                if(tickets!=null)for(JSONObject ticket:MainActivity.rows(result.optJSONArray("tickets")))tickets.put(ticket);
                MainActivity.put(overview,"nextCursor",nullable(result,"nextCursor"));
            } else overview=result;
            render();
            drainRefresh();
        },error->{
            loading=false;
            content.removeView(progress);
            if(overview==null)content.addView(app.btn("다시 불러오기",false,this::refresh),MATCH_PARENT,WRAP_CONTENT);
            app.toast(errorText(error));
            drainRefresh();
        });
    }

    private void drainRefresh(){if(reloadPending){reloadPending=false;refresh();}}

    private void render() {
        content.removeAllViews();
        if(overview==null){if(!loading)content.addView(app.btn("다시 불러오기",false,this::refresh),MATCH_PARENT,WRAP_CONTENT);return;}
        final String key=selected==0?"tickets":selected==1?"reports":"actions";
        if(selected==0) {
            int unread=overview.optInt("unreadCount");
            app.section(content,unread>0?"확인할 소식 "+unread+"건":"내 문의와 이의제기",null,null);
            content.addView(app.btn("문의하기",true,()->form("INQUIRY","")),MATCH_PARENT,WRAP_CONTENT);
        } else app.section(content,selected==1?"내가 접수한 신고":"내 계정과 콘텐츠에 적용된 조치",null,null);
        boolean empty=true;
        for(JSONObject item:MainActivity.rows(overview.optJSONArray(key))) {
            empty=false;
            String title=selected==0?item.optString("title"):selected==1?reportLabel(item.optString("kind"))+" 신고":actionLabel(item.optString("kind"));
            String state=selected==0?ticketStatus(item):selected==1?reportStatus(item):actionStatus(item);
            boolean unread=selected==0?!nullable(item,"answeredAt").isEmpty()&&nullable(item,"userReadAt").isEmpty():item.optBoolean("unread");
            String metadata=(unread?"새 소식 · ":"")+state+" · "+date(item,"createdAt");
            if(selected==0)app.option(content,"messagecircle",title,metadata,()->ticket(item));
            else {
                boolean report=selected==1;
                app.option(content,report?"flag":"shield",title,metadata,()->outcome(item,report));
            }
            app.line(content);
        }
        if(empty) {
            app.gap(content,16);
            content.addView(app.txt(selected==0?"접수한 문의가 없어요.":selected==1?"접수한 신고가 없어요.":"받은 이용 조치가 없어요.",14,NativeUi.GRAY,false));
        }
        String cursor=nullable(overview,"nextCursor");
        if(selected==0&&!cursor.isEmpty())content.addView(app.btn("이전 내역 더 보기",false,()->load(cursor)),MATCH_PARENT,WRAP_CONTENT);
    }

    private void ticket(JSONObject item) {
        String reply=nullable(item,"reply");
        String id=item.optString("id");
        LinearLayout body=dialogBody();
        addDetail(body,ticketStatus(item),date(item,"createdAt"));
        addDetail(body,"보낸 내용",item.optString("body"));
        if(!reply.isEmpty())addDetail(body,"운영팀 답변 · "+date(item,"answeredAt"),reply);
        AlertDialog dialog=details(item.optString("title"),body).show();
        if(!reply.isEmpty()&&nullable(item,"userReadAt").isEmpty()&&caseId(id)) {
            boolean[] acknowledged={false};
            dialog.setOnDismissListener(value->{if(acknowledged[0])refresh();});
            run(()->(JSONObject)session.request(BASE+"/"+id+"/read",new JSONObject()),ignored->{
                acknowledged[0]=true;if(!dialog.isShowing())refresh();
            },error->app.toast(errorText(error)));
        }
    }

    private void outcome(JSONObject item,boolean report) {
        String id=item.optString("id");
        if(!caseId(id))return;
        String label=report?reportLabel(item.optString("kind"))+" 신고":actionLabel(item.optString("kind"));
        LinearLayout body=dialogBody();
        addDetail(body,report?reportStatus(item):actionStatus(item),item.optString("groupName"));
        addDetail(body,report?"접수 시각":"적용 시각",date(item,"createdAt"));
        if(report) {
            addDetail(body,"신고 사유",item.optString("reason"));
            addDetail(body,"처리 시각",date(item,"reviewedAt"));
        } else {
            addDetail(body,"제한 만료",date(item,"expiresAt"));
            addDetail(body,"복원 시각",date(item,"restoredAt"));
        }
        String kind=report?"REPORT_APPEAL":"ACTION_APPEAL";
        boolean eligible=report?!"OPEN".equals(item.optString("status")):item.optBoolean("active");
        AlertDialog.Builder dialog=details(label,body);
        if(!nullable(item,"appealId").isEmpty())addDetail(body,"이의제기 접수됨","문의 탭에서 답변을 확인할 수 있어요.");
        else if(eligible)dialog.setNeutralButton("이의제기",(value,which)->form(kind,id));
        AlertDialog visible=dialog.show();
        if(item.optBoolean("unread")) {
            JSONObject input=new JSONObject();MainActivity.put(input,"kind",report?"REPORT":"ACTION");MainActivity.put(input,"id",id);
            if(!nullable(item,"revision").isEmpty())MainActivity.put(input,"revision",item.optString("revision"));
            boolean[] acknowledged={false};
            visible.setOnDismissListener(value->{if(acknowledged[0])refresh();});
            run(()->(JSONObject)session.request(BASE+"/outcome-read",input),ignored->{
                acknowledged[0]=true;if(!visible.isShowing())refresh();
            },error->app.toast(errorText(error)));
        }
    }

    private LinearLayout dialogBody(){LinearLayout body=app.col();app.pad(body,20,10);return body;}
    private ScrollView dialogScroll(LinearLayout body){ScrollView scroll=new ScrollView(app);scroll.addView(body);return scroll;}
    private AlertDialog.Builder details(String title,LinearLayout body) {
        return NativeDialogs.builder(app).setTitle(title).setView(dialogScroll(body)).setPositiveButton("닫기",null);
    }
    private void addDetail(LinearLayout body,String heading,String value) {
        if(value.isEmpty())return;
        body.addView(app.txt(heading,13,NativeUi.GRAY,true));
        app.gap(body,4);body.addView(app.txt(value,15,NativeUi.INK,false));app.gap(body,14);
    }

    private void form(String kind,String source) {
        boolean inquiry="INQUIRY".equals(kind);
        LinearLayout fields=dialogBody();
        String initial=inquiry?"":"REPORT_APPEAL".equals(kind)?"신고 처리 이의제기":"이용 조치 이의제기";
        EditText title=app.input("문의 제목",initial,80);
        title.setContentDescription("문의 제목");
        EditText body=app.input(inquiry?"문의 내용":"이의제기 사유","",2000);
        body.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE|InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        body.setContentDescription(inquiry?"문의 내용":"이의제기 사유");
        body.setMinLines(4);body.setMaxLines(9);
        fields.addView(title,MATCH_PARENT,WRAP_CONTENT);app.gap(fields,10);
        fields.addView(body,MATCH_PARENT,WRAP_CONTENT);app.gap(fields,8);
        fields.addView(app.txt("비밀번호나 인증번호는 적지 마세요.",13,NativeUi.GRAY,false));
        String requestId=UUID.randomUUID().toString();
        AlertDialog dialog=NativeDialogs.builder(app).setTitle(inquiry?"문의하기":"이의제기")
            .setView(dialogScroll(fields)).setNegativeButton("취소",null).setPositiveButton("접수하기",null).show();
        View send=dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        send.setOnClickListener(button->{
            String subject=title.getText().toString().trim(), reason=body.getText().toString().trim();
            if(subject.isEmpty()){title.setError("제목을 입력해 주세요.");return;}
            if(reason.isEmpty()){body.setError("내용을 입력해 주세요.");return;}
            JSONObject input=new JSONObject();
            MainActivity.put(input,"title",subject);MainActivity.put(input,"body",reason);
            MainActivity.put(input,"requestId",requestId);MainActivity.put(input,"kind",kind);
            if(!source.isEmpty())MainActivity.put(input,"REPORT_APPEAL".equals(kind)?"reportId":"actionId",source);
            send.setEnabled(false);
            run(()->(JSONObject)session.request(BASE,input),result->{
                dialog.dismiss();selected=0;tabs();refresh();app.toast(inquiry?"문의를 접수했어요.":"이의제기를 접수했어요.");
            },error->{send.setEnabled(true);app.toast(errorText(error));});
        });
    }

    private interface Work {JSONObject run()throws Exception;}
    private void run(Work work, Consumer<JSONObject> success, Consumer<Exception> failure) {
        io.execute(()->{
            try { JSONObject result=work.run();app.runOnUiThread(()->{if(active())success.accept(result);}); }
            catch(Exception error){app.runOnUiThread(()->{if(active())failure.accept(error);});}
        });
    }
    private static boolean caseId(String id){return id.matches("[a-fA-F0-9-]{36}");}
    private static String nullable(JSONObject item,String key){return item.isNull(key)?"":item.optString(key);}
    private static String date(JSONObject item,String key){
        try{return DATE.format(Instant.parse(nullable(item,key)));}catch(DateTimeException invalid){return "";}
    }
    private static String errorText(Exception failure) {
        if(failure instanceof NativeAccount.Failure) {
            int status=((NativeAccount.Failure)failure).status;
            if(status==401)return "로그인 상태를 다시 확인해 주세요.";
            if(status==409)return "이미 접수했거나 처리 상태가 바뀌었어요. 내역을 다시 확인해 주세요.";
            if(status==429)return "요청이 많아요. 잠시 후 다시 시도해 주세요.";
            if(status==400)return "입력한 내용과 대상의 처리 상태를 확인해 주세요.";
        }
        return "고객지원 서버에 연결하지 못했어요. 다시 시도해 주세요.";
    }
    private static String ticketStatus(JSONObject item){return "ANSWERED".equals(item.optString("status"))?"답변 완료":"접수";}
    private static String reportStatus(JSONObject item){
        String status=item.optString("status");return "RESOLVED".equals(status)?"검토 완료":"DISMISSED".equals(status)?"조치 없이 종료":"검토 중";
    }
    private static String actionStatus(JSONObject item){return item.optBoolean("active")?"적용 중":!nullable(item,"restoredAt").isEmpty()?"복원됨":"기간 만료";}
    private static String reportLabel(String kind) {
        switch(kind){case "POST":return "게시글";case "MESSAGE":return "대화";case "COMMENT":return "댓글";case "MEDIA":return "첨부";default:return "콘텐츠";}
    }
    private static String actionLabel(String kind) {
        switch(kind){case "RESTRICT_ACCOUNT":return "계정 이용 제한";case "HIDE_GROUP":return "모임 공개 숨김";default:return "콘텐츠 숨김";}
    }
}
