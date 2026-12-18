package kr.moimin.android;

import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.CheckBox;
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
    private boolean checking;
    private AlertDialog enrollment, pending;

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
        resume.setVisibility(challenge.isEmpty() ? View.GONE : View.VISIBLE);
        entries.addView(resume, MATCH, WRAP);
        resumeAction = resume;
    }

    private TextView resumeAction;
    private void begin(int provider) {
        if (checking) return;
        checking = true;
        showPending("소셜 인증을 여는 중…");
        request(() -> NativeAccount.beginOAuth(origin, PROVIDERS[provider]), reply -> {
            checking = false;
            hidePending();
            try {
                String pending = reply.getString("challenge");
                URL url = new URL(reply.getString("authorizeUrl"));
                if (!pending.matches("[a-zA-Z0-9_-]{43}") || !url.getProtocol().equals("https")
                        || !HOSTS[provider].equals(url.getHost()) || url.getUserInfo() != null || url.getPort() != -1
                        || url.getRef() != null) throw new IllegalArgumentException("Invalid OAuth redirect");
                challenge = pending;
                if (resumeAction != null) resumeAction.setVisibility(View.VISIBLE);
                app.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url.toExternalForm())));
            } catch (Exception error) {
                clear();
                app.toast("브라우저에서 인증을 열지 못했어요.");
            }
        }, error -> {
            checking = false;
            hidePending();
            app.toast("소셜 로그인을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
        });
    }

    void resumed() { check(false); }

    private void check(boolean manual) {
        if (checking || challenge.isEmpty() || enrollment != null && enrollment.isShowing()) return;
        checking = true;
        showPending("소셜 로그인 결과 확인 중…");
        String key = challenge;
        request(() -> NativeAccount.oauthStatus(origin, key), result -> {
            checking = false;
            hidePending();
            if (!key.equals(challenge)) return;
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
        if (resumeAction != null) resumeAction.setVisibility(View.GONE);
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
