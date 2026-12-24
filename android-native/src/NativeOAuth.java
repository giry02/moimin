package kr.moimin.android;

import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.View;
import android.widget.CheckBox;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URL;
import java.util.concurrent.Callable;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

import static kr.moimin.android.NativeUi.*;

final class NativeOAuth {
    static final String RETURN_URI = "moimin-auth://return";
    private static final String[] PROVIDERS = {"KAKAO","NAVER","GOOGLE","APPLE"};
    private static final String[] LABELS = {"카카오","네이버","구글","애플"};
    private static final String[] HOSTS = {"kauth.kakao.com","nid.naver.com","accounts.google.com","appleid.apple.com"};
    private final MainActivity app;
    private final String origin;
    private final Executor io;
    private final Consumer<NativeAccount.Session> complete;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private String challenge = "";
    private NativeAccount.Session linkSession;
    private int linkProvider = -1;
    private boolean checking;
    private AlertDialog enrollment, pending, registration;
    private LinearLayout linkEntries;
    private LinearLayout linkStartActions;
    private TextView resumeAction, linkResumeAction, linkCancelAction;

    private static final class LinkStatus {
        final JSONArray linked, available;
        LinkStatus(JSONArray linked, JSONArray available) {
            this.linked = linked;
            this.available = available;
        }
    }

    NativeOAuth(MainActivity app, String origin, Executor io, Consumer<NativeAccount.Session> complete) {
        this.app = app;
        this.origin = origin;
        this.io = io;
        this.complete = complete;
    }

    void render(LinearLayout parent) {
        LinearLayout entries = app.col();
        parent.addView(entries, MATCH, WRAP);
        loadMethods(entries);
    }

    void signup() {
        if(checking||NativeAccount.current!=null)return;
        checking=true;
        showPending("회원가입 방법 확인 중…");
        request(()->NativeAccount.signupMethods(origin),methods->{
            checking=false;hidePending();
            if(NativeAccount.current!=null)return;
            LinearLayout form=app.col();app.pad(form,20,10);
            String signupGuide=methods.length()==0
                    ?"가입 약관과 인증 서비스 설정이 완료되면 회원가입할 수 있어요."
                    :"가입 방법을 선택해 주세요.";
            form.addView(app.txt(signupGuide,14,GRAY,false),MATCH,WRAP);
            AlertDialog dialog=NativeDialogs.builder(app).setTitle("회원가입").setView(form).setPositiveButton("닫기",null).create();
            for(int i=0;i<PROVIDERS.length;i++){
                final int selected=i;boolean available=MainActivity.has(methods,PROVIDERS[i]);
                app.gap(form,8);
                TextView option=app.btn(LABELS[i]+"로 회원가입"+(available?"":" · 준비 중"),false,()->{dialog.dismiss();begin(selected,true);});
                option.setEnabled(available);form.addView(option,MATCH,WRAP);
            }
            boolean emailReady=MainActivity.has(methods,"EMAIL");
            app.gap(form,8);
            TextView email=app.btn("이메일로 회원가입"+(emailReady?"":" · 준비 중"),true,()->{dialog.dismiss();loadEmailSignup();});
            email.setEnabled(emailReady);form.addView(email,MATCH,WRAP);
            dialog.show();
        },error->{checking=false;hidePending();app.toast("가입 방법을 확인하지 못했어요. 연결 후 다시 시도해 주세요.");});
    }

    private void loadEmailSignup(){
        if(checking||NativeAccount.current!=null)return;
        checking=true;showPending("가입 약관을 불러오는 중…");
        request(()->NativeAccount.oauthPolicies(origin),policy->{
            checking=false;hidePending();
            if(!"PUBLISHED".equals(policy.optString("status"))){app.toast("가입 약관이 아직 게시되지 않았어요.");return;}
            try{emailSignupForm(policy);}catch(Exception invalid){app.toast("가입 약관을 불러오지 못했어요.");}
        },error->{checking=false;hidePending();app.toast("가입 약관을 확인하지 못했어요.");});
    }

