package kr.moimin.android;

import android.content.Context;
import org.json.JSONArray;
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
import java.util.Locale;

/** Native bearer credentials only leave memory as device-bound, authenticated ciphertext. */
final class NativeAccount {
    static final class Session {
        final String origin, id, name, email, provider;
        private final String token;
        Session(String origin, JSONObject login) throws JSONException, IOException {
            this.origin = origin;
            token = login.getString("token");
            JSONObject user = login.getJSONObject("user");
            id = user.getString("id");
            name = user.getString("displayName");
            provider = user.getString("provider");
            email = user.isNull("email") ? "" : user.getString("email");
            if (!token.matches("[a-zA-Z0-9_-]{43}") || !id.equals(UUID.fromString(id).toString())
                    || name.trim().isEmpty() || !provider.matches("EMAIL|KAKAO|NAVER|GOOGLE|APPLE")
                    || "EMAIL".equals(provider) && email.isEmpty())
                throw new IOException("Invalid account response");
        }
        HttpURLConnection connect(String path) throws IOException {
            return authorized(origin, path, id, token);
        }
        Object request(String path,JSONObject body) throws Exception {
            if (this != current) throw new Failure(401);
            return new JSONTokener(postText(connect(path),body,6*1024*1024)).nextValue();
        }
        JSONObject supportOverview(String cursor) throws Exception {
            if(this!=current)throw new Failure(401);
            String path="/api/support"+(cursor.isEmpty()?"":"?cursor="+android.net.Uri.encode(cursor));
            HttpURLConnection http=get(path,"application/json");
            try{return new JSONObject(responseText(http,768*1024));}finally{http.disconnect();}
        }
        JSONObject venuePreferences() throws Exception {
            HttpURLConnection http=get("/api/rag/preferences","application/json");
            try{return new JSONObject(responseText(http,1024*1024));}finally{http.disconnect();}
        }
        JSONObject venueAssessment(String path) throws Exception {
            HttpURLConnection http=get(path,"application/json");
            try{return new JSONObject(responseText(http,1024*1024));}finally{http.disconnect();}
        }
        JSONObject venueRecommendation(JSONObject body) throws Exception {
            if(this!=current)throw new Failure(401);
            HttpURLConnection http=connect("/api/rag/places/recommend");
            http.setReadTimeout(35000);
            return new JSONObject(postText(http,body,6*1024*1024));
        }
        JSONObject roomKnowledge(JSONObject body) throws Exception {
            if(this!=current)throw new Failure(401);
            HttpURLConnection http=connect("/api/room-knowledge");
            http.setReadTimeout(35000);
            return new JSONObject(postText(http,body,128*1024));
        }
        JSONObject pushConfiguration() throws IOException, JSONException {
            if(this!=current)throw new Failure(401);
            HttpURLConnection http=get("/api/push/config","application/json");
            try{return new JSONObject(responseText(http,16384));}finally{http.disconnect();}
        }
        JSONObject chatSummary(NativeChatSummary.Snapshot snapshot) throws Exception {
            if(this!=current)throw new Failure(401);
            HttpURLConnection http=connect("/api/chat-ai");
            http.setReadTimeout(45000);
            return NativeChatSummary.verifiedOutput(snapshot,new JSONObject(postText(http,snapshot.request,128*1024)));
        }
        JSONObject reviewDraft(JSONObject request) throws Exception {
            if(this!=current)throw new Failure(401);
            HttpURLConnection http=connect("/api/chat-ai");
            http.setReadTimeout(45000);
            return new JSONObject(postText(http,request,128*1024));
        }
        JSONObject planningDraft(JSONObject body) throws Exception {
            if(this!=current)throw new Failure(401);
            HttpURLConnection http=connect("/api/planning-ai");
            http.setReadTimeout(45000);
            JSONObject response=new JSONObject(postText(http,body,48000));
            if(response.optInt("schemaVersion")!=1 || !body.getString("requestId").equals(response.optString("requestId"))
                    || !body.getString("feature").equals(response.optString("feature")) || !"LLM".equals(response.optString("source")))
                throw new IOException("Invalid planning response");
            if("INSUFFICIENT_DATA".equals(response.optString("status")))return null;
            if(!"READY".equals(response.optString("status")))throw new IOException("Invalid planning result");
            return response.getJSONObject("result");
        }
        Object read(String path, JSONObject body) throws Exception {
            try {
                return request(path, body);
            } catch (Failure response) {
                if (response.status != 502 && response.status != 503 && response.status != 504) throw response;
            } catch (IOException unavailable) {
                if (this != current) throw unavailable;
            }
            return request(path, body);
        }
        JSONArray linkedOAuthMethods() throws Exception {
            return ((JSONObject) read("/api/account/oauth/linked-methods", new JSONObject())).getJSONArray("methods");
        }
        JSONObject beginSocialLink(String provider, String password) throws Exception {
            if (!provider.matches("KAKAO|NAVER|GOOGLE")) throw new IOException("Invalid link provider");
            JSONObject body = new JSONObject().put("returnTo", "/#profile").put("intent", "link").put("password", password);
            return (JSONObject) request("/api/account/oauth/" + provider.toLowerCase(Locale.ROOT) + "/start", body);
        }
        JSONObject oauthLinkStatus(String challenge) throws Exception {
            return (JSONObject) request("/api/account/oauth/native-status", new JSONObject().put("challenge", challenge));
        }
        HttpURLConnection get(String path,String accept) throws IOException {
            if (this != current) throw new Failure(401);
            HttpURLConnection http=connect(path);
            http.setDoOutput(false);
            http.setRequestMethod("GET");
            http.setRequestProperty("Accept",accept);
            return http;
        }
        JSONObject uploadAlbumVideo(String group,String activity,String uploadId,String caption,byte[] bytes) throws Exception {
            if(this!=current)throw new Failure(401);
            if(bytes.length==0||bytes.length>NativeAlbumVideo.MAX_BYTES)throw new IOException("Invalid video size");
            String path="/api/album/video?groupId="+android.net.Uri.encode(group)+"&activityId="+android.net.Uri.encode(activity)
                +"&uploadId="+android.net.Uri.encode(uploadId);
            HttpURLConnection http=connect(path);
            try {
                http.setReadTimeout(35000);
                http.setRequestProperty("Content-Type","video/mp4");
                http.setRequestProperty("X-Moimin-Caption",android.util.Base64.encodeToString(caption.getBytes(StandardCharsets.UTF_8),
                    android.util.Base64.URL_SAFE|android.util.Base64.NO_WRAP|android.util.Base64.NO_PADDING));
                http.setFixedLengthStreamingMode(bytes.length);
                try(OutputStream out=http.getOutputStream()){out.write(bytes);}
                return new JSONObject(responseText(http,16384));
            }finally{http.disconnect();}
        }
        JSONArray places() throws IOException, JSONException {
            HttpURLConnection http = get("/api/catalog/places", "application/json");
            try {
                return new JSONArray(responseText(http, 6 * 1024 * 1024));
            } finally { http.disconnect(); }
        }
        JSONArray bookmarks(JSONObject action) throws Exception {
            JSONObject response;
            if(action==null){
                HttpURLConnection http=get("/api/places/bookmarks","application/json");
                try{response=new JSONObject(responseText(http,512*1024));}finally{http.disconnect();}
            }else response=(JSONObject)request("/api/places/bookmarks",action);
            JSONArray ids=response.getJSONArray("placeIds");
            java.util.Set<String> unique=new java.util.HashSet<>();
            if(ids.length()>1000)throw new IOException("Invalid bookmark list");
            for(int index=0;index<ids.length();index++){
                Object value=ids.get(index);
                if(!(value instanceof String)||!((String)value).matches("[A-Za-z0-9_-]{1,180}")||!unique.add((String)value))
                    throw new IOException("Invalid bookmark ID");
            }
            return ids;
        }
        void close(boolean delete, String password) throws Exception {
            JSONObject body = new JSONObject();
            if (delete) body.put("confirmed", true).put("password", password).put("expectedUserId",id);
            JSONObject result = post(connect(delete ? "/api/account/delete" : "/api/account/sign-out"), body);
            if (!result.getBoolean("ok")) throw new IOException("Account update not acknowledged");
        }
    }
    static final String DAILY_AI_LIMIT_MESSAGE = "오늘 AI 생성 이용 한도에 도달했어요. 한국 시간 기준 자정 이후 다시 이용할 수 있어요.";
    static final class Failure extends IOException {
        final int status;
        final String code;
        Failure(int status) { this(status, null); }
        Failure(int status, InputStream error) {
            this.status = status;
            String parsed = "";
            if (status == 429 && error != null) {
                try {
                    String candidate = new JSONObject(readText(error, 4096)).optString("code");
                    if (candidate.matches("[A-Z0-9_]{1,64}")) parsed = candidate;
                } catch (IOException | JSONException ignored) { }
            }
            this.code = parsed;
        }
        boolean isDailyAiLimit() { return status == 429 && "DAILY_AI_LIMIT".equals(code); }
    }

