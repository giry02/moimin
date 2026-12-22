package kr.moimin.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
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
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.*;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** Native route map, current location, and step-by-step directions. */
public final class MeetingMap extends Activity implements LocationListener {
    private static final String DAY_STOPS = "dayStops";
    private static final int MAX_DAY_STOPS = 32;
    private static final long LOCATION_TIMEOUT_MS = 15_000;
    private static final long GPS_PREFERENCE_MS = 3_000;
    private static final long FOREGROUND_GPS_INTERVAL_MS = 1_000;
    private static final long MAX_FIX_DELIVERY_AGE_NS = 10_000_000_000L;
    private static final float MIN_CONFLICT_DISTANCE_METERS = 1_000;
    private static final int MAX_TRANSIT_ROUTES = 5;
    private static final String TIMING_TAG = "MoiminDirections";
    private static final String START_DIRECTIONS = "현재 위치로 경로 보기";
    private static final String REFRESH_DIRECTIONS = "현재 위치로 다시 조회";
    private static final String[] NAMES = {"대중교통", "자동차", "도보"};
    private static final String[] MODE_ICONS = {"trainfront", "car", "footprints"};
    private static final String[] LINKS = {"traffic", "car", "walk"};
    private static final int INK = NativeUi.INK, MUTED = NativeUi.GRAY, SOFT = NativeUi.LIGHT,
            WHITE = NativeUi.WHITE, LINE = NativeUi.LINE, PAPER = NativeUi.PAPER, MATCH = -1, WRAP = -2;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newFixedThreadPool(2);
    private final LinearLayout[] modes = new LinearLayout[NAMES.length];
    private final Route[][] cache = new Route[3][];
    private Future<?> request;
    private Route selectedRoute;
    private boolean routePending, resumeLocationAfterConfiguration;
    private String name;
    private double lat, lng;
    private int mode, generation;
    private Location origin, cachedOrigin, fallbackFix, recentGpsReference;
    private LocationManager gps;
    private boolean warmingGps;
    // Keep the platform GPS provider warm only while the route screen is visible.
    // No coordinates from this listener are stored or sent to a routing service.
    private final LocationListener warmGpsListener = new LocationListener() {
        @Override public void onLocationChanged(Location location) { }
        @Override public void onProviderDisabled(String provider) { }
        @Override public void onProviderEnabled(String provider) { }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
    };
    private long lookupStartedNs;
    private boolean waiting, settingsNeeded, preferGps;
    private NativeMapSurface canvas;
    private FrameLayout mapFrame;
    private View mapStatus;
    private TextView locate, summary, originStatus, routeNotice, locationDisclosure;
    private ProgressBar originLoading, routeLoading, dayRouteLoading;
    private LinearLayout routeNoticeRow, transitOptions, steps;
    private NativeAccount.Session account;
    private JSONArray dayStops;
    private JSONArray dayRoadGeometry;
    private String dayRouteSummary;
    private Boolean retainedDayPlayback;

    public static void open(Activity source, String name, double lat, double lng) {
        source.startActivity(new Intent(source, MeetingMap.class)
                .putExtra("name", name).putExtra("lat", lat).putExtra("lng", lng));
    }