    private void emailSignupForm(JSONObject policy)throws Exception{
        JSONObject terms=document(policy,"terms"),collection=document(policy,"collection"),marketing=document(policy,"marketing");
        int age=policy.getInt("minimumAge");
        LinearLayout form=app.col();app.pad(form,20,10);
        EditText name=app.input("활동 이름","",40),email=app.input("이메일","",254),password=app.input("비밀번호 (10자 이상)","",128),confirm=app.input("비밀번호 확인","",128);
        email.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);email.setAutofillHints(View.AUTOFILL_HINT_EMAIL_ADDRESS);
        for(EditText field:new EditText[]{password,confirm}){field.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);field.setAutofillHints("newPassword");field.setSaveEnabled(false);}
        for(EditText field:new EditText[]{name,email,password,confirm}){form.addView(field,MATCH,WRAP);app.gap(form,8);}
        CheckBox oldEnough=new CheckBox(app);oldEnough.setText("만 "+age+"세 이상이에요");form.addView(oldEnough,MATCH,WRAP);
        CheckBox termsApproved=policyRow(form,terms),collectionApproved=policyRow(form,collection),marketingApproved=policyRow(form,marketing);
        form.addView(app.link("개인정보 처리방침 보기",GRAY,()->showDocument(documentOrEmpty(policy,"privacy"))),MATCH,WRAP);
        TextView notice=app.txt("이메일에 전송된 6자리 인증번호를 확인해 주세요.",13,GRAY,false);form.addView(notice,MATCH,WRAP);
        View progress=loadingRow(app,"인증번호 보내는 중…");progress.setVisibility(View.GONE);form.addView(progress,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("이메일 회원가입").setView(form).setPositiveButton("인증번호 받기",null).setNegativeButton("취소",null).create();
        registration=dialog;dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String display=name.getText().toString().trim(),address=email.getText().toString().trim(),pass=password.getText().toString();
            if(display.isEmpty()){name.setError("활동 이름을 입력해 주세요.");return;}
            if(!android.util.Patterns.EMAIL_ADDRESS.matcher(address).matches()){email.setError("이메일을 확인해 주세요.");return;}
            if(pass.length()<10){password.setError("비밀번호는 10자 이상이에요.");return;}
            if(!pass.contentEquals(confirm.getText())){confirm.setError("비밀번호가 서로 달라요.");return;}
            if(!oldEnough.isChecked()||!termsApproved.isChecked()||!collectionApproved.isChecked()){notice.setText("필수 약관과 나이를 확인해 주세요.");return;}
            try{
                JSONObject consent=consentPayload(terms,collection,marketing,age,marketingApproved.isChecked());
                runRegistration(dialog,notice,progress,()->NativeAccount.beginEmailSignup(origin,address,display,pass,consent),key->{
                    password.setText("");confirm.setText("");dialog.dismiss();emailCodeForm(address,key);
                });
            }catch(Exception invalid){notice.setText("약관 정보가 잘못됐어요. 다시 가입을 시작해 주세요.");}
        });
    }

    private void emailCodeForm(String email,String challenge){
        LinearLayout form=app.col();app.pad(form,20,10);
        TextView notice=app.txt(email+"의 받은편지함에서 6자리 인증번호를 확인해 주세요.",14,GRAY,false);form.addView(notice,MATCH,WRAP);app.gap(form,10);
        EditText code=app.input("이메일 인증번호 6자리","",6);code.setInputType(InputType.TYPE_CLASS_NUMBER);code.setSaveEnabled(false);form.addView(code,MATCH,WRAP);
        View progress=loadingRow(app,"인증 확인 중…");progress.setVisibility(View.GONE);form.addView(progress,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("이메일 인증").setView(form).setPositiveButton("가입 완료",null).setNegativeButton("취소",null).setNeutralButton("다시 받기",null).create();
        registration=dialog;dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String entered=code.getText().toString();if(!entered.matches("[0-9]{6}")){code.setError("인증번호 6자리를 입력해 주세요.");return;}
            runRegistration(dialog,notice,progress,()->NativeAccount.verifyEmailSignup(origin,email,challenge,entered),session->{code.setText("");dialog.dismiss();finish(session);});
        });
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v->runRegistration(dialog,notice,progress,()->{
            NativeAccount.resendEmailSignup(origin,email,challenge);return true;
        },ignored->{code.setText("");notice.setText("새 인증번호를 보냈어요. 최신 번호를 확인해 주세요.");}));
    }

    private <T> void runRegistration(AlertDialog dialog,TextView notice,View progress,Callable<T> work,Consumer<T> done){
        for(int which:new int[]{AlertDialog.BUTTON_POSITIVE,AlertDialog.BUTTON_NEGATIVE,AlertDialog.BUTTON_NEUTRAL}){
            Button button=dialog.getButton(which);if(button!=null)button.setEnabled(false);
        }
        dialog.setCancelable(false);progress.setVisibility(View.VISIBLE);
        View focus=dialog.getCurrentFocus();if(focus!=null)((android.view.inputmethod.InputMethodManager)app.getSystemService(android.content.Context.INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(focus.getWindowToken(),0);
        request(work,result->{if(dialog.isShowing()) {registrationReady(dialog,progress);done.accept(result);}},error->{
            if(!dialog.isShowing())return;registrationReady(dialog,progress);
            int status=error instanceof NativeAccount.Failure?((NativeAccount.Failure)error).status:0;
            notice.setText(status==410?"인증번호가 만료됐어요. 가입을 다시 시작해 주세요.":status==400?"입력 내용이나 인증번호를 확인해 주세요.":status==412?"약관이 변경됐어요. 가입을 다시 시작해 주세요.":status==429?"요청이 많아요. 잠시 후 다시 시도해 주세요.":status==503?"가입 또는 메일 인증 서비스가 아직 연결되지 않았어요.":"서버에 연결하지 못했어요. 다시 시도해 주세요.");
        });
    }

    private void registrationReady(AlertDialog dialog,View progress){
        progress.setVisibility(View.GONE);dialog.setCancelable(true);
        for(int which:new int[]{AlertDialog.BUTTON_POSITIVE,AlertDialog.BUTTON_NEGATIVE,AlertDialog.BUTTON_NEUTRAL}){
            Button button=dialog.getButton(which);if(button!=null)button.setEnabled(true);
        }
    }

    private void loadMethods(LinearLayout entries) {
        entries.removeAllViews();
        entries.addView(loadingRow(app, "로그인 방법 확인 중…"), MATCH, WRAP);
        request(() -> NativeAccount.oauthMethods(origin), methods -> {
            if (!entries.isAttachedToWindow()) return;
            entries.removeAllViews();
            for (int index = 0; index < PROVIDERS.length; index++) {
                final int selected = index;
                if (!MainActivity.has(methods, PROVIDERS[index])) continue;
                app.gap(entries, 7);
                entries.addView(app.btn(LABELS[index] + "로 로그인", false, () -> begin(selected)), MATCH, WRAP);
            }
            if (entries.getChildCount() == 0) {
                methodNotice(entries, "현재 연결된 소셜 로그인 서비스가 없어요.");
            }
            addResumeAction(entries);
        }, error -> {
            if (!entries.isAttachedToWindow()) return;
            entries.removeAllViews();
            methodNotice(entries, "소셜 로그인 방법을 불러오지 못했어요. 연결을 확인해 주세요.");
            addResumeAction(entries);
        });
    }

    private void methodNotice(LinearLayout entries, String message) {
        TextView notice = app.txt(message, 14, GRAY, false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        app.pad(notice, 0, 8);
        entries.addView(notice, MATCH, WRAP);
        entries.addView(app.link("소셜 로그인 다시 확인", GRAY, () -> loadMethods(entries)), MATCH, WRAP);
    }

    private void addResumeAction(LinearLayout entries) {
        TextView resume = app.link("소셜 로그인 결과 확인", GRAY, () -> check(true));
        entries.addView(resume, MATCH, WRAP);
        resumeAction = resume;
        updateFlowActions();
    }

    void renderLinkedMethods(LinearLayout parent, NativeAccount.Session session) {
        linkEntries = app.col();
        parent.addView(linkEntries, MATCH, WRAP);
        loadLinkStatus(linkEntries, session);
    }

    private void loadLinkStatus(LinearLayout entries, NativeAccount.Session session) {
        entries.removeAllViews();
        entries.addView(loadingRow(app, "소셜 연결 상태 확인 중…"), MATCH, WRAP);
        request(() -> {
            JSONArray linked = session.linkedOAuthMethods();
            JSONArray available = linked.length() == 0 && "EMAIL".equals(session.provider)
                    ? NativeAccount.oauthMethods(origin) : new JSONArray();
            return new LinkStatus(linked, available);
        }, status -> {
            if (!entries.isAttachedToWindow() || session != NativeAccount.current) return;
            entries.removeAllViews();
            linkStartActions = null;
            if (!"EMAIL".equals(session.provider)) {
                linkNotice(entries, "현재 " + providerLabel(session.provider) + " 계정으로 로그인되어 있어요.");
            } else if (status.linked.length() > 0) {
                if (linkSession == session) clear();
                String label = providerLabel(status.linked.optString(0));
                linkNotice(entries, label + " 계정 연결 완료");
                linkNotice(entries, label + "로 로그인하면 지금 사용 중인 계정으로 들어갈 수 있어요.");
            } else {
                linkStartActions = app.col();
                for (int i = 0; i < PROVIDERS.length; i++) {
                    if ("APPLE".equals(PROVIDERS[i]) || !MainActivity.has(status.available, PROVIDERS[i])) continue;
                    final int index = i;
                    if (linkStartActions.getChildCount() > 0) app.gap(linkStartActions, 8);
                    linkStartActions.addView(app.btn(LABELS[i] + " 계정 연결", false,
                            () -> promptSocialLink(index, session)), MATCH, WRAP);
                }
                if (linkStartActions.getChildCount() > 0) {
                    linkNotice(entries, "현재 이메일 계정에 소셜 계정 하나를 연결해 로그인할 수 있어요.");
                    entries.addView(linkStartActions, MATCH, WRAP);
                } else {
                    linkStartActions = null;
                    linkNotice(entries, "소셜 로그인 연결을 준비 중이에요.");
                    entries.addView(app.link("연결 상태 다시 확인", GRAY, () -> loadLinkStatus(entries, session)), MATCH, WRAP);
                }
            }
            addLinkActions(entries);
        }, error -> {
            if (!entries.isAttachedToWindow() || session != NativeAccount.current) return;
            entries.removeAllViews();
            linkStartActions = null;
            linkNotice(entries, "소셜 연결 상태를 불러오지 못했어요.");
            entries.addView(app.link("연결 상태 다시 확인", GRAY, () -> loadLinkStatus(entries, session)), MATCH, WRAP);
            addLinkActions(entries);
        });
    }

    private static String providerLabel(String provider) {
        for (int i = 0; i < PROVIDERS.length; i++) if (PROVIDERS[i].equals(provider)) return LABELS[i];
        return "소셜";
    }

    private String pendingLinkLabel() {
        return linkProvider >= 0 ? LABELS[linkProvider] : "소셜";
    }

    private void linkNotice(LinearLayout entries, String message) {
        TextView notice = app.txt(message, 14, GRAY, false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        app.pad(notice, 0, 8);
        entries.addView(notice, MATCH, WRAP);
    }

    private void addLinkActions(LinearLayout entries) {
        linkResumeAction = app.link("소셜 연결 결과 확인", GRAY, () -> check(true));
        linkCancelAction = app.link("소셜 연결 취소", GRAY, () -> {
            if (checking) return;
            String label = pendingLinkLabel();
            clear();
            app.toast(label + " 연결을 취소했어요.");
        });
        entries.addView(linkResumeAction, MATCH, WRAP);
        entries.addView(linkCancelAction, MATCH, WRAP);
        updateFlowActions();
    }

    private void updateFlowActions() {
        boolean loginPending = !challenge.isEmpty() && linkSession == null;
        boolean linkPending = !challenge.isEmpty() && linkSession != null;
        if (resumeAction != null) resumeAction.setVisibility(loginPending ? View.VISIBLE : View.GONE);
        if (linkStartActions != null) linkStartActions.setVisibility(linkPending ? View.GONE : View.VISIBLE);
        if (linkResumeAction != null) {
            linkResumeAction.setText(pendingLinkLabel() + " 연결 결과 확인");
            linkResumeAction.setVisibility(linkPending ? View.VISIBLE : View.GONE);
        }
        if (linkCancelAction != null) {
            linkCancelAction.setText(pendingLinkLabel() + " 연결 취소");
            linkCancelAction.setVisibility(linkPending ? View.VISIBLE : View.GONE);
        }
    }

    private void promptSocialLink(int provider, NativeAccount.Session session) {
        if (checking || session != NativeAccount.current || !challenge.isEmpty()) return;
        LinearLayout form = app.col();
        app.pad(form, 22, 12);
        form.addView(app.txt("현재 계정의 비밀번호를 확인한 뒤 " + LABELS[provider] + " 계정에 로그인해 주세요. 연결 후에는 두 로그인 방법으로 같은 계정을 이용할 수 있어요.", 14, GRAY, false), MATCH, WRAP);
        app.gap(form, 12);
        EditText password = app.input("현재 비밀번호", "", 256);
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setContentDescription("현재 비밀번호");
        password.setSaveEnabled(false);
        password.setAutofillHints(View.AUTOFILL_HINT_PASSWORD);
        form.addView(password, MATCH, WRAP);
        AlertDialog dialog = NativeDialogs.builder(app).setTitle(LABELS[provider] + " 계정 연결").setView(form)
                .setNegativeButton("취소", null).setPositiveButton(LABELS[provider] + " 인증 시작", null).create();
        dialog.setOnDismissListener(ignored -> password.setText(""));
        dialog.show();
        dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (password.length() == 0) {
                password.setError("현재 비밀번호를 입력해 주세요.");
                return;
            }
            String supplied = password.getText().toString();
            password.setText("");
            dialog.dismiss();
            begin(provider, session, supplied);
        });
    }

    private void refreshLinkStatus(NativeAccount.Session session) {
        if (linkEntries != null && linkEntries.isAttachedToWindow() && session == NativeAccount.current) {
            loadLinkStatus(linkEntries, session);
        }
    }

    private void begin(int provider) {
        begin(provider,false);
    }

    private void begin(int provider,boolean signup){begin(provider,null,"",signup);}

    private void begin(int provider, NativeAccount.Session linking, String password) {
        begin(provider,linking,password,false);
    }

    private void begin(int provider, NativeAccount.Session linking, String password,boolean signup) {
        if (checking || NativeAccount.current != linking) return;
        clear();
        checking = true;
        showPending(linking == null ? "소셜 인증을 여는 중…" : LABELS[provider] + " 인증을 여는 중…");
        request(() -> linking == null ? NativeAccount.beginOAuth(origin, PROVIDERS[provider],signup) : linking.beginSocialLink(PROVIDERS[provider], password), reply -> {
            checking = false;
            hidePending();
            if (NativeAccount.current != linking) return;
            try {
                String key = reply.getString("challenge");
                URL url = new URL(reply.getString("authorizeUrl"));
                if (!key.matches("[a-zA-Z0-9_-]{43}") || !url.getProtocol().equals("https")
                        || !HOSTS[provider].equals(url.getHost()) || url.getUserInfo() != null || url.getPort() != -1
                        || url.getRef() != null || (provider == 0 && !"/oauth/authorize".equals(url.getPath())))
                    throw new IllegalArgumentException("Invalid OAuth redirect");
                challenge = key;
                linkSession = linking;
                linkProvider = linking == null ? -1 : provider;
                updateFlowActions();
                app.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url.toExternalForm())));
            } catch (Exception error) {
                clear();
                app.toast("브라우저에서 인증을 열지 못했어요.");
            }
        }, error -> {
            checking = false;
            hidePending();
            if (NativeAccount.current != linking) return;
            if (linking == null) {
                app.toast("소셜 로그인을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
                return;
            }
            int status = error instanceof NativeAccount.Failure ? ((NativeAccount.Failure) error).status : 0;
            if (status == 403) app.toast("현재 계정의 비밀번호를 다시 확인해 주세요.");
            else if (status == 401) app.toast("다시 로그인한 뒤 " + LABELS[provider] + " 계정을 연결해 주세요.");
            else if (status == 409) {
                app.toast("이미 연결된 소셜 계정이 있어요.");
                refreshLinkStatus(linking);
            } else app.toast(LABELS[provider] + " 연결을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
        });
    }

    void resumed() { check(false); }

    private void check(boolean manual) {
        if (checking || challenge.isEmpty() || enrollment != null && enrollment.isShowing()) return;
        NativeAccount.Session linking = linkSession;
        if (NativeAccount.current != linking) {
            clear();
            return;
        }
        checking = true;
        String label = pendingLinkLabel();
        int provider = linkProvider;
        showPending(linking == null ? "소셜 로그인 결과 확인 중…" : label + " 연결 결과 확인 중…");
        String key = challenge;
        request(() -> linking == null ? NativeAccount.oauthStatus(origin, key) : linking.oauthLinkStatus(key), result -> {
            checking = false;
            hidePending();
            if (!key.equals(challenge)) return;
            if (NativeAccount.current != linking) { clear(); return; }
            if (linking != null) {
                switch (result.optString("state")) {
                    case "LINKED":
                        clear();
                        if (provider >= 0 && PROVIDERS[provider].equals(result.optString("provider"))) app.toast(label + " 계정을 연결했어요.");
                        else app.toast("연결 정보를 확인하지 못했어요.");
                        refreshLinkStatus(linking);
                        break;
                    case "GUEST":
                        clear();
                        app.toast(label + " 인증을 완료하지 못했어요. 다시 연결해 주세요.");
                        break;
                    case "PENDING_AUTH":
                        if (manual) app.toast(label + " 인증을 마친 뒤 다시 확인하거나 연결을 취소해 주세요.");
                        refreshLinkStatus(linking);
                        break;
                    default:
                        clear();
                        app.toast("연결 정보를 확인하지 못했어요. 다시 연결해 주세요.");
                }
                return;
            }
            switch (result.optString("state")) {
                case "SIGNED_IN":
                    try { finish(new NativeAccount.Session(origin, result)); }
                    catch (Exception invalid) { clear(); app.toast("로그인 정보를 확인하지 못했어요."); }
                    break;
                case "PENDING_SIGNUP":
                    enrollment(result.optString("provider"), key);
                    break;
                case "GUEST":
                    clear();
                    app.toast("OAUTH_SIGNUP_UNAVAILABLE".equals(result.optString("authError"))
                            ? "서비스 약관이 게시되면 소셜 계정으로 가입할 수 있어요."
                            : "소셜 인증을 완료하지 못했어요. 다시 시도해 주세요.");
                    break;
                default:
                    if (manual) app.toast("브라우저에서 인증을 마친 뒤 다시 확인해 주세요.");
            }
        }, error -> {
            checking = false;
            hidePending();
            if (!key.equals(challenge)) return;
            if (NativeAccount.current != linking) { clear(); return; }
            if (linking != null) {
                int status = error instanceof NativeAccount.Failure ? ((NativeAccount.Failure) error).status : 0;
                if (status == 401 || status == 403 || status == 409) {
                    clear();
                    app.toast(status == 409 ? "다른 계정에 연결됐거나 이미 연결된 소셜 계정이에요."
                            : label + " 연결 확인이 만료됐어요. 다시 로그인해 주세요.");
                    refreshLinkStatus(linking);
                } else app.toast(label + " 연결 결과를 확인하지 못했어요. 다시 시도해 주세요.");
                return;
            }
            if (manual) app.toast("서버에서 로그인 결과를 확인하지 못했어요.");
        });
    }

    private void enrollment(String provider, String key) {
        checking = true;
        showPending("가입 약관을 불러오는 중…");
        request(() -> NativeAccount.oauthPolicies(origin), policy -> {
            checking = false;
            hidePending();
            if (!key.equals(challenge) || enrollment != null && enrollment.isShowing()) return;
            if (!"PUBLISHED".equals(policy.optString("status"))) {
                clear();
                app.toast("서비스 약관이 게시되면 소셜 계정으로 가입할 수 있어요.");
                return;
            }
            try { showConsent(provider, key, policy); }
            catch (Exception invalid) { app.toast("서비스 약관을 불러오지 못했어요."); }
        }, error -> {
            checking = false;
            hidePending();
            app.toast("서비스 약관을 불러오지 못했어요. 다시 확인해 주세요.");
        });
    }

    private void showConsent(String provider, String key, JSONObject policy) throws Exception {
        JSONObject terms = document(policy, "terms"), collection = document(policy, "collection"), marketing = document(policy, "marketing");
        int age = policy.getInt("minimumAge");
        JSONObject consent = consentPayload(terms,collection,marketing,age,false);
        LinearLayout form = app.col();
        app.pad(form, 22, 10);
        CheckBox oldEnough = new CheckBox(app);
        oldEnough.setText("만 " + age + "세 이상이에요");
        form.addView(oldEnough, MATCH, WRAP);
        CheckBox termsApproved = policyRow(form, terms), collectionApproved = policyRow(form, collection);
        form.addView(app.link("개인정보 처리방침 보기", GRAY, () -> showDocument(documentOrEmpty(policy, "privacy"))), MATCH, WRAP);
        View loading = loadingRow(app, "가입하는 중…");
        loading.setVisibility(View.GONE);
        form.addView(loading, MATCH, WRAP);
        ScrollView content = new ScrollView(app);
        content.addView(form, MATCH, WRAP);
        enrollment = NativeDialogs.builder(app).setTitle("가입 약관 확인").setView(content)
            .setPositiveButton("동의하고 가입하기", null).setNegativeButton("취소", (d, i) -> clear()).create();
        enrollment.setOnCancelListener(d -> clear());
        enrollment.show();
        enrollment.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (!oldEnough.isChecked() || !termsApproved.isChecked() || !collectionApproved.isChecked()) {
                app.toast("필수 약관과 나이를 확인해 주세요.");
                return;
            }
            view.setEnabled(false);
            enrollment.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
            enrollment.setCancelable(false);
            loading.setVisibility(View.VISIBLE);
            request(() -> NativeAccount.oauthSignup(origin, key, provider, consent), session -> {
                enrollment.dismiss();
                finish(session);
            }, error -> {
                loading.setVisibility(View.GONE);
                view.setEnabled(true);
                enrollment.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                enrollment.setCancelable(true);
                app.toast("가입을 마치지 못했어요. 약관과 인증 상태를 다시 확인해 주세요.");
            });
        });
    }

    private CheckBox policyRow(LinearLayout form, JSONObject document) throws Exception {
        CheckBox consent = new CheckBox(app);
        String title = document.getString("title");
        consent.setText(title.endsWith("동의") ? title : title + " 동의");
        form.addView(consent, MATCH, WRAP);
        form.addView(app.link(title + " 보기", GRAY, () -> showDocument(document)), MATCH, WRAP);
        return consent;
    }

    private static JSONObject consentPayload(JSONObject terms,JSONObject collection,JSONObject marketing,int age,boolean marketingAccepted)throws Exception{
        return new JSONObject()
            .put("versions", new JSONObject().put("terms", terms.getString("version")).put("collection", collection.getString("version")))
            .put("accepted",new JSONObject().put("terms",true).put("collection",true).put("age",true).put("minimumAge",age))
            .put("marketing",new JSONObject().put("accepted",marketingAccepted).put("version",marketing.getString("version")));
    }

    private static JSONObject document(JSONObject policy, String id) throws Exception {
        JSONArray docs = policy.getJSONArray("documents");
        for (int i = 0; i < docs.length(); i++) {
            JSONObject doc = docs.getJSONObject(i);
            if (id.equals(doc.optString("id"))) return doc;
        }
        throw new IllegalArgumentException("Missing policy");
    }
    private static JSONObject documentOrEmpty(JSONObject policy, String id) {
        try { return document(policy, id); }
        catch (Exception unavailable) { return new JSONObject(); }
    }
    private void showDocument(JSONObject document) {
        StringBuilder text = new StringBuilder();
        for (JSONObject section : MainActivity.rows(document.optJSONArray("sections"))) {
            text.append(section.optString("heading")).append('\n');
            appendPolicyLines(text, section.optJSONArray("paragraphs"));
            appendPolicyLines(text, section.optJSONArray("points"));
            text.append('\n');
        }
        NativeDialogs.builder(app).setTitle(document.optString("title", "약관"))
            .setMessage(text.toString().trim()).setPositiveButton("닫기", null).show();
    }
    private static void appendPolicyLines(StringBuilder text, JSONArray lines) {
        if (lines != null) for (int i = 0; i < lines.length(); i++) text.append(lines.optString(i)).append('\n');
    }
    private void showPending(String label) {
        hidePending();
        pending = app.progressDialog(label, false);
    }
    private void hidePending() {
        if (pending != null) {
            pending.dismiss();
            pending = null;
        }
    }
    void destroy() {
        hidePending();
        if (enrollment != null) enrollment.dismiss();
        if (registration != null) registration.dismiss();
    }
    private void clear() {
        challenge = "";
        linkSession = null;
        linkProvider = -1;
        updateFlowActions();
    }
    private void finish(NativeAccount.Session session) {
        clear();
        complete.accept(session);
    }
    private <T> void request(Callable<T> work, Consumer<T> success, Consumer<Exception> failure) {
        io.execute(() -> {
            try {
                T result = work.call();
                ui.post(() -> { if (!app.isDestroyed() && !app.isFinishing()) success.accept(result); });
            } catch (Exception error) {
                ui.post(() -> { if (!app.isDestroyed() && !app.isFinishing()) failure.accept(error); });
            }
        });
    }
}
