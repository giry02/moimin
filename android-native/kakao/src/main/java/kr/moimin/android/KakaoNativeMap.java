package kr.moimin.android;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.animation.LinearInterpolator;
import android.widget.FrameLayout;
import android.widget.TextView;
import com.kakao.vectormap.GestureType;
import com.kakao.vectormap.KakaoMap;
import com.kakao.vectormap.KakaoMapReadyCallback;
import com.kakao.vectormap.KakaoMapSdk;
import com.kakao.vectormap.LatLng;
import com.kakao.vectormap.MapAuthException;
import com.kakao.vectormap.MapLifeCycleCallback;
import com.kakao.vectormap.MapView;
import com.kakao.vectormap.camera.CameraUpdateFactory;
import com.kakao.vectormap.label.CompetitionType;
import com.kakao.vectormap.label.Label;
import com.kakao.vectormap.label.LabelLayer;
import com.kakao.vectormap.label.LabelLayerOptions;
import com.kakao.vectormap.label.LabelOptions;
import com.kakao.vectormap.label.LabelStyle;
import com.kakao.vectormap.label.LabelStyles;
import com.kakao.vectormap.label.TransformMethod;
import com.kakao.vectormap.route.RouteLineLayer;
import com.kakao.vectormap.route.RouteLineOptions;
import com.kakao.vectormap.route.RouteLinePattern;
import com.kakao.vectormap.route.RouteLineSegment;
import com.kakao.vectormap.route.RouteLineStyle;
import com.kakao.vectormap.route.RouteLineStyles;
import com.kakao.vectormap.route.RouteLineStylesSet;
import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Kakao's native SurfaceView and georeferenced route / label layers. */
public final class KakaoNativeMap extends FrameLayout implements NativeMapSurface.Renderer {
    private static final String TAG = NativeMapSurface.TAG;
    private static final String NATIVE_KEY = "kr.moimin.android.KAKAO_NATIVE_APP_KEY";
    private static final int CORAL = 0xffd64f37;
    private static final int INK = 0xff171716;
    private static final int ESTIMATE = 0xff62615d;
    private static final int START_ZOOM = 15;

    private static final class Segment {
        final List<LatLng> points;
        final int color;
        final boolean walkingOrEstimate;

        Segment(List<LatLng> points, int color, boolean walkingOrEstimate) {
            this.points = points;
            this.color = color;
            this.walkingOrEstimate = walkingOrEstimate;
        }
    }

    private final MapView mapView;
    private final TextView loading;
    private final LatLng destination;
    private final Runnable fallback;
    private final Activity activity;
    private final Rect visibleRect = new Rect();
    private final ViewTreeObserver.OnScrollChangedListener viewportChanged = this::updateVisibility;
    private ViewTreeObserver observer;
    private boolean hostResumed = true;
    private boolean lifecycleRegistered;
    private boolean started;
    private boolean closed;
    private boolean failed;
    private boolean paused;
    private KakaoMap map;
    private LabelLayer markersLayer;
    private LabelLayer travelerLayer;
    private RouteLineLayer routeLayer;
    private Label traveler;
    private final Map<String, LabelStyles> labelStyles = new HashMap<>();

    private LatLng origin;
    private List<LatLng> dayMarkers = Collections.emptyList();
    private List<Segment> route = Collections.emptyList();
    private List<LatLng> dayTrack = Collections.emptyList();
    private double[] dayDistances = new double[0];
    private ValueAnimator animation;
    private boolean playbackRequested = ValueAnimator.areAnimatorsEnabled();
    private long lastFrame;
    private final Runnable readinessTimeout = () -> {
        if (map == null) fail("map readiness timed out");
    };

    private final Application.ActivityLifecycleCallbacks lifecycle = new Application.ActivityLifecycleCallbacks() {
        @Override public void onActivityCreated(Activity activity, Bundle state) { }
        @Override public void onActivityStarted(Activity activity) { }
        @Override public void onActivityResumed(Activity owner) {
            if (owner == activity) {
                hostResumed = true;
                updateVisibility();
            }
        }
        @Override public void onActivityPaused(Activity owner) {
            if (owner == activity) {
                hostResumed = false;
                updateVisibility();
            }
        }
        @Override public void onActivityStopped(Activity activity) { }
        @Override public void onActivitySaveInstanceState(Activity activity, Bundle state) { }
        @Override public void onActivityDestroyed(Activity owner) {
            if (owner == activity) close();
        }
    };