    static volatile Session current;
    private static long sessionRevision;
    private static final String LOCAL_QA_PACKAGE = "kr.moimin.android.localqa";
    private static final String LOCAL_ACCOUNT_PACKAGE = "kr.moimin.android.localaccount";
    private static final String ACCOUNT_PACKAGE = "kr.moimin.android.account";

    static boolean accountOnly(Context app) {
        String installedPackage = app.getPackageName();
        return LOCAL_ACCOUNT_PACKAGE.equals(installedPackage) || ACCOUNT_PACKAGE.equals(installedPackage);
    }

    static synchronized boolean activate(Context app, Session session) {
        sessionRevision++;
        boolean persisted = true;
        try { NativeSessionStore.save(app, session.origin, session.id, session.token); }
        catch (Exception unavailable) {
            NativeSessionStore.clear(app);
            persisted = false;
        }
        current = session;
        return persisted;
    }

    static synchronized void discardSaved(Context app) {
        if (current != null) return;
        sessionRevision++;
        NativeSessionStore.clear(app);
    }

    static synchronized void forgetOnDevice(Context app, Session session) {
        if (current != session) return;
        sessionRevision++;
        NativeSessionStore.clear(app);
    }

    static synchronized void invalidate(Context app, Session session) {
        if (current != session) return;
        forgetOnDevice(app, session);
        current = null;
    }

