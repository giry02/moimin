package kr.moimin.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.*;
import android.widget.*;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** Android owns the location, navigation, route requests and itinerary. The JS SDK only paints the map. */
public final class MeetingMap extends Activity implements LocationListener {
    private static final String ORIGIN = "https://127.0.0.1:5216";
    private static final String PAGE = ORIGIN + "/moimin/native-map.html";
    private static final String EDGE = "https://qefqqfonuljtxocjewkf.supabase.co/functions/v1/";
    private static final String[] NAMES = {"대중교통", "자동차", "도보"};
    private static final String[] LINKS = {"traffic", "car", "walk"};
    private static final int INK = 0xff211f1e, MUTED = 0xff676562;
    private static final int SOFT = 0xfff4f3f1, WHITE = Color.WHITE, MATCH = -1, WRAP = -2;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newFixedThreadPool(2);
    private final TextView[] modes = new TextView[3];
    private final Route[] cache = new Route[3];
    private Future<?> request;
    private String name;
    private double lat, lng;
    private int mode, generation;
    private Location origin;
    private LocationManager gps;
    private boolean waiting, mounted, settingsNeeded;
    private WebView canvas;
    private TextView mapStatus, locate, summary;
    private LinearLayout steps;
    private JSONObject config;
    private String drawing = "null";

