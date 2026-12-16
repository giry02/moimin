package kr.moimin.android;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** The WebView keeps the PKCE verifier. Android opens the browser and returns only a code. */
final class KakaoOAuthHandoff {
    private static final String AUTH_HOST = "qefqqfonuljtxocjewkf.supabase.co";
    private static final String REDIRECT_URI = "kr.moimin.android.preview://auth/callback";
    private static final String PENDING_TIME = "pendingKakaoAt";
    private static final long CALLBACK_TIMEOUT_MS = 15 * 60 * 1000L;
    private static final Set<String> AUTHORIZE_PARAMS = new HashSet<>(Arrays.asList(
            "provider", "redirect_to", "scope", "code_challenge", "code_challenge_method"));
    private static final Set<String> ERROR_PARAMS = new HashSet<>(Arrays.asList(
            "error", "error_code", "error_description"));
    private final Activity activity;
    private final SharedPreferences prefs;

    KakaoOAuthHandoff(Activity activity) {
        this.activity = activity;
        this.prefs = activity.getSharedPreferences("kakao_oauth_handoff", Context.MODE_PRIVATE);
    }

    private static String singleQuery(Uri uri, String key) {
        return uri.getQueryParameters(key).size() == 1 ? uri.getQueryParameter(key) : null;
    }

    static boolean isAuthorizeUrl(String input) {
        if (input == null || input.length() > 2048) return false;
        Uri uri = Uri.parse(input);
        if (!uri.isHierarchical() || !"https".equals(uri.getScheme())
                || !AUTH_HOST.equals(uri.getEncodedAuthority())
                || !"/auth/v1/authorize".equals(uri.getEncodedPath())
                || uri.getEncodedFragment() != null || !AUTHORIZE_PARAMS.equals(uri.getQueryParameterNames())) return false;
        if (!"kakao".equals(singleQuery(uri, "provider"))
                || !REDIRECT_URI.equals(singleQuery(uri, "redirect_to"))
                || !"profile_nickname".equals(singleQuery(uri, "scope"))
                || !"s256".equals(singleQuery(uri, "code_challenge_method"))) return false;
        String challenge = singleQuery(uri, "code_challenge");
        return challenge != null && challenge.matches("[A-Za-z0-9_-]{43}");
    }

    boolean open(String authorizeUrl) {
        if (!isAuthorizeUrl(authorizeUrl)) return false;
        // Store only the launch time so a browser callback still works after process recreation.
        prefs.edit().putLong(PENDING_TIME, System.currentTimeMillis()).apply();
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(authorizeUrl))
                    .addCategory(Intent.CATEGORY_BROWSABLE));
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            prefs.edit().remove(PENDING_TIME).apply();
            return false;
        }
    }

    static boolean isCallback(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return false;
        Uri uri = intent.getData();
        return uri != null && uri.isHierarchical()
                && "kr.moimin.android.preview".equals(uri.getScheme())
                && "auth".equals(uri.getEncodedAuthority()) && "/callback".equals(uri.getEncodedPath());
    }

    JSONObject receive(Intent intent) {
        if (!isCallback(intent)) return null;
        long launchedAt = prefs.getLong(PENDING_TIME, 0L);
        long elapsed = System.currentTimeMillis() - launchedAt;
        if (launchedAt == 0L || elapsed < 0L || elapsed > CALLBACK_TIMEOUT_MS) {
            prefs.edit().remove(PENDING_TIME).apply();
            return null;
        }
        Uri uri = intent.getData();
        if (uri.toString().length() > 4096) return null;
        JSONObject result = readCallback(uri);
        if (result != null) prefs.edit().remove(PENDING_TIME).apply();
        return result;
    }

    private static JSONObject readCallback(Uri uri) {
        if (uri.getFragment() == null && uri.getQueryParameterNames().equals(java.util.Collections.singleton("code"))) {
            String code = singleQuery(uri, "code");
            if (code != null && code.matches("[A-Za-z0-9_-]{20,512}")) return payload("code", code);
            return null;
        }
        // Providers may put their error parameters in a fragment. Never forward descriptions or tokens.
        Uri errorResponse = uri;
        if (uri.getEncodedFragment() != null) {
            if (uri.getEncodedQuery() != null) return null;
            errorResponse = Uri.parse("https://callback.invalid/?" + uri.getEncodedFragment());
        }
        Set<String> fields = errorResponse.getQueryParameterNames();
        if (!ERROR_PARAMS.containsAll(fields)) return null;
        for (String field : fields) {
            if (errorResponse.getQueryParameters(field).size() != 1) return null;
        }
        String error = singleQuery(errorResponse, "error");
        String errorCode = singleQuery(errorResponse, "error_code");
        if (error == null && errorCode == null) return null;
        return payload("error", "access_denied".equals(error) || "access_denied".equals(errorCode)
                || "user_cancelled".equals(error) || "user_cancelled".equals(errorCode) ? "cancelled" : "failed");
    }

    private static JSONObject payload(String field, String value) {
        JSONObject result = new JSONObject();
        try {
            result.put(field, value);
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
        return result;
    }
}
