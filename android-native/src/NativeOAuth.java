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
    private boolean checking;
    private AlertDialog enrollment, pending;
    private LinearLayout linkEntries;
    private TextView resumeAction, linkStartAction, linkResumeAction, linkCancelAction;

    private enum KakaoLinkState { LINKED, AVAILABLE, UNAVAILABLE, EMAIL_REQUIRED }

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
        entries.addView(loadingRow(app, "카카오 연결 상태 확인 중…"), MATCH, WRAP);
        request(() -> {
            if (MainActivity.has(session.linkedOAuthMethods(), "KAKAO")) return KakaoLinkState.LINKED;
            if (!"EMAIL".equals(session.provider)) return KakaoLinkState.EMAIL_REQUIRED;
            return MainActivity.has(NativeAccount.oauthMethods(origin), "KAKAO")
                    ? KakaoLinkState.AVAILABLE : KakaoLinkState.UNAVAILABLE;
        }, status -> {
            if (!entries.isAttachedToWindow() || session != NativeAccount.current) return;
            entries.removeAllViews();
            linkStartAction = null;
            switch (status) {
                case LINKED:
                    if (linkSession == session) clear();
                    linkNotice(entries, "카카오 계정 연결 완료");
                    linkNotice(entries, "카카오로 로그인하면 지금 사용 중인 계정으로 들어갈 수 있어요.");
                    break;
                case AVAILABLE:
                    linkNotice(entries, "현재 이메일 계정에 카카오 계정을 연결해 로그인할 수 있어요.");
                    linkStartAction = app.btn("카카오 계정 연결", false, () -> promptKakaoLink(session));
                    entries.addView(linkStartAction, MATCH, WRAP);
                    break;
                case UNAVAILABLE:
                    linkNotice(entries, "카카오 로그인 연결을 준비 중이에요.");
                    entries.addView(app.link("연결 상태 다시 확인", GRAY, () -> loadLinkStatus(entries, session)), MATCH, WRAP);
                    break;
                case EMAIL_REQUIRED:
                    linkNotice(entries, "카카오 연결은 이메일 계정에서 시작할 수 있어요.");
                    break;
            }
            addLinkActions(entries);
        }, error -> {
            if (!entries.isAttachedToWindow() || session != NativeAccount.current) return;
            entries.removeAllViews();
            linkStartAction = null;
            linkNotice(entries, "카카오 연결 상태를 불러오지 못했어요.");
            entries.addView(app.link("연결 상태 다시 확인", GRAY, () -> loadLinkStatus(entries, session)), MATCH, WRAP);
            addLinkActions(entries);
        });
    }

    private void linkNotice(LinearLayout entries, String message) {
        TextView notice = app.txt(message, 14, GRAY, false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        app.pad(notice, 0, 8);
        entries.addView(notice, MATCH, WRAP);
    }

    private void addLinkActions(LinearLayout entries) {
        linkResumeAction = app.link("카카오 연결 결과 확인", GRAY, () -> check(true));
        linkCancelAction = app.link("카카오 연결 취소", GRAY, () -> {
            if (checking) return;
            clear();
            app.toast("카카오 연결을 취소했어요.");
        });
        entries.addView(linkResumeAction, MATCH, WRAP);
        entries.addView(linkCancelAction, MATCH, WRAP);
        updateFlowActions();
    }

    private void updateFlowActions() {
        boolean loginPending = !challenge.isEmpty() && linkSession == null;
        boolean linkPending = !challenge.isEmpty() && linkSession != null;
        if (resumeAction != null) resumeAction.setVisibility(loginPending ? View.VISIBLE : View.GONE);
        if (linkStartAction != null) linkStartAction.setVisibility(linkPending ? View.GONE : View.VISIBLE);
        if (linkResumeAction != null) linkResumeAction.setVisibility(linkPending ? View.VISIBLE : View.GONE);
        if (linkCancelAction != null) linkCancelAction.setVisibility(linkPending ? View.VISIBLE : View.GONE);
    }

    private void promptKakaoLink(NativeAccount.Session session) {
        if (checking || session != NativeAccount.current || !challenge.isEmpty()) return;
        LinearLayout form = app.col();
        app.pad(form, 22, 12);
        form.addView(app.txt("현재 계정의 비밀번호를 확인한 뒤 카카오 계정에 로그인해 주세요. 연결 후에는 두 로그인 방법으로 같은 계정을 이용할 수 있어요.", 14, GRAY, false), MATCH, WRAP);
        app.gap(form, 12);
        EditText password = app.input("현재 비밀번호", "", 256);
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setContentDescription("현재 비밀번호");
        password.setSaveEnabled(false);
        password.setAutofillHints(View.AUTOFILL_HINT_PASSWORD);
        form.addView(password, MATCH, WRAP);
        AlertDialog dialog = new AlertDialog.Builder(app).setTitle("카카오 계정 연결").setView(form)
                .setNegativeButton("취소", null).setPositiveButton("카카오 인증 시작", null).create();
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
            begin(0, session, supplied);
        });
    }

    private void refreshLinkStatus(NativeAccount.Session session) {
        if (linkEntries != null && linkEntries.isAttachedToWindow() && session == NativeAccount.current) {
            loadLinkStatus(linkEntries, session);
        }
    }

    private void begin(int provider) {
        begin(provider, null, "");
    }

    private void begin(int provider, NativeAccount.Session linking, String password) {
        if (checking || NativeAccount.current != linking) return;
        clear();
        checking = true;
        showPending(linking == null ? "소셜 인증을 여는 중…" : "카카오 인증을 여는 중…");
        request(() -> linking == null ? NativeAccount.beginOAuth(origin, PROVIDERS[provider]) : linking.beginKakaoLink(password), reply -> {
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
            else if (status == 401) app.toast("다시 로그인한 뒤 카카오 계정을 연결해 주세요.");
            else if (status == 409) {
                app.toast("이미 연결된 카카오 계정이 있어요.");
                refreshLinkStatus(linking);
            } else app.toast("카카오 연결을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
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
        showPending(linking == null ? "소셜 로그인 결과 확인 중…" : "카카오 연결 결과 확인 중…");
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
                        if ("KAKAO".equals(result.optString("provider"))) app.toast("카카오 계정을 연결했어요.");
                        else app.toast("연결 정보를 확인하지 못했어요.");
                        refreshLinkStatus(linking);
                        break;
                    case "GUEST":
                        clear();
                        app.toast("카카오 인증을 완료하지 못했어요. 다시 연결해 주세요.");
                        break;
                    case "PENDING_AUTH":
                        if (manual) app.toast("카카오 인증을 마친 뒤 다시 확인하거나 연결을 취소해 주세요.");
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
                    app.toast(status == 409 ? "다른 계정에 연결됐거나 이미 연결된 카카오 계정이에요."
                            : "카카오 연결 확인이 만료됐어요. 다시 로그인해 주세요.");
                    refreshLinkStatus(linking);
                } else app.toast("카카오 연결 결과를 확인하지 못했어요. 다시 시도해 주세요.");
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
        JSONObject consent = new JSONObject()
            .put("versions", new JSONObject().put("terms", terms.getString("version")).put("collection", collection.getString("version")))
            .put("accepted", new JSONObject().put("terms", true).put("collection", true).put("age", true).put("minimumAge", age))
            .put("marketing", new JSONObject().put("accepted", false).put("version", marketing.getString("version")));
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
        enrollment = new AlertDialog.Builder(app).setTitle("가입 약관 확인").setView(content)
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
        consent.setText(title + " 동의");
        form.addView(consent, MATCH, WRAP);
        form.addView(app.link(title + " 보기", GRAY, () -> showDocument(document)), MATCH, WRAP);
        return consent;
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
        new AlertDialog.Builder(app).setTitle(document.optString("title", "약관"))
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
    }
    private void clear() {
        challenge = "";
        linkSession = null;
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