    public static void open(Activity source, String name, double lat, double lng) {
        source.startActivity(new Intent(source, MeetingMap.class)
                .putExtra("name", name).putExtra("lat", lat).putExtra("lng", lng));
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        name = getIntent().getStringExtra("name");
        if (name == null || name.trim().isEmpty()) name = "약속 장소";
        lat = getIntent().getDoubleExtra("lat", Double.NaN);
        lng = getIntent().getDoubleExtra("lng", Double.NaN);
        if (state != null) mode = Math.max(0, Math.min(2, state.getInt("mode")));
        try { config = read(getAssets().open("public-config.json"), 64 * 1024); }
        catch (Exception missing) { config = new JSONObject(); }
        gps = (LocationManager)getSystemService(LOCATION_SERVICE);
        getWindow().setStatusBarColor(WHITE);
        getWindow().setNavigationBarColor(WHITE);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        LinearLayout screen = box(false);
        screen.setBackgroundColor(WHITE);
        setContentView(screen);
        LinearLayout heading = box(true);
        heading.setGravity(Gravity.CENTER_VERTICAL);
        TextView back = action("←", 23, INK, WHITE, v -> finish());
        back.setContentDescription("뒤로");
        heading.addView(back, dp(50), dp(54));
        TextView title = text("길찾기", 19, INK, true);
        heading.addView(title, weighted(1));
        TextView external = action("카카오맵  ↗", 14, INK, WHITE, v -> external());
        external.setContentDescription("카카오맵에서 열기");
        heading.addView(external, dp(105), dp(50));
        screen.addView(heading, MATCH, WRAP);
        ScrollView scroll = new ScrollView(this);
        screen.addView(scroll, new LinearLayout.LayoutParams(MATCH, 0, 1));
        LinearLayout body = box(false);
        body.setPadding(dp(17), dp(3), dp(17), dp(20));
        scroll.addView(body, MATCH, WRAP);
        TextView label = text("도착지", 12, 0xffae402a, true);
        body.addView(label);
        TextView place = text(name, 21, INK, true);
        place.setPadding(0, dp(3), 0, dp(13));
        body.addView(place);
        LinearLayout strip = box(true);
        for (int i = 0; i < modes.length; i++) {
            final int index = i;
            modes[i] = action(NAMES[i], 14, INK, SOFT, v -> {
                mode = index;
                styleMode();
                if (origin == null || !fresh(origin) || !authorized()) locate();
                else route();
            });
            LinearLayout.LayoutParams p = weighted(1);
            p.height = dp(46);
            if (i != 0) p.leftMargin = dp(7);
            strip.addView(modes[i], p);
        }
        body.addView(strip, MATCH, WRAP);
        styleMode();
        FrameLayout frame = new FrameLayout(this);
        frame.setBackground(round(SOFT));
        frame.setClipToOutline(true);
        LinearLayout.LayoutParams mapSpace = new LinearLayout.LayoutParams(MATCH,
                dp(Math.min(410, Math.max(225, getResources().getConfiguration().screenHeightDp * 41 / 100))));
        mapSpace.topMargin = dp(12);
        body.addView(frame, mapSpace);
        mapStatus = action("카카오맵을 불러오고 있어요", 14, MUTED, SOFT, null);
        mapStatus.setPadding(dp(18), 0, dp(18), 0);
        frame.addView(mapStatus, MATCH, MATCH);
        summary = text("현재 위치에서 약속 장소까지 경로를 확인해 보세요.", 15, INK, true);
        summary.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        summary.setPadding(0, dp(17), 0, dp(11));
        body.addView(summary, MATCH, WRAP);
        locate = action("현재 위치로 길찾기", 15, WHITE, INK, v -> {
            if (settingsNeeded && !authorized()) {
                try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName()))); }
                catch (ActivityNotFoundException ignored) { settingsNeeded = false; locate(); }
            } else if (settingsNeeded && !providersAvailable()) {
                try { startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)); }
                catch (ActivityNotFoundException ignored) { settingsNeeded = false; locate(); }
            } else locate();
        });
        locate.setMinHeight(dp(48));
        body.addView(locate, MATCH, WRAP);
        steps = box(false);
        body.addView(steps, MATCH, WRAP);
        if (!inKorea(lat, lng)) {
            for (TextView button : modes) button.setEnabled(false);
            mapStatus.setText("위치가 확인되지 않은 장소예요.");
            summary.setText("카카오맵에서 장소 이름을 직접 검색할 수 있어요.");
            locate.setText("카카오맵에서 검색");
            locate.setOnClickListener(v -> external());
            return;
        }
        try { loadCanvas(frame); }
        catch (RuntimeException | LinkageError unavailable) {
            mapStatus.setText("지도를 열 수 없어요. 아래에서 경로를 조회하거나 카카오맵을 이용해 주세요.");
        }
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private LinearLayout.LayoutParams weighted(int n) { return new LinearLayout.LayoutParams(0, WRAP, n); }
    private LinearLayout box(boolean row) {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(row ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        return layout;
    }
    private TextView text(String value, int size, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        t.setLineSpacing(dp(2), 1);
        return t;
    }
    private GradientDrawable round(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(13));
        return shape;
    }
    private TextView action(String value, int size, int color, int bg, View.OnClickListener click) {
        TextView t = text(value, size, color, true);
        t.setGravity(Gravity.CENTER);
        t.setBackground(round(bg));
        if (click != null) t.setOnClickListener(click);
        return t;
    }
    private void styleMode() {
        for (int i = 0; i < modes.length; i++) {
            modes[i].setSelected(i == mode);
            modes[i].setBackground(round(i == mode ? INK : SOFT));
            modes[i].setTextColor(i == mode ? WHITE : MUTED);
        }
    }
    private static boolean inKorea(double lat, double lng) {
        return lat >= 32 && lat <= 40 && lng >= 123 && lng <= 133;
    }
    private void external() {
        String destination = Uri.encode(name) + "," + lat + "," + lng;
        String link = !inKorea(lat, lng) ? "search/" + Uri.encode(name)
                : origin == null || !fresh(origin) || !authorized() ? "to/" + destination
                : "by/" + LINKS[mode] + "/" + Uri.encode("현재 위치") + "," +
                    origin.getLatitude() + "," + origin.getLongitude() + "/" + destination;
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://map.kakao.com/link/" + link))); }
        catch (ActivityNotFoundException unavailable) {
            Toast.makeText(this, "카카오맵이나 브라우저를 설치해 주세요.", Toast.LENGTH_SHORT).show();
        }
    }

    private final Runnable mapTimeout = this::onMapTimeout;
    private void onMapTimeout() {
        if (!mounted) {
            mapStatus.setText("지도를 불러오지 못했어요.\n다시 시도하려면 눌러 주세요.");
            mapStatus.setOnClickListener(v -> {
                mapStatus.setOnClickListener(null);
                mapStatus.setText("카카오맵을 불러오고 있어요");
                canvas.reload();
                handler.postDelayed(mapTimeout, 14000);
            });
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "ClickableViewAccessibility"})
    private void loadCanvas(FrameLayout frame) {
        String key = config.optString("VITE_KAKAO_MAP_JAVASCRIPT_KEY").trim();
        if (!key.matches("[a-zA-Z0-9]{16,80}")) {
            mapStatus.setText("지도를 연결하지 못했어요. 카카오맵에서 열어 주세요.");
            return;
        }
        final byte[] document = html(key).getBytes(StandardCharsets.UTF_8);
        canvas = new WebView(this);
        canvas.setContentDescription("카카오 지도");
        WebSettings settings = canvas.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        canvas.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return !PAGE.equals(r.getUrl().toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                Uri address = request.getUrl();
                if (request.isForMainFrame() && PAGE.equals(address.toString())) {
                    return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(document));
                }
                String host = address.getHost();
                if (!request.isForMainFrame() && "https".equals(address.getScheme()) && host != null &&
                        (host.endsWith(".kakao.com") || host.endsWith(".daumcdn.net")
                         || host.endsWith(".daum.net") || host.endsWith(".kakaocdn.net"))) return null;
                return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            }
        });
        canvas.setWebChromeClient(new WebChromeClient() {
            @Override public void onReceivedTitle(WebView v, String title) {
                if (mounted || !"moimin-ready".equals(title) || isDestroyed() || !PAGE.equals(v.getUrl())) return;
                mounted = true;
                handler.removeCallbacks(mapTimeout);
                mapStatus.setVisibility(View.GONE);
                renderMap();
            }
        });
        canvas.setOnTouchListener((v, event) -> {
            int a = event.getActionMasked();
            v.getParent().requestDisallowInterceptTouchEvent(a != MotionEvent.ACTION_UP && a != MotionEvent.ACTION_CANCEL);
            return false;
        });
        frame.addView(canvas, 0, new FrameLayout.LayoutParams(MATCH, MATCH));
        handler.postDelayed(mapTimeout, 14000);
        canvas.loadUrl(PAGE);
    }
    private void renderMap() {
        if (mounted) canvas.evaluateJavascript("window.drawRoute(" + drawing + ")", null);
    }
    // The page has no Android bridge. It accepts validated geometry only, never account data or API secrets.
    private String html(String key) {
        return "<!doctype html><html><head><meta name='viewport' content='width=device-width, initial-scale=1'>"
            + "<style>body,html,#m{margin:0;width:100%;height:100%;overflow:hidden}"
            + ".pin{background:#ea593e;color:white;padding:6px 10px;font:bold 13px sans-serif;border-radius:16px;box-shadow:0 1px 5px #0004;border:2px solid white}"
            + ".pin.src{background:#222}</style></head><body><div id='m'></div>"
            + "<script src='https://dapi.kakao.com/v2/maps/sdk.js?appkey=" + key + "&amp;autoload=false'></script>"
            + "<script>kakao.maps.load(function(){const k=kakao.maps,pt=p=>new k.LatLng(p[1],p[0]),end=pt([" + lng + "," + lat + "]);"
            + "const map=new k.Map(document.getElementById('m'),{center:end,level:4});let overlays=[];"
            + "function pin(p,src){overlays.push(new k.CustomOverlay({map,position:p,yAnchor:.5,zIndex:4,"
            + "content:src?'<div class=\"pin src\">출발</div>':'<div class=\"pin\">도착</div>'}));}"
            + "window.drawRoute=function(r){overlays.forEach(v=>v.setMap(null));overlays=[];pin(end,false);"
            + "if(!r){map.setLevel(4);map.setCenter(end);return;}const box=new k.LatLngBounds(),start=pt(r.start);"
            + "pin(start,true);box.extend(start);box.extend(end);"
            + "r.lines.forEach(line=>{const path=line.points.map(pt);path.forEach(p=>box.extend(p));"
            + "overlays.push(new k.Polyline({map,path,strokeWeight:line.walk?4:6,strokeOpacity:.94,strokeStyle:line.walk?'shortdash':'solid',strokeColor:line.color}));});"
            + "map.setBounds(box,38,34,38,34);};"
            + "window.addEventListener('resize',()=>map.relayout());"
            + "k.event.addListener(map,'tilesloaded',()=>{document.title='moimin-ready';});"
            + "pin(end,false);});</script></body></html>";
    }

    private boolean authorized() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }
    private boolean providersAvailable() {
        return gps != null && (gps.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                gps.isProviderEnabled(LocationManager.NETWORK_PROVIDER));
    }
    private boolean fresh(Location location) {
        long age = SystemClock.elapsedRealtimeNanos() - location.getElapsedRealtimeNanos();
        return age >= 0 && age < 120000000000L;
    }
    private final Runnable timeout = () -> {
        stopLocating();
        summary.setText("현재 위치를 찾지 못했어요. 창가나 실외에서 다시 시도해 주세요.");
    };
    private void stopLocating() {
        if (waiting) {
            waiting = false;
            handler.removeCallbacks(timeout);
            try { gps.removeUpdates(this); } catch (SecurityException ignored) { }
        }
        locate.setEnabled(true);
        locate.setText(origin == null ? "현재 위치로 길찾기" : "현재 위치 다시 조회");
    }
    @SuppressLint("MissingPermission")
    private void locate() {
        if (waiting) return;
        settingsNeeded = false;
        cancelRoute();
        origin = null;
        for (int i = 0; i < cache.length; i++) cache[i] = null;
        if (!authorized()) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, 41);
            return;
        }
        if (!providersAvailable()) {
            summary.setText("기기의 위치 기능을 켜고 다시 시도해 주세요.");
            locate.setText("위치 설정 열기");
            settingsNeeded = true;
            return;
        }
        summary.setText("현재 위치를 찾고 있어요…");
        locate.setEnabled(false);
        locate.setText("위치 확인 중");
        waiting = true;
        handler.postDelayed(timeout, 15000);
        Location recent = null;
        for (String provider : gps.getProviders(true)) {
            if (!"gps".equals(provider) && !"network".equals(provider) && !"fused".equals(provider)) continue;
            try {
                Location known = gps.getLastKnownLocation(provider);
                if (known != null && fresh(known)
                        && (recent == null || known.getElapsedRealtimeNanos() > recent.getElapsedRealtimeNanos())) recent = known;
                gps.requestLocationUpdates(provider, 1000, 0, this, Looper.getMainLooper());
            } catch (SecurityException | IllegalArgumentException ignored) { }
        }
        if (recent != null && SystemClock.elapsedRealtimeNanos()-recent.getElapsedRealtimeNanos()<10000000000L &&
                (!recent.hasAccuracy() || recent.getAccuracy() <= 200 || !gps.isProviderEnabled(LocationManager.GPS_PROVIDER)))
            onLocationChanged(recent);
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (code != 41) return;
        if (authorized()) locate();
        else {
            settingsNeeded = !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION);
            locate.setText(settingsNeeded ? "위치 권한 설정" : "위치 권한 허용");
            summary.setText("현재 위치로 길을 찾으려면 위치 권한이 필요해요. 목적지는 지도에서 볼 수 있어요.");
        }
    }
    @Override public void onLocationChanged(Location location) {
        if (!waiting || !fresh(location) || SystemClock.elapsedRealtimeNanos()-location.getElapsedRealtimeNanos()>10000000000L) return;
        stopLocating();
        if (!inKorea(location.getLatitude(), location.getLongitude())) {
            summary.setText("국내 경로만 조회할 수 있어요. 출발 위치를 다시 확인해 주세요.");
            return;
        }
        origin = location;
        locate.setText("현재 위치 다시 조회");
        route();
    }
    @Override public void onProviderDisabled(String name) { }
    @Override public void onProviderEnabled(String name) { }
    @Override public void onStatusChanged(String name, int status, Bundle data) { }
    private void cancelRoute() {
        generation++;
        if (request != null) request.cancel(true);
        steps.removeAllViews();
        drawing = "null";
        renderMap();
    }
    private void route() {
        cancelRoute();
        if (cache[mode] != null) { display(cache[mode]); return; }
        final int token = generation, choice = mode;
        final double y = origin.getLatitude(), x = origin.getLongitude();
        summary.setText(NAMES[choice] + " 경로를 찾고 있어요…");
        request = worker.submit(() -> {
            try {
                Route found = fetch(choice, y, x);
                runOnUiThread(() -> {
                    if (token != generation || isDestroyed()) return;
                    cache[choice] = found;
                    display(found);
                });
            } catch (Exception failure) {
                String message = failure instanceof RouteFailure ? failure.getMessage()
                        : "경로를 불러오지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.";
                runOnUiThread(() -> { if (token == generation && !isDestroyed()) summary.setText(message); });
            }
        });
    }
    private static final class RouteFailure extends IOException {
        RouteFailure(String message) { super(message); }
    }
    private static final class Route {
        String summary, mapData;
        JSONArray steps;
    }
    private static JSONObject read(InputStream stream, int limit) throws IOException, JSONException {
        try (InputStream in = stream; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] block = new byte[8192];
            int count;
            while ((count = in.read(block)) != -1) {
                if (bytes.size() + count > limit) throw new IOException("Response too large");
                bytes.write(block, 0, count);
            }
            return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
        }
    }
    private Route fetch(int choice, double y, double x) throws Exception {
        boolean drive = choice == 1;
        String endpoint = config.optString(drive ? "VITE_KAKAO_ROUTE_ENDPOINT" : "VITE_PLACE_DIRECTIONS_ENDPOINT").trim();
        if (!endpoint.equals(EDGE + (drive ? "moimin-day-route" : "moimin-place-directions")))
            throw new RouteFailure("길찾기 서비스가 연결되지 않았어요. 카카오맵에서 확인해 주세요.");
        JSONObject from = new JSONObject().put("lat", y).put("lng", x);
        JSONObject to = new JSONObject().put("lat", lat).put("lng", lng);
        JSONObject body = new JSONObject();
        if (drive) body.put("stops", new JSONArray().put(from.put("id", "origin")).put(to.put("id", "destination")));
        else body.put("mode", choice == 0 ? "transit" : "walking").put("origin", from).put("destination", to);
        HttpURLConnection http = (HttpURLConnection)new URL(endpoint).openConnection();
        http.setConnectTimeout(8500);
        http.setReadTimeout(14000);
        http.setUseCaches(false);
        http.setInstanceFollowRedirects(false);
        http.setRequestMethod("POST");
        http.setRequestProperty("Content-Type", "application/json");
        http.setRequestProperty("Accept", "application/json");
        http.setRequestProperty("Origin", ORIGIN);
        http.setDoOutput(true);
        JSONObject result;
        try {
            byte[] requestBody = body.toString().getBytes(StandardCharsets.UTF_8);
            http.setFixedLengthStreamingMode(requestBody.length);
            try (OutputStream out = http.getOutputStream()) { out.write(requestBody); }
            int status = http.getResponseCode();
            if (status == 404) throw new RouteFailure(NAMES[choice] + " 경로가 없어요. 다른 이동 수단을 선택해 주세요.");
            if (status == 429) throw new RouteFailure("길찾기 요청이 많아요. 잠시 후 다시 시도해 주세요.");
            if (status != 200) throw new RouteFailure("길찾기 서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
            result = read(http.getInputStream(), 4 * 1024 * 1024);
        } finally { http.disconnect(); }
        return normalize(choice, y, x, result);
    }
    private static JSONArray checkLine(JSONArray line) throws JSONException {
        if (line.length() < 2 || line.length() > 20000) throw new JSONException("Invalid line");
        for (int i=0; i<line.length(); i++) {
            JSONArray point = line.getJSONArray(i);
            if (point.length() != 2 || !(point.get(0) instanceof Number) || !(point.get(1) instanceof Number) ||
                !inKorea(point.getDouble(1), point.getDouble(0))) throw new JSONException("Invalid coordinates");
        }
        return line;
    }
    private static String won(int n) { return String.format(Locale.KOREA, "%,d원", n); }
    private Route normalize(int choice, double y, double x, JSONObject data) throws JSONException {
        boolean drive = choice == 1;
        if (!(drive ? "KAKAO" : "kakao").equals(data.getString("provider"))) throw new JSONException("Provider");
        JSONArray geometry = checkLine(data.getJSONArray(drive ? "coordinates" : "geometry"));
        double meters, minutes;
        if (drive) {
            JSONArray legs = data.getJSONArray("legs");
            JSONObject leg = legs.getJSONObject(0);
            if (legs.length() != 1 || !"origin".equals(leg.getString("fromId")) ||
                    !"destination".equals(leg.getString("toId"))) throw new JSONException("Leg");
            meters = data.getDouble("distanceKm") * 1000;
            minutes = leg.getDouble("minutes");
        } else {
            if (!(choice == 0 ? "transit" : "walking").equals(data.optString("mode", "walking")))
                throw new JSONException("Mode");
            meters = data.getDouble("distanceMeters");
            minutes = data.getDouble("durationSeconds") / 60;
        }
        if (!(meters > 0 && meters <= 1500000 && minutes >= 0 && minutes <= 10080)) throw new JSONException("Range");
        Route route = new Route();
        String distance = meters < 1000 ? Math.round(meters) + "m" : String.format(Locale.KOREA, "%.1fkm", meters / 1000);
        route.summary = NAMES[choice] + " 약 " + Math.max(1, (int)Math.ceil(minutes)) + "분  ·  " + distance;
        if (choice == 0) {
            if (data.has("transfers")) route.summary += "  ·  환승 " + data.getInt("transfers") + "회";
            JSONObject range = data.optJSONObject("fareRangeKrw");
            if (data.has("fareKrw")) route.summary += "\n예상 요금 " + won(data.getInt("fareKrw"));
            else if (range != null) {
                int low = range.getInt("min"), high = range.getInt("max");
                route.summary += "\n예상 요금 " + won(low) + (low == high ? "" : " ~ " + won(high));
            }
        }
        route.steps = data.optJSONArray("steps");
        JSONArray lines = new JSONArray();
        if (route.steps != null && route.steps.length() > 128) throw new JSONException("Steps");
        boolean transit = false;
        if (choice == 0 && route.steps != null) {
            for (int i = 0; i < route.steps.length(); i++) {
                JSONObject step = route.steps.getJSONObject(i);
                String kind = step.getString("mode");
                boolean walk = "WALKING".equals(kind);
                transit |= "BUS".equals(kind) || "SUBWAY".equals(kind);
                JSONArray points = step.getJSONArray("geometry");
                if (points.length() < 2) continue;
                lines.put(new JSONObject().put("points", checkLine(points)).put("walk", walk)
                        .put("color", walk ? "#5b6765" : "SUBWAY".equals(kind) ? "#7358b1" : "#276ce8"));
            }
        }
        if (choice == 0 && !transit) throw new JSONException("Transit steps");
        if (lines.length() == 0) lines.put(new JSONObject().put("points", geometry)
                .put("color", choice == 2 ? "#228061" : "#276ce8"));
        route.mapData = new JSONObject().put("start", new JSONArray().put(x).put(y)).put("lines", lines).toString();
        return route;
    }
    private void display(Route result) {
        drawing = result.mapData;
        renderMap();
        summary.setText(result.summary);
        if (origin.hasAccuracy() && origin.getAccuracy() > 150) {
            TextView approximation = text("대략적인 위치 기준이에요. 정확한 위치를 켜면 출발지를 더 정확히 찾을 수 있어요.", 13, MUTED, false);
            approximation.setPadding(0, dp(11), 0, 0);
            steps.addView(approximation);
        }
        if (result.steps == null) return;
        for (int i = 0; i < result.steps.length(); i++) {
            JSONObject step = result.steps.optJSONObject(i);
            if (step == null) continue;
            String kind = step.optString("mode");
            String type = "BUS".equals(kind) ? "버스" : "SUBWAY".equals(kind) ? "지하철" : "도보";
            JSONArray vehicles = step.optJSONArray("vehicles");
            if (vehicles != null && vehicles.length() > 0) {
                java.util.Set<String> names = new java.util.LinkedHashSet<>();
                for (int j = 0; j < vehicles.length(); j++) {
                    String name = vehicles.optString(j).trim();
                    if (!name.isEmpty()) names.add(name);
                }
                if (!names.isEmpty()) type = android.text.TextUtils.join(", ",names);
            }
            int min = (int)Math.ceil(step.optDouble("durationSeconds", 0) / 60);
            TextView main = text((i+1) + "   " + type + (min > 0 ? "   ·   " + min + "분" : ""), 15, INK, true);
            main.setPadding(0, dp(16), 0, dp(4));
            steps.addView(main);
            String detail = step.optString("guidance");
            if (!step.optString("from").isEmpty() && !step.optString("to").isEmpty()) {
                String start=step.optString("from"), end=step.optString("to");
                detail = start + " → " + end + (detail.isEmpty() || detail.contains(start) && detail.contains(end) ? "" : "\n" + detail);
            }
            TextView desc = text(detail, 14, MUTED, false);
            desc.setPadding(dp(22), 0, 0, dp(12));
            steps.addView(desc);
            View border = new View(this);
            border.setBackgroundColor(SOFT);
            steps.addView(border, MATCH, dp(1));
        }
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        state.putInt("mode", mode);
        super.onSaveInstanceState(state);
    }
    @Override protected void onStop() {
        if (waiting) {
            stopLocating();
            summary.setText("경로를 확인하려면 현재 위치를 다시 조회해 주세요.");
        }
        super.onStop();
    }
    @Override protected void onDestroy() {
        generation++;
        handler.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        if (canvas != null) {
            if (canvas.getParent() instanceof ViewGroup) ((ViewGroup)canvas.getParent()).removeView(canvas);
            canvas.stopLoading();
            canvas.destroy();
        }
        super.onDestroy();
    }
}