    static Session restore(Context app, String origin) throws IOException, JSONException {
        final NativeSessionStore.Credential saved;
        final long revision;
        synchronized (NativeAccount.class) {
            if (current != null) return current;
            revision = sessionRevision;
            try {
                saved = NativeSessionStore.read(app, origin);
                if (saved == null) return null;
                if (!saved.token.matches("[a-zA-Z0-9_-]{43}") || !saved.id.equals(UUID.fromString(saved.id).toString()))
                    throw new IOException("Invalid saved login");
            } catch (Exception invalid) {
                NativeSessionStore.clear(app);
                return null;
            }
        }

        Session validated = validateSaved(origin, saved);
        synchronized (NativeAccount.class) {
            if (sessionRevision != revision || current != null) return current;
            if (validated == null) NativeSessionStore.clear(app);
            current = validated;
            return current;
        }
    }

    private static Session validateSaved(String origin, NativeSessionStore.Credential saved) throws IOException, JSONException {
        HttpURLConnection http = authorized(origin, "/api/account/social/session", saved.id, saved.token);
        http.setDoOutput(false);
        http.setRequestMethod("GET");
        http.setConnectTimeout(3500);
        http.setReadTimeout(4500);
        try {
            JSONObject result = new JSONObject(responseText(http, 16384));
            String state = result.getString("state");
            if ("GUEST".equals(state)) return null;
            if (!"SIGNED_IN".equals(state)) throw new IOException("Unknown session state");
            JSONObject user = result.getJSONObject("user");
            if (!saved.id.equals(user.getString("id"))) return null;
            return new Session(origin, new JSONObject().put("token", saved.token).put("user", user));
        } catch (Failure error) {
            if (error.status == 401) return null;
            throw error;
        } finally { http.disconnect(); }
    }