    public static void openDay(Activity source, String title, JSONArray stops) {
        JSONArray places = new JSONArray();
        if (stops != null) {
            for (int i = 0; i < stops.length() && places.length() < MAX_DAY_STOPS; i++) {
                JSONObject stop = stops.optJSONObject(i);
                if (stop == null) continue;
                double lat = stop.optDouble("lat"), lng = stop.optDouble("lng");
                if (!inKorea(lat, lng)) continue;
                String name = stop.optString("name", stop.optString("title")).trim();
                if (name.isEmpty()) name = "장소 " + (places.length() + 1);
                if (name.length() > 100) name = name.substring(0, 100);
                try { places.put(new JSONObject().put("lat", lat).put("lng", lng).put("name", name)); }
                catch (JSONException invalid) { continue; }
            }
        }
        source.startActivity(new Intent(source, MeetingMap.class)
                .putExtra("name", title).putExtra(DAY_STOPS, places.toString()));
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (getIntent().hasExtra(DAY_STOPS)) {
            try { dayStops = new JSONArray(getIntent().getStringExtra(DAY_STOPS)); }
            catch (JSONException invalid) { dayStops = new JSONArray(); }
        }
        name = getIntent().getStringExtra("name");
        if (name == null || name.trim().isEmpty()) name = dayStops == null ? "약속 장소" : "DAY 동선";
        lat = getIntent().getDoubleExtra("lat", Double.NaN);
        lng = getIntent().getDoubleExtra("lng", Double.NaN);
        if (state != null) mode = Math.max(0, Math.min(2, state.getInt("mode")));
        account = NativeAccount.current;
        gps = (LocationManager)getSystemService(LOCATION_SERVICE);
        MapSession previous = getLastNonConfigurationInstance() instanceof MapSession
                ? (MapSession)getLastNonConfigurationInstance() : null;
        // A configuration rebuild must use the same authenticated session and permissions.
        if (previous != null && previous.account != account) previous = null;
        if (previous != null && dayStops != null) {
            dayRoadGeometry = previous.dayRoadGeometry;
            dayRouteSummary = previous.dayRouteSummary;
            retainedDayPlayback = previous.dayPlayback;
        } else if (previous != null && account != null && authorized()) {
            origin = previous.origin;
            cachedOrigin = previous.cachedOrigin;
            System.arraycopy(previous.cache, 0, cache, 0, cache.length);
        }
        getWindow().setStatusBarColor(PAPER);
        getWindow().setNavigationBarColor(PAPER);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        FrameLayout window = new FrameLayout(this);
        window.setBackgroundColor(PAPER);
        LinearLayout screen = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(MeasureSpec.getSize(widthSpec), dp(460));
                super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), heightSpec);
            }
        };
        screen.setOrientation(LinearLayout.VERTICAL);
        window.addView(screen, new FrameLayout.LayoutParams(MATCH, MATCH, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        setContentView(window);
        SafeInsets.apply(getWindow(), window);
        LinearLayout heading = box(true);
        heading.setGravity(Gravity.CENTER_VERTICAL);
        heading.setPadding(dp(16), dp(10), dp(16), dp(10));
        LinearLayout titles = box(false);
        titles.addView(text(dayStops == null ? "길찾기" : name, 18, INK, true));
        if (dayStops == null) {
            TextView destination = text(name, 13, MUTED, false);
            destination.setPadding(0, dp(4), dp(8), 0);
            titles.addView(destination, MATCH, WRAP);
        }
        heading.addView(titles, weighted(1));
        ImageView close = new ImageView(this);
        close.setImageDrawable(icon("x", MUTED, 18));
        close.setScaleType(ImageView.ScaleType.CENTER);
        close.setBackground(shape(WHITE, LINE, 22));
        close.setContentDescription("닫기");
        close.setOnClickListener(v -> finish());
        heading.addView(close, dp(44), dp(44));
        screen.addView(heading, MATCH, WRAP);
        separator(screen);
        ScrollView scroll = new ScrollView(this);
        scroll.setVerticalScrollBarEnabled(false);
        screen.addView(scroll, new LinearLayout.LayoutParams(MATCH, 0, 1));
        LinearLayout body = box(false);
        body.setPadding(dp(16), dp(16), dp(16), dp(24));
        scroll.addView(body, MATCH, WRAP);
        if (dayStops != null) {
            showDayScreen(body);
            return;
        }
        LinearLayout originCard = box(true);
        originCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        originCard.setBackground(shape(SOFT, 0, 10));
        ImageView originIcon = new ImageView(this);
        originIcon.setImageDrawable(icon("locatefixed", INK, 19));
        LinearLayout.LayoutParams originIconSize = new LinearLayout.LayoutParams(dp(19), dp(19));
        originIconSize.rightMargin = dp(10);
        originCard.addView(originIcon, originIconSize);
        LinearLayout originLabels = box(false);
        originLabels.addView(text("현재 위치", 14, INK, true));
        originStatus = text("출발지", 12, MUTED, false);
        LinearLayout originRow = box(true);
        originRow.setGravity(Gravity.CENTER_VERTICAL);
        originRow.setPadding(0, dp(3), 0, 0);
        originLoading = NativeUi.spinner(this, 16);
        originLoading.setVisibility(View.GONE);
        LinearLayout.LayoutParams originLoadingSize = new LinearLayout.LayoutParams(dp(16), dp(16));
        originLoadingSize.rightMargin = dp(7);
        originRow.addView(originLoading, originLoadingSize);
        originRow.addView(originStatus, weighted(1));
        originLabels.addView(originRow, MATCH, WRAP);
        originCard.addView(originLabels, weighted(1));
        body.addView(originCard, MATCH, WRAP);
        LinearLayout strip = box(true);
        for (int i = 0; i < modes.length; i++) {
            final int index = i;
            LinearLayout button = box(true);
            button.setGravity(Gravity.CENTER);
            button.setPadding(dp(4), 0, dp(4), 0);
            button.setContentDescription(NAMES[i]);
            ImageView modeIcon = new ImageView(this);
            modeIcon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            LinearLayout.LayoutParams iconSize = new LinearLayout.LayoutParams(dp(17), dp(17));
            iconSize.rightMargin = dp(4);
            button.addView(modeIcon, iconSize);
            TextView modeLabel = text(NAMES[i], 14, INK, true);
            modeLabel.setMaxLines(1);
            modeLabel.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            button.addView(modeLabel, WRAP, WRAP);
            button.setOnClickListener(v -> {
                mode = index;
                styleMode();
                locate(false);
            });
            modes[i] = button;
            LinearLayout.LayoutParams p = weighted(1);
            p.height = dp(44);
            if (i != 0) p.leftMargin = dp(6);
            strip.addView(modes[i], p);
        }
        addSection(body, strip, 12);
        locationDisclosure = text("", 12, MUTED, false);
        addSection(body, locationDisclosure, 12);
        styleMode();
        locate = action(START_DIRECTIONS, 14, WHITE, INK, v -> {
            if (settingsNeeded && !authorized()) {
                try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName()))); }
                catch (ActivityNotFoundException ignored) { settingsNeeded = false; locate(); }
            } else if (settingsNeeded && !providersAvailable()) {
                try { startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)); }
                catch (ActivityNotFoundException ignored) { settingsNeeded = false; locate(); }
            } else locate();
        });
        locate.setMinHeight(dp(44));
        addSection(body, locate, 8);
        routeNoticeRow = box(true);
        routeNoticeRow.setGravity(Gravity.CENTER_VERTICAL);
        routeNoticeRow.setVisibility(View.GONE);
        routeLoading = NativeUi.spinner(this, 18);
        routeLoading.setVisibility(View.GONE);
        LinearLayout.LayoutParams routeLoadingSize = new LinearLayout.LayoutParams(dp(18), dp(18));
        routeLoadingSize.rightMargin = dp(8);
        routeNoticeRow.addView(routeLoading, routeLoadingSize);
        routeNotice = text("", 12, MUTED, false);
        routeNotice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        routeNoticeRow.addView(routeNotice, weighted(1));
        addSection(body, routeNoticeRow, 8);
        FrameLayout frame = makeMapFrame(body);
        summary = text("", 14, INK, true);
        summary.setVisibility(View.GONE);
        summary.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        addSection(body, summary, 12);
        transitOptions = box(false);
        transitOptions.setVisibility(View.GONE);
        body.addView(transitOptions, MATCH, WRAP);
        steps = box(false);
        body.addView(steps, MATCH, WRAP);
        LinearLayout links = box(false);
        addSection(body, links, 12);
        separator(links);
        links.addView(externalLink("카카오맵에서 자세히 보기", v -> external()), WRAP, WRAP);
        links.addView(externalLink("네이버 지도에서 찾기", v -> externalNaver()), WRAP, WRAP);
        if (!inKorea(lat, lng)) {
            for (LinearLayout button : modes) button.setEnabled(false);
            frame.setVisibility(View.GONE);
            locate.setVisibility(View.GONE);
            notice("앱 안에서 길을 찾으려면 목적지의 지도 위치가 확인되어야 해요.");
            return;
        }
        if (account == null) {
            for (LinearLayout button : modes) button.setEnabled(false);
            notice("앱에서 길찾기를 이용하려면 먼저 로그인해 주세요.");
            locate.setVisibility(View.GONE);
        }
        try { loadCanvas(frame); }
        catch (RuntimeException | LinkageError unavailable) {
            frame.removeView(mapStatus);
            TextView unavailableMessage = text("지도를 열 수 없어요. 아래에서 경로를 조회하거나 카카오맵을 이용해 주세요.", 14, MUTED, false);
            unavailableMessage.setGravity(Gravity.CENTER);
            unavailableMessage.setPadding(dp(18), 0, dp(18), 0);
            frame.addView(unavailableMessage, MATCH, MATCH);
        }
        if (previous != null && account != null) restoreRouteScreen(previous);
    }

    private FrameLayout makeMapFrame(LinearLayout body) {
        FrameLayout frame = new FrameLayout(this);
        mapFrame = frame;
        frame.setBackground(shape(SOFT, LINE, 10));
        frame.setClipToOutline(true);
        frame.setForeground(shape(0, LINE, 10));
        LinearLayout.LayoutParams mapSize = new LinearLayout.LayoutParams(MATCH,
                dp(mapHeight(false)));
        mapSize.topMargin = dayStops == null ? dp(12) : 0;
        body.addView(frame, mapSize);
        mapStatus = NativeUi.loadingRow(this, "지도 불러오는 중…");
        frame.addView(mapStatus, new FrameLayout.LayoutParams(MATCH, WRAP, Gravity.CENTER));
        return frame;
    }

    private void showDayScreen(LinearLayout body) {
        if (dayStops.length() == 0) {
            body.addView(text("이 날은 지도 위치가 확인된 장소가 없어요.", 15, MUTED, false));
            return;
        }
        JSONObject first = dayStops.optJSONObject(0);
        lat = first.optDouble("lat");
        lng = first.optDouble("lng");
        FrameLayout frame = makeMapFrame(body);
        loadCanvas(frame);
        canvas.setContentDescription("하루 동선 지도. 장소를 방문 순서대로 번호로 표시");
        canvas.showDay(dayStops, dayRoadGeometry);
        if (retainedDayPlayback != null) canvas.setDayPlayback(retainedDayPlayback);

        int count = dayStops.length();
        summary = text(count < 2 ? "방문 장소 1곳" : dayRouteSummary != null ? dayRouteSummary
                : "카카오 자동차 경로를 찾고 있어요…", 14, INK, true);
        summary.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        LinearLayout dayRouteStatus = box(true);
        dayRouteStatus.setGravity(Gravity.CENTER_VERTICAL);
        dayRouteStatus.setPadding(0, dp(17), 0, dp(11));
        dayRouteLoading = NativeUi.spinner(this, 18);
        dayRouteLoading.setVisibility(count > 1 && account != null && dayRouteSummary == null ? View.VISIBLE : View.GONE);
        LinearLayout.LayoutParams dayRouteLoadingSize = new LinearLayout.LayoutParams(dp(18), dp(18));
        dayRouteLoadingSize.rightMargin = dp(8);
        dayRouteStatus.addView(dayRouteLoading, dayRouteLoadingSize);
        dayRouteStatus.addView(summary, weighted(1));
        body.addView(dayRouteStatus, MATCH, WRAP);
        if (count > 1) {
            TextView play = action(canvas.dayPlaybackRequested() ? "동선 일시정지" : "동선 재생", 14, INK, WHITE, null);
            play.setOnClickListener(view -> {
                if (!canvas.setDayPlayback(!canvas.dayPlaybackRequested())) {
                    canvas.setDayPlayback(false);
                    Toast.makeText(this, "재생할 이동 구간이 없거나 애니메이션이 꺼져 있어요.", Toast.LENGTH_SHORT).show();
                }
                play.setText(canvas.dayPlaybackRequested() ? "동선 일시정지" : "동선 재생");
            });
            play.setMinHeight(dp(44));
            play.setPadding(dp(12), 0, dp(12), 0);
            body.addView(play, WRAP, WRAP);
        }
        for (int i = 0; i < count; i++) {
            JSONObject stop = dayStops.optJSONObject(i);
            TextView row = text((i + 1) + "   " + stop.optString("name"), 15, INK, i == 0);
            row.setPadding(0, dp(12), 0, dp(10));
            body.addView(row);
            View separator = new View(this);
            separator.setBackgroundColor(SOFT);
            body.addView(separator, MATCH, dp(1));
        }
        if (count > 1) {
            if (account != null) { if (dayRouteSummary == null) requestDayRoute(); }
            else summary.setText("방문 순서를 직선으로 표시했어요. 자동차 경로는 서버 계정으로 로그인 후 볼 수 있어요.");
        }
    }

    private void requestDayRoute() {
        request = worker.submit(() -> {
            try {
                String endpoint = "/api/routes/day";
                JSONArray stops = new JSONArray();
                for (int i = 0; i < dayStops.length(); i++) {
                    JSONObject place = dayStops.getJSONObject(i);
                    stops.put(new JSONObject().put("id", "day-" + i).put("lat", place.getDouble("lat")).put("lng", place.getDouble("lng")));
                }
                JSONObject data = postRoute(endpoint, new JSONObject().put("stops", stops), "자동차");
                if (!"KAKAO".equals(data.optString("provider"))) throw new JSONException("Invalid DAY provider");
                JSONArray legs = data.getJSONArray("legs");
                if (legs.length() != stops.length() - 1) throw new JSONException("Invalid DAY legs");
                double minutes = 0;
                for (int i = 0; i < legs.length(); i++) {
                    JSONObject leg = legs.getJSONObject(i);
                    if (!("day-" + i).equals(leg.optString("fromId")) || !("day-" + (i + 1)).equals(leg.optString("toId"))) {
                        throw new JSONException("Invalid DAY stops");
                    }
                    double legMinutes = leg.optDouble("minutes");
                    if (!(legMinutes >= 0 && legMinutes <= 10080)) throw new JSONException("Invalid DAY time");
                    minutes += legMinutes;
                }
                double distance = data.optDouble("distanceKm");
                if (!(distance > 0 && distance < 1500)) throw new JSONException("Invalid DAY distance");
                JSONArray geometry = checkLine(data.getJSONArray("coordinates"));
                String result = String.format(Locale.KOREA, "카카오 자동차 경로 · %.1fkm · 약 %d분", distance, Math.max(1, (int)Math.ceil(minutes)));
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    dayRoadGeometry = geometry;
                    dayRouteSummary = result;
                    canvas.showDay(dayStops, dayRoadGeometry);
                    dayRouteLoading.setVisibility(View.GONE);
                    summary.setText(result);
                });
            } catch (Exception unavailable) {
                runOnUiThread(() -> {
                    if (!isDestroyed() && !isFinishing()) {
                        dayRouteLoading.setVisibility(View.GONE);
                        dayRouteSummary = "자동차 경로를 불러오지 못해 방문 순서를 직선으로 표시했어요.";
                        summary.setText(dayRouteSummary);
                    }
                });
            }
        });
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private int mapHeight(boolean hasRoute) {
        int screenHeight = getResources().getConfiguration().screenHeightDp;
        if (dayStops != null) return 220;
        return hasRoute ? Math.min(400, Math.max(240, screenHeight * 46 / 100))
                : Math.min(260, Math.max(175, screenHeight * 34 / 100));
    }
    private void resizeMap(boolean hasRoute) {
        ViewGroup.LayoutParams size = mapFrame.getLayoutParams();
        int height = dp(mapHeight(hasRoute));
        if (size.height == height) return;
        size.height = height;
        mapFrame.setLayoutParams(size);
    }
    private void addSection(LinearLayout parent, View view, int gap) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH, WRAP);
        params.topMargin = dp(gap);
        parent.addView(view, params);
    }
    private void separator(LinearLayout parent) {
        View line = new View(this);
        line.setBackgroundColor(LINE);
        parent.addView(line, MATCH, dp(1));
    }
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
        t.setIncludeFontPadding(false);
        t.setLetterSpacing(-.015f);
        if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        t.setLineSpacing(dp(3), 1);
        return t;
    }
    private GradientDrawable shape(int color, int outline, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        if (outline != 0) shape.setStroke(dp(1), outline);
        return shape;
    }
    @SuppressLint("DiscouragedApi")
    private Drawable icon(String key, int color, int size) {
        int id = getResources().getIdentifier("ic_" + key, "drawable", getPackageName());
        if (id == 0) return null;
        Drawable drawable = getDrawable(id).mutate();
        drawable.setTint(color);
        drawable.setBounds(0, 0, dp(size), dp(size));
        return drawable;
    }
    private TextView action(String value, int size, int color, int bg, View.OnClickListener click) {
        TextView t = text(value, size, color, true);
        t.setGravity(Gravity.CENTER);
        t.setBackground(shape(bg, bg == WHITE ? LINE : 0, 9));
        if (click != null) t.setOnClickListener(click);
        return t;
    }
    private TextView externalLink(String label, View.OnClickListener open) {
        TextView view = text(label, 13, INK, true);
        view.setGravity(Gravity.CENTER_VERTICAL);
        view.setMinHeight(dp(44));
        view.setPaintFlags(view.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
        view.setCompoundDrawables(null, null, icon("arrowupright", INK, 16), null);
        view.setCompoundDrawablePadding(dp(5));
        view.setOnClickListener(open);
        return view;
    }
    private void styleMode() {
        for (int i = 0; i < modes.length; i++) {
            boolean active = i == mode;
            int tint = active ? WHITE : INK;
            LinearLayout button = modes[i];
            button.setSelected(active);
            button.setBackground(shape(active ? INK : WHITE, active ? INK : LINE, 9));
            ((ImageView) button.getChildAt(0)).setImageDrawable(icon(MODE_ICONS[i], tint, 17));
            ((TextView) button.getChildAt(1)).setTextColor(tint);
        }
        updateLocationDisclosure();
    }
    private void updateLocationDisclosure() {
        boolean show = account != null && inKorea(lat, lng) && origin == null && !waiting;
        locationDisclosure.setVisibility(show ? View.VISIBLE : View.GONE);
        if (show) {
            String provider = mode == 1 ? "카카오모빌리티" : "카카오맵";
            locationDisclosure.setText("경로를 찾을 때 현재 위치 좌표와 목적지를 " + provider
                    + "에 전달해요. 현재 위치는 앱에 저장하지 않아요.");
        }
    }
    private void notice(String detail) {
        showNotice(detail, false);
    }
    private void showNotice(String detail, boolean loading) {
        routeNotice.setText(detail);
        routeLoading.setVisibility(loading ? View.VISIBLE : View.GONE);
        routeNoticeRow.setVisibility(detail.isEmpty() ? View.GONE : View.VISIBLE);
    }
    private void styleLocate(boolean confirmed) {
        locate.setBackground(shape(confirmed ? WHITE : INK, confirmed ? LINE : INK, 9));
        locate.setTextColor(confirmed ? INK : WHITE);
        locate.setAlpha(locate.isEnabled() ? 1f : .5f);
        LinearLayout.LayoutParams params = (LinearLayout.LayoutParams) locate.getLayoutParams();
        params.width = confirmed ? WRAP : MATCH;
        params.gravity = confirmed ? Gravity.END : Gravity.NO_GRAVITY;
        locate.setPadding(dp(12), 0, dp(12), 0);
        locate.setLayoutParams(params);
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
        externalMap(Uri.parse("https://map.kakao.com/link/" + link));
    }
    private void externalNaver() {
        Uri link = inKorea(lat, lng) ? Uri.parse("https://map.naver.com/index.nhn").buildUpon()
                .appendQueryParameter("elng", Double.toString(lng)).appendQueryParameter("elat", Double.toString(lat))
                .appendQueryParameter("etext", name).appendQueryParameter("menu", "route").build()
                : Uri.parse("https://map.naver.com/p/search/" + Uri.encode(name));
        externalMap(link);
    }
    private void externalMap(Uri link) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, link)); }
        catch (ActivityNotFoundException unavailable) {
            Toast.makeText(this, "지도를 열 수 있는 브라우저를 설치해 주세요.", Toast.LENGTH_SHORT).show();
        }
    }

    private void loadCanvas(FrameLayout frame) {
        canvas = new NativeMapSurface(this, lat, lng);
        frame.removeView(mapStatus);
        frame.addView(canvas, new FrameLayout.LayoutParams(MATCH, MATCH));

        LinearLayout controls = box(false);
        TextView zoomIn = action("+", 21, INK, WHITE, view -> canvas.zoomBy(1));
        TextView zoomOut = action("−", 21, INK, WHITE, view -> canvas.zoomBy(-1));
        zoomIn.setContentDescription("지도 확대");
        zoomOut.setContentDescription("지도 축소");
        controls.addView(zoomIn, dp(44), dp(44));
        LinearLayout.LayoutParams end = new LinearLayout.LayoutParams(dp(44), dp(44));
        end.topMargin = dp(3);
        controls.addView(zoomOut, end);
        FrameLayout.LayoutParams group = new FrameLayout.LayoutParams(WRAP, WRAP, Gravity.TOP | Gravity.END);
        group.setMargins(0, dp(8), dp(8), 0);
        frame.addView(controls, group);

    }

    private boolean authorized() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }
    @Override protected void onStart() {
        super.onStart();
        startWarmGps();
    }
    @SuppressLint("MissingPermission")
    private void startWarmGps() {
        if (dayStops != null || gps == null || warmingGps
                || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return;
        try {
            if (!gps.isProviderEnabled(LocationManager.GPS_PROVIDER)) return;
            gps.requestLocationUpdates(LocationManager.GPS_PROVIDER, FOREGROUND_GPS_INTERVAL_MS, 0,
                    warmGpsListener, Looper.getMainLooper());
            warmingGps = true;
        } catch (SecurityException | IllegalArgumentException ignored) { }
    }
    private void stopWarmGps() {
        if (!warmingGps) return;
        warmingGps = false;
        try { gps.removeUpdates(warmGpsListener); } catch (SecurityException ignored) { }
    }
    private boolean providersAvailable() {
        if (gps == null) return false;
        for (String provider : gps.getProviders(true)) {
            if (routeLocationProvider(provider)) return true;
        }
        return false;
    }
    private static boolean routeLocationProvider(String provider) {
        return LocationManager.GPS_PROVIDER.equals(provider) || LocationManager.NETWORK_PROVIDER.equals(provider)
                || "fused".equals(provider);
    }
    private static void traceDuration(String stage, long startedNs) {
        if (Log.isLoggable(TIMING_TAG, Log.DEBUG)) {
            Log.d(TIMING_TAG, stage + " " + (SystemClock.elapsedRealtimeNanos() - startedNs) / 1_000_000 + "ms");
        }
    }
    private boolean fresh(Location location) {
        long age = SystemClock.elapsedRealtimeNanos() - location.getElapsedRealtimeNanos();
        return age >= 0 && age < 120000000000L;
    }
    private boolean conflictsWithRecentGps(Location fix) {
        // A recently measured precise GPS fix can detect a contradictory fused/network
        // result. The reference is used only for consistency; it is never a route origin.
        if (!preferGps || recentGpsReference == null || !recentGpsReference.hasAccuracy()
                || recentGpsReference.getAccuracy() > 100) return false;
        float uncertainty = recentGpsReference.getAccuracy() + (fix.hasAccuracy() ? fix.getAccuracy() : 0);
        return fix.distanceTo(recentGpsReference) > Math.max(MIN_CONFLICT_DISTANCE_METERS, uncertainty * 3);
    }
    private final Runnable useLocationFallback = () -> {
        Location fix = fallbackFix;
        if (waiting && fix != null && isCurrentFix(fix, SystemClock.elapsedRealtimeNanos())
                && !conflictsWithRecentGps(fix)) {
            chooseOrigin(fix);
        }
    };
    private final Runnable timeout = () -> {
        boolean conflict = fallbackFix != null && conflictsWithRecentGps(fallbackFix);
        stopLocating();
        notice(conflict ? "현재 위치가 서로 다르게 확인됐어요. 창가나 실외에서 다시 조회해 주세요."
                : "현재 위치를 찾지 못했어요. 창가나 실외에서 다시 시도해 주세요.");
    };
    private void stopLocating() {
        if (waiting) {
            waiting = false;
            handler.removeCallbacks(timeout);
            handler.removeCallbacks(useLocationFallback);
            fallbackFix = null;
            recentGpsReference = null;
            try { gps.removeUpdates(this); } catch (SecurityException ignored) { }
        }
        originLoading.setVisibility(View.GONE);
        locate.setEnabled(true);
        locate.setText(origin == null ? START_DIRECTIONS : REFRESH_DIRECTIONS);
        originStatus.setText(origin == null ? "출발지" : "출발지 확인 완료");
        styleLocate(origin != null);
        updateLocationDisclosure();
    }
    private void locate() {
        locate(true);
    }
    @SuppressLint("MissingPermission")
    private void locate(boolean refreshRoutes) {
        if (waiting) return;
        settingsNeeded = false;
        cancelRoute();
        origin = null;
        originStatus.setText("출발지");
        styleLocate(false);
        notice("");
        if (refreshRoutes) {
            Arrays.fill(cache, null);
            cachedOrigin = null;
        }
        if (!authorized()) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, 41);
            return;
        }
        startWarmGps();
        if (!providersAvailable()) {
            notice("기기의 위치 기능을 켜고 다시 시도해 주세요.");
            locate.setText("위치 설정 열기");
            settingsNeeded = true;
            return;
        }
        originStatus.setText("현재 위치 확인 중…");
        originLoading.setVisibility(View.VISIBLE);
        locate.setEnabled(false);
        locate.setText("위치 확인 중");
        styleLocate(false);
        waiting = true;
        updateLocationDisclosure();
        lookupStartedNs = SystemClock.elapsedRealtimeNanos();
        preferGps = false;
        recentGpsReference = null;
        boolean precise = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        handler.postDelayed(timeout, LOCATION_TIMEOUT_MS);
        for (String provider : gps.getProviders(true)) {
            if (!routeLocationProvider(provider)) continue;
            try {
                gps.requestLocationUpdates(provider, 0, 0, this, Looper.getMainLooper());
                if (precise && LocationManager.GPS_PROVIDER.equals(provider)) preferGps = true;
            } catch (SecurityException | IllegalArgumentException ignored) { }
        }
        if (preferGps) {
            try {
                Location lastGps = gps.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                if (lastGps != null) {
                    long ageAtStart = lookupStartedNs - lastGps.getElapsedRealtimeNanos();
                    if (ageAtStart >= 0 && ageAtStart <= MAX_FIX_DELIVERY_AGE_NS) {
                        recentGpsReference = new Location(lastGps);
                    }
                }
            } catch (SecurityException | IllegalArgumentException ignored) { }
            handler.postDelayed(useLocationFallback, GPS_PREFERENCE_MS);
        }
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (code != 41) return;
        if (authorized()) locate();
        else {
            settingsNeeded = !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_COARSE_LOCATION);
            locate.setText(settingsNeeded ? "위치 권한 설정" : "위치 권한 허용");
            notice("현재 위치로 길을 찾으려면 위치 권한이 필요해요. 목적지는 지도에서 볼 수 있어요.");
        }
    }
    private boolean isCurrentFix(Location location, long nowNs) {
        // Android can deliver a cached fix when a listener is registered.
        long measuredAtNs = location.getElapsedRealtimeNanos();
        return measuredAtNs >= lookupStartedNs && measuredAtNs <= nowNs
                && nowNs - measuredAtNs <= MAX_FIX_DELIVERY_AGE_NS;
    }
    @Override public void onLocationChanged(Location location) {
        long nowNs = SystemClock.elapsedRealtimeNanos();
        if (!waiting || !isCurrentFix(location, nowNs)) return;
        if (preferGps && !LocationManager.GPS_PROVIDER.equals(location.getProvider())) {
            // Fused providers can re-publish an old coordinate with a fresh timestamp
            // and excellent accuracy. Give the precise GPS provider a chance first.
            if (fallbackFix == null || location.getElapsedRealtimeNanos() >= fallbackFix.getElapsedRealtimeNanos()) {
                fallbackFix = new Location(location);
            }
            if (nowNs - lookupStartedNs >= GPS_PREFERENCE_MS * 1_000_000L) useLocationFallback.run();
            return;
        }
        chooseOrigin(location);
    }
    private void chooseOrigin(Location location) {
        traceDuration("location", lookupStartedNs);
        stopLocating();
        if (!inKorea(location.getLatitude(), location.getLongitude())) {
            notice("국내 경로만 조회할 수 있어요. 출발 위치를 다시 확인해 주세요.");
            return;
        }
        origin = new Location(location);
        if (cachedOrigin == null || cachedOrigin.getLatitude() != origin.getLatitude()
                || cachedOrigin.getLongitude() != origin.getLongitude()) {
            Arrays.fill(cache, null);
            cachedOrigin = origin;
        }
        locate.setText(REFRESH_DIRECTIONS);
        originStatus.setText("출발지 확인 완료");
        styleLocate(true);
        updateLocationDisclosure();
        route();
    }
    @Override public void onProviderDisabled(String name) { }
    @Override public void onProviderEnabled(String name) { }
    @Override public void onStatusChanged(String name, int status, Bundle data) { }
    private void cancelRoute() {
        generation++;
        if (request != null) request.cancel(true);
        routePending = false;
        selectedRoute = null;
        transitOptions.removeAllViews();
        transitOptions.setVisibility(View.GONE);
        steps.removeAllViews();
        summary.setVisibility(View.GONE);
        resizeMap(false);
        if (canvas != null) canvas.showRoute(null);
    }
    private void route() {
        cancelRoute();
        if (cache[mode] != null) { display(cache[mode]); return; }
        final int token = generation, choice = mode;
        final double y = origin.getLatitude(), x = origin.getLongitude();
        showNotice(NAMES[choice] + " 경로를 찾고 있어요…", true);
        routePending = true;
        request = worker.submit(() -> {
            try {
                long startedNs = SystemClock.elapsedRealtimeNanos();
                Route[] found = fetch(choice, y, x);
                traceDuration("route[" + choice + "]", startedNs);
                runOnUiThread(() -> {
                    if (token != generation || isDestroyed()) return;
                    routePending = false;
                    cache[choice] = found;
                    display(found);
                });
            } catch (Exception failure) {
                String message = failure instanceof RouteFailure ? failure.getMessage()
                        : "경로를 불러오지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.";
                runOnUiThread(() -> {
                    if (token == generation && !isDestroyed()) {
                        routePending = false;
                        notice(message);
                    }
                });
            }
        });
    }
    private static final class RouteFailure extends IOException {
        RouteFailure(String message) { super(message); }
    }
    private static final class Route {
        String summary, optionTitle, optionService;
        JSONObject mapData;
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
    private Route[] fetch(int choice, double y, double x) throws IOException, JSONException {
        boolean drive = choice == 1;
        String endpoint = drive ? "/api/routes/day" : "/api/routes/directions";
        JSONObject from = new JSONObject().put("lat", y).put("lng", x);
        JSONObject to = new JSONObject().put("lat", lat).put("lng", lng);
        JSONObject body = new JSONObject();
        if (drive) body.put("stops", new JSONArray().put(from.put("id", "origin")).put(to.put("id", "destination")));
        else body.put("mode", choice == 0 ? "transit" : "walking").put("origin", from).put("destination", to);
        JSONObject data = postRoute(endpoint, body, NAMES[choice]);
        Route primary = normalize(choice, y, x, data);
        JSONArray alternatives = choice == 0 ? data.optJSONArray("alternatives") : null;
        if (alternatives == null || alternatives.length() == 0) return new Route[]{primary};
        List<Route> routes = new ArrayList<>();
        routes.add(primary);
        for (int i = 0; i < Math.min(alternatives.length(), MAX_TRANSIT_ROUTES - 1); i++) {
            try {
                routes.add(normalize(choice, y, x, alternatives.getJSONObject(i)));
            } catch (JSONException invalidAlternative) {
                // A malformed optional route should not affect the primary route.
            }
        }
        return routes.toArray(new Route[0]);
    }

    private JSONObject postRoute(String endpoint, JSONObject body, String modeName) throws IOException, JSONException {
        if (account == null || account != NativeAccount.current) throw new RouteFailure("다시 로그인해 주세요.");
        HttpURLConnection http = account.connect(endpoint);
        JSONObject result;
        try {
            byte[] requestBody = body.toString().getBytes(StandardCharsets.UTF_8);
            http.setFixedLengthStreamingMode(requestBody.length);
            try (OutputStream out = http.getOutputStream()) { out.write(requestBody); }
            int status = http.getResponseCode();
            if (status == 401) {
                NativeAccount.invalidate(getApplicationContext(), account);
                throw new RouteFailure("로그인이 만료됐어요. 다시 로그인해 주세요.");
            }
            if (status == 404) throw new RouteFailure(modeName + " 경로가 없어요. 다른 이동 수단을 선택해 주세요.");
            if (status == 429) throw new RouteFailure("길찾기 요청이 많아요. 잠시 후 다시 시도해 주세요.");
            if (status != 200) throw new RouteFailure("길찾기 서비스에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.");
            result = read(http.getInputStream(), 4 * 1024 * 1024);
        } finally { http.disconnect(); }
        return result;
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
        String time = "약 " + Math.max(1, (int)Math.ceil(minutes)) + "분";
        route.summary = NAMES[choice] + " " + time + "  ·  " + distance;
        route.optionTitle = time;
        if (choice == 0) {
            if (data.has("transfers")) {
                String transfers = "환승 " + data.getInt("transfers") + "회";
                route.summary += "  ·  " + transfers;
                route.optionTitle += " · " + transfers;
            }
            JSONObject range = data.optJSONObject("fareRangeKrw");
            if (data.has("fareKrw")) route.summary += "\n예상 요금 " + won(data.getInt("fareKrw"));
            else if (range != null) {
                int low = range.getInt("min"), high = range.getInt("max");
                route.summary += "\n예상 요금 " + won(low) + (low == high ? "" : " ~ " + won(high));
            }
        }
        route.steps = data.optJSONArray("steps");
        JSONArray lines = new JSONArray();
        List<String> services = new ArrayList<>();
        if (route.steps != null && route.steps.length() > 128) throw new JSONException("Steps");
        if (choice == 0 && route.steps != null) {
            for (int i = 0; i < route.steps.length(); i++) {
                JSONObject step = route.steps.getJSONObject(i);
                String kind = step.getString("mode");
                boolean walk = "WALKING".equals(kind);
                if ("BUS".equals(kind) || "SUBWAY".equals(kind)) {
                    services.add(transitServiceLabel(step, "BUS".equals(kind) ? "버스" : "지하철"));
                }
                JSONArray points = step.getJSONArray("geometry");
                if (points.length() < 2) continue;
                lines.put(new JSONObject().put("points", checkLine(points)).put("walk", walk)
                        .put("color", walk ? "#5b6765" : "SUBWAY".equals(kind) ? "#7358b1" : "#276ce8"));
            }
        }
        if (choice == 0 && services.isEmpty()) throw new JSONException("Transit steps");
        route.optionService = TextUtils.join(" → ", services);
        if (lines.length() == 0) lines.put(new JSONObject().put("points", geometry)
                .put("color", choice == 2 ? "#228061" : "#276ce8"));
        route.mapData = new JSONObject().put("start", new JSONArray().put(x).put(y)).put("lines", lines);
        return route;
    }
    private static Set<String> vehicleNames(JSONObject step) {
        Set<String> names = new LinkedHashSet<>();
        JSONArray vehicles = step.optJSONArray("vehicles");
        if (vehicles != null) {
            for (int i = 0; i < vehicles.length(); i++) {
                String name = vehicles.optString(i).trim();
                if (!name.isEmpty()) names.add(name);
            }
        }
        return names;
    }
    private static String transitServiceLabel(JSONObject step, String kind) {
        Set<String> names = vehicleNames(step);
        if (names.isEmpty()) return kind;
        StringBuilder label = new StringBuilder(kind);
        int printed = 0;
        for (String name : names) {
            if (printed == 2) break;
            label.append(printed == 0 ? " " : "·").append(name);
            printed++;
        }
        if (names.size() > printed) label.append(" 외 ").append(names.size() - printed).append("개");
        return label.toString();
    }
    private void display(Route[] results) {
        display(results, null);
    }
    private void display(Route[] results, Route preferred) {
        if (results.length > 1) {
            TextView title = text("대중교통 경로 " + results.length + "개", 14, INK, true);
            title.setPadding(0, dp(10), 0, dp(6));
            transitOptions.addView(title, MATCH, WRAP);
            TextView[] choices = new TextView[results.length];
            int selected = 0;
            for (int i = 0; i < results.length; i++) {
                Route route = results[i];
                if (route == preferred) selected = i;
                String label = i == 0 ? "추천 경로" : "경로 " + (i + 1);
                TextView option = action(label + " · " + route.optionTitle + "\n" + route.optionService,
                        13, INK, WHITE, view -> selectTransitRoute(choices, view, route));
                option.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
                option.setPadding(dp(12), dp(7), dp(12), dp(7));
                option.setMinHeight(dp(48));
                LinearLayout.LayoutParams row = new LinearLayout.LayoutParams(MATCH, WRAP);
                row.bottomMargin = dp(6);
                choices[i] = option;
                transitOptions.addView(option, row);
            }
            transitOptions.setVisibility(View.VISIBLE);
            selectTransitRoute(choices, choices[selected], results[selected]);
            return;
        }
        display(results[0]);
    }
    private void selectTransitRoute(TextView[] choices, View selected, Route route) {
        for (TextView choice : choices) {
            boolean active = choice == selected;
            choice.setSelected(active);
            choice.setBackground(shape(active ? SOFT : WHITE, active ? INK : LINE, 9));
            choice.setTextColor(INK);
        }
        display(route);
    }
    private void display(Route result) {
        selectedRoute = result;
        notice("");
        resizeMap(true);
        if (canvas != null) canvas.showRoute(result.mapData);
        summary.setText(result.summary);
        summary.setVisibility(View.VISIBLE);
        steps.removeAllViews();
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
            Set<String> names = vehicleNames(step);
            if (!names.isEmpty()) type = TextUtils.join(", ", names);
            int min = (int)Math.ceil(step.optDouble("durationSeconds", 0) / 60);
            LinearLayout row = box(true);
            row.setPadding(0, dp(11), 0, dp(4));
            row.addView(text(type, 14, INK, true), weighted(1));
            if (min > 0) {
                TextView time = text("약 " + min + "분", 13, MUTED, false);
                time.setPadding(dp(8), 0, 0, 0);
                row.addView(time, WRAP, WRAP);
            }
            steps.addView(row, MATCH, WRAP);
            String detail = step.optString("guidance");
            if (!step.optString("from").isEmpty() && !step.optString("to").isEmpty()) {
                String start=step.optString("from"), end=step.optString("to");
                detail = start + " → " + end + (detail.isEmpty() || detail.contains(start) && detail.contains(end) ? "" : "\n" + detail);
            }
            TextView desc = text(detail, 14, MUTED, false);
            desc.setPadding(0, 0, 0, dp(10));
            steps.addView(desc);
            separator(steps);
        }
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        state.putInt("mode", mode);
        super.onSaveInstanceState(state);
    }
    /** Android retains this object in memory only across Activity configuration rebuilds. */
    private static final class MapSession {
        NativeAccount.Session account;
        Location origin, cachedOrigin;
        Route[][] cache;
        Route selectedRoute;
        boolean resumeLocation, routePending, settingsNeeded;
        String notice, locateLabel, dayRouteSummary;
        JSONArray dayRoadGeometry;
        Boolean dayPlayback;
    }
    @Override public Object onRetainNonConfigurationInstance() {
        MapSession previous = new MapSession();
        previous.account = account;
        previous.origin = origin;
        previous.cachedOrigin = cachedOrigin;
        previous.cache = cache.clone();
        previous.selectedRoute = selectedRoute;
        previous.resumeLocation = waiting || resumeLocationAfterConfiguration;
        previous.routePending = routePending;
        previous.settingsNeeded = settingsNeeded;
        if (routeNotice != null) previous.notice = routeNotice.getText().toString();
        if (locate != null) previous.locateLabel = locate.getText().toString();
        previous.dayRoadGeometry = dayRoadGeometry;
        previous.dayRouteSummary = dayRouteSummary;
        if (dayStops != null && canvas != null) previous.dayPlayback = canvas.dayPlaybackRequested();
        return previous;
    }
    private void restoreRouteScreen(MapSession previous) {
        if (!inKorea(lat, lng) || !authorized()) return;
        stopLocating();
        settingsNeeded = previous.settingsNeeded;
        if (previous.resumeLocation) {
            locate(false);
        } else if (origin != null && cache[mode] != null && previous.selectedRoute != null) {
            // An already displayed route remains useful even if its origin fix is now old.
            // Only a new query (or external-map URL) requires a fresh origin.
            display(cache[mode], previous.selectedRoute);
        } else if (previous.routePending && origin != null && fresh(origin)) {
            route();
        } else if (previous.routePending) {
            locate(false);
        } else {
            if (previous.locateLabel != null) locate.setText(previous.locateLabel);
            if (previous.notice != null) notice(previous.notice);
        }
    }
    @Override protected void onStop() {
        if (waiting) {
            resumeLocationAfterConfiguration = isChangingConfigurations();
            stopLocating();
            if (!resumeLocationAfterConfiguration) notice("경로를 확인하려면 현재 위치를 다시 조회해 주세요.");
        }
        stopWarmGps();
        super.onStop();
    }
    @Override protected void onDestroy() {
        stopWarmGps();
        generation++;
        handler.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        if (canvas != null) canvas.close();
        super.onDestroy();
    }
}
