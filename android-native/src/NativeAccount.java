package kr.moimin.android;

import android.content.Context;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** The native bearer is never written to preferences, logs, UI state, URLs or the bundled seed. */
final class NativeAccount {
    static final class Session {
        final String origin, id, name, email;
        private final String token;
        private Session(String origin, JSONObject login) throws JSONException, IOException {
            this.origin = origin;
            token = login.getString("token");
            JSONObject user = login.getJSONObject("user");
            id = user.getString("id");
            name = user.getString("displayName");
            email = user.getString("email");
            if (!token.matches("[a-zA-Z0-9_-]{43}") || !id.equals(UUID.fromString(id).toString())
                    || name.trim().isEmpty() || email.isEmpty() || !"EMAIL".equals(user.getString("provider")))
                throw new IOException("Invalid account response");
        }
        HttpURLConnection connect(String path) throws IOException {
            HttpURLConnection http = open(origin, path);
            http.setRequestProperty("Authorization", "Bearer " + token);
            http.setRequestProperty("X-Moimin-Actor",id);
            return http;
        }
        Object request(String path,JSONObject body) throws Exception {
            if (this != current) throw new Failure(401);
            return new JSONTokener(postText(connect(path),body,6*1024*1024)).nextValue();
        }
        HttpURLConnection get(String path,String accept) throws IOException {
            if (this != current) throw new Failure(401);
            HttpURLConnection http=connect(path);
            http.setDoOutput(false);
            http.setRequestMethod("GET");
            http.setRequestProperty("Accept",accept);
            return http;
        }
        void close(boolean delete, String password) throws Exception {
            JSONObject body = new JSONObject();
            if (delete) body.put("confirmed", true).put("password", password).put("expectedUserId",id);
            JSONObject result = post(connect(delete ? "/api/account/delete" : "/api/account/sign-out"), body);
            if (!result.getBoolean("ok")) throw new IOException("Account update not acknowledged");
        }
    }
    static final class Failure extends IOException {
        final int status;
        Failure(int status) { this.status = status; }
    }

    static volatile Session current;
    static String origin(Context app) {
        try {
            String value;
            try (InputStream stream = app.getAssets().open("public-config.json")) {
                value = new JSONObject(new String(KoreanSearch.read(stream), StandardCharsets.UTF_8)).optString("apiOrigin");
            }
            if (value.isEmpty()) return "";
            URL url = new URL(value);
            if (!url.getHost().isEmpty() && url.getUserInfo() == null && url.getQuery() == null
                    && url.getRef() == null && url.getPath().isEmpty()
                    && ("https".equals(url.getProtocol()) || ("kr.moimin.android.localqa".equals(app.getPackageName())
                    && "http".equals(url.getProtocol()) && "127.0.0.1".equals(url.getHost()) && url.getPort()>0))) return value;
        } catch (Exception unavailable) { /* Missing configuration leaves the device in review-only mode. */ }
        return "";
    }
    static Session login(String origin, String email, String password) throws Exception {
        JSONObject body = new JSONObject().put("email",email).put("password",password);
        return new Session(origin, post(open(origin,"/api/account/email/sign-in"),body));
    }
    private static HttpURLConnection open(String origin, String path) throws IOException {
        HttpURLConnection http = (HttpURLConnection)new URL(origin+path).openConnection();
        http.setConnectTimeout(8500);
        http.setReadTimeout(14000);
        http.setUseCaches(false);
        http.setInstanceFollowRedirects(false);
        http.setRequestMethod("POST");
        http.setRequestProperty("Content-Type", "application/json");
        http.setRequestProperty("Accept", "application/json");
        http.setRequestProperty("X-Moimin-Client", "android");
        http.setDoOutput(true);
        return http;
    }
    private static JSONObject post(HttpURLConnection http, JSONObject body) throws IOException, JSONException {
        return new JSONObject(postText(http,body,16384));
    }
    private static String postText(HttpURLConnection http,JSONObject body,int max) throws IOException {
        try {
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            http.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = http.getOutputStream()) { out.write(bytes); }
            int status = http.getResponseCode();
            if (status != 200) throw new Failure(status);
            try (InputStream in = http.getInputStream(); ByteArrayOutputStream raw = new ByteArrayOutputStream()) {
                byte[] chunk = new byte[2048];
                int size;
                while ((size = in.read(chunk)) != -1) {
                    if (raw.size()+size > max) throw new IOException("Invalid account response");
                    raw.write(chunk,0,size);
                }
                return new String(raw.toByteArray(),StandardCharsets.UTF_8);
            }
        } finally { http.disconnect(); }
    }
}