    public KakaoNativeMap(Context context, double latitude, double longitude, Runnable fallback)
            throws PackageManager.NameNotFoundException {
        super(context);
        this.destination = LatLng.from(latitude, longitude);
        this.fallback = fallback;
        activity = findActivity(context);
        initializeSdk(context);
        setBackgroundColor(0xfff1efeb);
        mapView = new MapView(context);
        mapView.setFinishManually(true);
        addView(mapView, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        loading = new TextView(context);
        loading.setText("카카오맵 불러오는 중…");
        loading.setGravity(Gravity.CENTER);
        loading.setTextSize(13);
        loading.setTextColor(INK);
        loading.setBackgroundColor(0xfff1efeb);
        addView(loading, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    private static synchronized void initializeSdk(Context context) throws PackageManager.NameNotFoundException {
        if (KakaoMapSdk.isInitialized()) return;
        ApplicationInfo info = context.getPackageManager().getApplicationInfo(context.getPackageName(),
                PackageManager.GET_META_DATA);
        String key = info.metaData == null ? null : info.metaData.getString(NATIVE_KEY);
        if (key == null || key.trim().isEmpty()) throw new IllegalStateException("Kakao native key missing");
        KakaoMapSdk.init(context.getApplicationContext(), key);
    }

    private static Activity findActivity(Context context) {
        while (context instanceof ContextWrapper) {
            if (context instanceof Activity) return (Activity) context;
            Context base = ((ContextWrapper) context).getBaseContext();
            if (base == context) break;
            context = base;
        }
        return null;
    }

    private int dp(float units) {
        return Math.round(units * getResources().getDisplayMetrics().density);
    }

    @Override public View view() { return this; }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        if (closed) return;
        observer = getViewTreeObserver();
        observer.addOnScrollChangedListener(viewportChanged);
        if (activity != null && !lifecycleRegistered) {
            activity.getApplication().registerActivityLifecycleCallbacks(lifecycle);
            lifecycleRegistered = true;
        }
        post(this::startMap);
    }

    private void startMap() {
        if (closed || started || !isAttachedToWindow()) return;
        started = true;
        try {
            mapView.start(new MapLifeCycleCallback() {
                @Override public void onMapDestroy() {
                    post(() -> { if (!closed) fail("map destroyed unexpectedly"); });
                }
                @Override public void onMapError(Exception error) {
                    String reason = error instanceof MapAuthException
                            ? "map authentication error " + ((MapAuthException) error).getErrorCode()
                            : error == null ? "unknown map error" : error.getClass().getSimpleName();
                    post(() -> fail(reason));
                }
            }, new KakaoMapReadyCallback() {
                @Override public LatLng getPosition() { return destination; }
                @Override public int getZoomLevel() { return START_ZOOM; }
                @Override public void onMapReady(KakaoMap ready) { post(() -> mapReady(ready)); }
            });
            postDelayed(readinessTimeout, 25_000);
        } catch (RuntimeException | LinkageError error) {
            fail("map startup failed (" + error.getClass().getSimpleName() + ")");
        }
    }

    private void mapReady(KakaoMap ready) {
        if (closed || failed) return;
        removeCallbacks(readinessTimeout);
        map = ready;
        try {
            // Keep route directions oriented relative to north, as in the fallback map.
            map.setGestureEnable(GestureType.Rotate, false);
            map.setGestureEnable(GestureType.Tilt, false);
            map.setGestureEnable(GestureType.RotateZoom, false);
            markersLayer = map.getLabelManager().addLayer(LabelLayerOptions.from("moimin-markers")
                    .setCompetitionType(CompetitionType.None).setZOrder(10002).setClickable(false));
            travelerLayer = map.getLabelManager().addLayer(LabelLayerOptions.from("moimin-traveler")
                    .setCompetitionType(CompetitionType.None).setZOrder(10001).setClickable(false));
            routeLayer = map.getRouteLineManager().getLayer();
            removeView(loading);
            Log.i(TAG, "Kakao map ready, native SDK " + MapView.getApiVersion());
            render(true);
            updateVisibility();
        } catch (RuntimeException | LinkageError error) {
            fail("map overlay startup failed (" + error.getClass().getSimpleName() + ")");
        }
    }

    private void fail(String reason) {
        if (closed || failed) return;
        failed = true;
        removeCallbacks(readinessTimeout);
        stopAnimation();
        Log.w(TAG, reason);
        fallback.run();
    }

    @Override public void showRoute(JSONObject geometry) {
        stopAnimation();
        origin = null;
        dayMarkers = Collections.emptyList();
        dayTrack = Collections.emptyList();
        dayDistances = new double[0];
        route = new ArrayList<>();
        if (geometry != null) {
            origin = position(geometry.optJSONArray("start"));
            JSONArray lines = geometry.optJSONArray("lines");
            if (lines != null) {
                for (int i = 0; i < lines.length(); i++) {
                    JSONObject item = lines.optJSONObject(i);
                    if (item == null) continue;
                    List<LatLng> points = positions(item.optJSONArray("points"));
                    if (points.size() < 2) continue;
                    int color;
                    try { color = Color.parseColor(item.optString("color")); }
                    catch (IllegalArgumentException invalid) { color = CORAL; }
                    route.add(new Segment(points, color, item.optBoolean("walk")));
                }
            }
        }
        render(geometry != null);
    }

    @Override public void showDay(JSONArray stops, JSONArray roadCoordinates) {
        stopAnimation();
        origin = null;
        dayMarkers = new ArrayList<>();
        for (int i = 0; i < stops.length(); i++) {
            JSONObject stop = stops.optJSONObject(i);
            if (stop == null) continue;
            LatLng point = coordinate(stop.optDouble("lat"), stop.optDouble("lng"));
            if (point != null) dayMarkers.add(point);
        }

        dayTrack = new ArrayList<>();
        // The same validated visit order and road coordinates feed both native providers.
        List<LatLng> movement = roadCoordinates == null ? dayMarkers : positions(roadCoordinates);
        for (LatLng point : movement) appendDistinct(dayTrack, point);
        dayDistances = new double[dayTrack.size()];
        for (int i = 1; i < dayTrack.size(); i++) {
            LatLng a = dayTrack.get(i - 1);
            LatLng b = dayTrack.get(i);
            double north = b.latitude - a.latitude;
            double east = (b.longitude - a.longitude)
                    * Math.cos(Math.toRadians((a.latitude + b.latitude) / 2));
            dayDistances[i] = dayDistances[i - 1] + Math.hypot(north, east);
        }

        route = new ArrayList<>();
        if (dayTrack.size() > 1) {
            boolean estimated = roadCoordinates == null;
            route.add(new Segment(dayTrack, estimated ? ESTIMATE : CORAL, estimated));
        }
        render(true);
    }

    private static LatLng coordinate(double lat, double lng) {
        return Double.isFinite(lat) && Double.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
                ? LatLng.from(lat, lng) : null;
    }

    private static LatLng position(JSONArray lonLat) {
        return lonLat == null || lonLat.length() < 2 ? null
                : coordinate(lonLat.optDouble(1), lonLat.optDouble(0));
    }

    private static List<LatLng> positions(JSONArray coordinates) {
        List<LatLng> points = new ArrayList<>();
        if (coordinates == null) return points;
        for (int i = 0; i < coordinates.length(); i++) appendDistinct(points, position(coordinates.optJSONArray(i)));
        return points;
    }

    private static void appendDistinct(List<LatLng> points, LatLng point) {
        if (point != null && (points.isEmpty() || !same(points.get(points.size() - 1), point))) points.add(point);
    }

    private static boolean same(LatLng a, LatLng b) {
        return a.latitude == b.latitude && a.longitude == b.longitude;
    }

    private void render(boolean fit) {
        if (map == null || failed || closed) return;
        try {
            stopAnimation();
            markersLayer.removeAll();
            travelerLayer.removeAll();
            routeLayer.removeAll();
            traveler = null;
            List<LatLng> bounds = new ArrayList<>();

            for (Segment segment : route) {
                RouteLineStyle style = segment.walkingOrEstimate
                        ? RouteLineStyle.from(RouteLinePattern.from(dashBitmap(segment.color), dp(5)))
                        : RouteLineStyle.from(dp(5), segment.color, dp(1.5f), Color.WHITE);
                RouteLineStylesSet styles = RouteLineStylesSet.from(RouteLineStyles.from(style));
                RouteLineSegment shape = RouteLineSegment.from(segment.points, styles.getStyles(0));
                routeLayer.addRouteLine(RouteLineOptions.from(shape).setStylesSet(styles));
                bounds.addAll(segment.points);
            }

            if (!dayMarkers.isEmpty()) {
                for (int i = 0; i < dayMarkers.size(); i++) {
                    LatLng point = dayMarkers.get(i);
                    addPin(point, String.valueOf(i + 1), CORAL);
                    bounds.add(point);
                }
                if (hasDayMotion()) {
                    traveler = travelerLayer.addLabel(LabelOptions.from(dayTrack.get(0))
                            .setStyles(stylesFor("traveler", arrowBitmap()))
                            .setTransform(TransformMethod.AbsoluteRotation).setClickable(false));
                    positionAt(0);
                }
                Log.i(TAG, "Kakao DAY overlay ready: stops=" + dayMarkers.size() + ", track=" + dayTrack.size());
            } else {
                if (origin != null) {
                    addPin(origin, "출발", INK);
                    bounds.add(origin);
                }
                addPin(destination, "도착", CORAL);
                bounds.add(destination);
            }
            if (fit) fit(bounds);
            updateVisibility();
        } catch (RuntimeException | LinkageError error) {
            fail("map route overlay failed (" + error.getClass().getSimpleName() + ")");
        }
    }

    private void fit(List<LatLng> bounds) {
        if (bounds.isEmpty()) return;
        LatLng first = bounds.get(0);
        boolean distinct = false;
        for (LatLng point : bounds) {
            if (!same(first, point)) { distinct = true; break; }
        }
        if (distinct) {
            int margin = dp(32);
            map.moveCamera(CameraUpdateFactory.fitMapPoints(bounds.toArray(new LatLng[0]), margin, 17));
        } else {
            map.moveCamera(CameraUpdateFactory.newCenterPosition(first, START_ZOOM));
        }
    }

    private void addPin(LatLng point, String name, int color) {
        String id = name + ":" + color;
        LabelStyles styles = labelStyles.get(id);
        if (styles == null) styles = stylesFor(id, pinBitmap(name, color));
        markersLayer.addLabel(LabelOptions.from(point).setStyles(styles).setClickable(false));
    }

    private LabelStyles stylesFor(String name, Bitmap bitmap) {
        LabelStyles style = labelStyles.get(name);
        if (style == null) {
            style = map.getLabelManager().addLabelStyles(LabelStyles.from(
                    LabelStyle.from(bitmap).setApplyDpScale(false).setAnchorPoint(0.5f, 0.5f)));
            labelStyles.put(name, style);
        }
        return style;
    }

    private Bitmap pinBitmap(String text, int color) {
        boolean numbered = text.length() <= 2 && Character.isDigit(text.charAt(0));
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setTextSize(dp(numbered ? 12 : 11));
        paint.setTypeface(Typeface.DEFAULT_BOLD);
        int height = dp(25);
        int width = numbered ? height : Math.max(height, (int)Math.ceil(paint.measureText(text)) + dp(12));
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        paint.setColor(color);
        canvas.drawRoundRect(new RectF(0, 0, width, height), height / 2f, height / 2f, paint);
        paint.setColor(Color.WHITE);
        paint.setTextAlign(Paint.Align.CENTER);
        canvas.drawText(text, width / 2f, height / 2f - (paint.ascent() + paint.descent()) / 2, paint);
        return bitmap;
    }

    private Bitmap dashBitmap(int color) {
        Bitmap bitmap = Bitmap.createBitmap(dp(10), dp(5), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.WHITE);
        canvas.drawRoundRect(new RectF(0, 0, bitmap.getWidth(), bitmap.getHeight()), dp(2), dp(2), paint);
        paint.setColor(color);
        canvas.drawRoundRect(new RectF(dp(1), dp(1), bitmap.getWidth() - dp(1), bitmap.getHeight() - dp(1)),
                dp(1), dp(1), paint);
        return bitmap;
    }

    private Bitmap arrowBitmap() {
        int size = dp(26);
        float mid = size / 2f;
        Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.WHITE);
        canvas.drawCircle(mid, mid, dp(12), paint);
        paint.setColor(INK);
        canvas.drawCircle(mid, mid, dp(10), paint);
        Path arrow = new Path();
        arrow.moveTo(mid, mid - dp(6));
        arrow.lineTo(mid + dp(5), mid + dp(5));
        arrow.lineTo(mid, mid + dp(3));
        arrow.lineTo(mid - dp(5), mid + dp(5));
        arrow.close();
        paint.setColor(Color.WHITE);
        canvas.drawPath(arrow, paint);
        return bitmap;
    }

    private boolean hasDayMotion() { return dayDistances.length > 1 && dayDistances[dayDistances.length - 1] > 0; }

    @Override public boolean dayPlaybackRequested() {
        return playbackRequested && ValueAnimator.areAnimatorsEnabled();
    }

    @Override public boolean setDayPlayback(boolean enabled) {
        playbackRequested = enabled && ValueAnimator.areAnimatorsEnabled();
        updateVisibility();
        return !enabled || dayPlaybackRequested() && hasDayMotion();
    }

    private boolean visibleForPlayback() {
        return hostResumed && isAttachedToWindow() && isShown()
                && getWindowVisibility() == View.VISIBLE && getLocalVisibleRect(visibleRect)
                && visibleRect.height() >= dp(40);
    }

    private void updateVisibility() {
        if (closed || failed || map == null) return;
        boolean visible = visibleForPlayback();
        if (visible && paused) {
            mapView.resume();
            paused = false;
        } else if (!visible && !paused) {
            if (animation != null && animation.isStarted() && !animation.isPaused()) animation.pause();
            mapView.pause();
            paused = true;
        }
        boolean play = visible && hasDayMotion() && traveler != null && dayPlaybackRequested();
        if (!play) {
            if (animation != null && animation.isStarted() && !animation.isPaused()) {
                animation.pause();
                Log.d(TAG, "Kakao DAY playback paused");
            }
            return;
        }
        if (animation == null) {
            animation = ValueAnimator.ofFloat(0, 1);
            animation.setDuration(Math.max(6500, Math.min(15000, 2800L * (dayMarkers.size() - 1))));
            animation.setInterpolator(new LinearInterpolator());
            animation.setRepeatCount(ValueAnimator.INFINITE);
            animation.addUpdateListener(value -> {
                long now = SystemClock.uptimeMillis();
                if (now - lastFrame < 33) return;
                lastFrame = now;
                try { positionAt((float) value.getAnimatedValue()); }
                catch (RuntimeException | LinkageError error) { fail("route playback failure"); }
            });
            lastFrame = 0;
            animation.start();
            Log.d(TAG, "Kakao DAY playback started");
        } else if (animation.isPaused()) {
            animation.resume();
            Log.d(TAG, "Kakao DAY playback resumed");
        }
    }

    private void positionAt(float progress) {
        if (traveler == null || !hasDayMotion()) return;
        double distance = progress * dayDistances[dayDistances.length - 1];
        int index = Arrays.binarySearch(dayDistances, distance);
        int next = index >= 0 ? Math.min(index + 1, dayTrack.size() - 1)
                : Math.min(-index - 1, dayTrack.size() - 1);
        LatLng a = dayTrack.get(next - 1);
        LatLng b = dayTrack.get(next);
        double fraction = (distance - dayDistances[next - 1]) / (dayDistances[next] - dayDistances[next - 1]);
        traveler.moveTo(LatLng.from(a.latitude + fraction * (b.latitude - a.latitude),
                a.longitude + fraction * (b.longitude - a.longitude)));
        double east = (b.longitude - a.longitude) * Math.cos(Math.toRadians((a.latitude + b.latitude) / 2));
        traveler.rotateTo((float) Math.atan2(east, b.latitude - a.latitude));
    }

    private void stopAnimation() {
        if (animation == null) return;
        animation.removeAllUpdateListeners();
        animation.cancel();
        animation = null;
    }

    @Override public void zoomBy(int steps) {
        if (map == null || closed || failed) return;
        int zoom = Math.max(map.getMinZoomLevel(), Math.min(map.getMaxZoomLevel(), map.getZoomLevel() + steps));
        map.moveCamera(CameraUpdateFactory.zoomTo(zoom));
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (getParent() != null) {
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) getParent().requestDisallowInterceptTouchEvent(true);
            else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)
                getParent().requestDisallowInterceptTouchEvent(false);
        }
        return super.dispatchTouchEvent(event);
    }

    @Override public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        updateVisibility();
    }

    @Override protected void onDetachedFromWindow() {
        close();
        super.onDetachedFromWindow();
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        removeCallbacks(readinessTimeout);
        if (observer != null && observer.isAlive()) observer.removeOnScrollChangedListener(viewportChanged);
        observer = null;
        if (activity != null && lifecycleRegistered) {
            activity.getApplication().unregisterActivityLifecycleCallbacks(lifecycle);
            lifecycleRegistered = false;
        }
        stopAnimation();
        traveler = null;
        map = null;
        labelStyles.clear();
        if (started) {
            try { mapView.finish(); }
            catch (RuntimeException | LinkageError ignored) { }
        }
    }
}