    static String origin(Context app) {
        try (InputStream stream = app.getAssets().open("public-config.json")) {
            JSONObject config = new JSONObject(new String(KoreanSearch.read(stream), StandardCharsets.UTF_8));
            String value = config.optString("apiOrigin");
            if (value.isEmpty() || config.optBoolean("accountOnly") != accountOnly(app)) return "";
            URL url = new URL(value);
            if (url.getHost().isEmpty() || url.getUserInfo() != null || url.getQuery() != null
                    || url.getRef() != null || !url.getPath().isEmpty()) return "";
            String installedPackage = app.getPackageName();
            boolean loopback = LOCAL_QA_PACKAGE.equals(installedPackage) || LOCAL_ACCOUNT_PACKAGE.equals(installedPackage);
            if (loopback) {
                return "http".equals(url.getProtocol()) && "127.0.0.1".equals(url.getHost())
                        && url.getPort() > 0 && url.getPort() <= 65535 ? value : "";
            }
            if ("https".equals(url.getProtocol()) && !url.getHost().matches("(?i)(?:.*\\.)?supabase\\.(?:co|in)\\.?")) return value;
        } catch (Exception unavailable) { /* Release configurations may fail closed. */ }
        return "";
    }
    static Session login(String origin, String email, String password) throws Exception {
        JSONObject body = new JSONObject().put("email",email).put("password",password);
        return new Session(origin, post(open(origin,"/api/account/email/sign-in"),body));
    }
    static JSONArray oauthMethods(String origin) throws IOException, JSONException {
        return new JSONArray(publicGet(origin, "/api/account/social/methods"));
    }
    static JSONArray signupMethods(String origin) throws IOException, JSONException {
        return new JSONArray(publicGet(origin, "/api/account/signup-methods"));
    }
    static String beginEmailSignup(String origin,String email,String name,String password,JSONObject consent) throws IOException, JSONException {
        JSONObject input=new JSONObject().put("email",email).put("displayName",name).put("password",password).put("consent",consent);
        JSONObject result=post(open(origin,"/api/account/email/signup"),input);
        String challenge=result.optString("challenge");
        if(!"VERIFICATION_REQUIRED".equals(result.optString("state"))||!email.equalsIgnoreCase(result.optString("email"))||!challenge.matches("[a-zA-Z0-9_-]{43}"))
            throw new IOException("Invalid signup response");
        return challenge;
    }
    static void resendEmailSignup(String origin,String email,String challenge) throws IOException, JSONException {
        JSONObject input=new JSONObject().put("email",email).put("challenge",challenge);
        if(!post(open(origin,"/api/account/email/verification/resend"),input).optBoolean("ok"))throw new IOException("Signup resend not acknowledged");
    }
    static Session verifyEmailSignup(String origin,String email,String challenge,String code) throws IOException, JSONException {
        JSONObject input=new JSONObject().put("email",email).put("challenge",challenge).put("code",code);
        Session session=new Session(origin,post(open(origin,"/api/account/email/verify"),input));
        if(!"EMAIL".equals(session.provider)||!email.equalsIgnoreCase(session.email))throw new IOException("Signup account mismatch");
        return session;
    }
    static JSONObject oauthPolicies(String origin) throws IOException, JSONException {
        return new JSONObject(publicGet(origin, "/api/account/policies"));
    }
    static JSONObject beginOAuth(String origin, String provider) throws IOException, JSONException {
        return beginOAuth(origin,provider,false);
    }
    static JSONObject beginOAuth(String origin, String provider,boolean signup) throws IOException, JSONException {
        if (!provider.matches("KAKAO|NAVER|GOOGLE|APPLE")) throw new IOException("Invalid provider");
        String path = "/api/account/oauth/" + provider.toLowerCase(java.util.Locale.ROOT) + "/start";
        return post(open(origin, path), new JSONObject().put("returnTo", "/#profile").put("intent", signup?"signup":"login"));
    }
    static JSONObject oauthStatus(String origin, String challenge) throws IOException, JSONException {
        return post(open(origin, "/api/account/oauth/native-status"), new JSONObject().put("challenge", challenge));
    }
    static Session oauthSignup(String origin, String challenge, String provider, JSONObject consent) throws IOException, JSONException {
        JSONObject body = new JSONObject().put("challenge", challenge).put("expectedProvider", provider).put("consent", consent);
        return new Session(origin, post(open(origin, "/api/account/oauth/native-signup"), body));
    }
    private static String publicGet(String origin, String path) throws IOException {
        HttpURLConnection http = open(origin, path);
        http.setDoOutput(false);
        http.setRequestMethod("GET");
        try { return responseText(http, 131072); }
        finally { http.disconnect(); }
    }
    static String requestPasswordReset(String origin, String email, String previousChallenge) throws IOException, JSONException {
        JSONObject body = new JSONObject().put("email",email);
        if (!previousChallenge.isEmpty()) body.put("challenge",previousChallenge);
        JSONObject result = post(open(origin,"/api/account/email/password-reset"),body);
        String challenge = result.getString("challenge");
        if (!result.optBoolean("ok") || !challenge.matches("[a-zA-Z0-9_-]{43}")) throw new IOException("Invalid recovery response");
        return challenge;
    }
    static void resetPassword(String origin, String email, String challenge, String code, String password) throws IOException, JSONException {
        JSONObject body = new JSONObject().put("email",email).put("challenge",challenge).put("code",code).put("password",password);
        if (!post(open(origin,"/api/account/email/password-reset/confirm"),body).optBoolean("ok"))
            throw new IOException("Recovery not acknowledged");
    }
    private static HttpURLConnection authorized(String origin, String path, String id, String token) throws IOException {
        HttpURLConnection http = open(origin, path);
        http.setRequestProperty("Authorization", "Bearer " + token);
        http.setRequestProperty("X-Moimin-Actor", id);
        return http;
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
            return responseText(http, max);
        } finally { http.disconnect(); }
    }
    private static String responseText(HttpURLConnection http, int max) throws IOException {
        int status = http.getResponseCode();
        if (status != 200) throw new Failure(status, status == 429 ? http.getErrorStream() : null);
        return readText(http.getInputStream(), max);
    }
    private static String readText(InputStream stream, int max) throws IOException {
        try (InputStream in = stream; ByteArrayOutputStream raw = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[2048];
            int size;
            while ((size = in.read(chunk)) != -1) {
                if (raw.size()+size > max) throw new IOException("Invalid account response");
                raw.write(chunk,0,size);
            }
            return new String(raw.toByteArray(),StandardCharsets.UTF_8);
        }
    }
}
