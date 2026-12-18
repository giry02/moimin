package kr.moimin.android;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.drawable.GradientDrawable;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

/** Keeps the route UI independent of the optional native provider, including the offline fallback. */
final class NativeMapSurface extends FrameLayout {
    static final String TAG = "MoiminKakaoMap";

    interface Renderer {
        View view();
        void showRoute(JSONObject geometry);
        void showDay(JSONArray stops, JSONArray roadCoordinates);
        void zoomBy(int steps);
        boolean dayPlaybackRequested();
        boolean setDayPlayback(boolean enabled);
        void close();
    }

    private final double latitude;
    private final double longitude;
    private Renderer renderer;
    private JSONObject routeGeometry;
    private JSONArray dayStops;
    private JSONArray roadCoordinates;
    private View previewAction;
    private boolean playbackRequested = ValueAnimator.areAnimatorsEnabled();
    private boolean closed;

    NativeMapSurface(Context context, double latitude, double longitude) {
        super(context);
        this.latitude = latitude;
        this.longitude = longitude;
        setContentDescription("경로 지도. 출발과 도착 표시");
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        try {
            // The regular javac build has no provider binary; the SDK build supplies this class.
            Class<?> mapClass = Class.forName("kr.moimin.android.KakaoNativeMap");
            Renderer kakao = (Renderer) mapClass.getConstructor(Context.class, double.class, double.class,
                    Runnable.class).newInstance(context, latitude, longitude, (Runnable) this::onKakaoFailure);
            attachRenderer(kakao, false);
        } catch (ClassNotFoundException absent) {
            attachRenderer(new NativeRouteMap(context, latitude, longitude), false);
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
            Throwable cause = unavailable.getCause();
            Log.w(TAG, "Provider initialization failed: "
                    + (cause == null ? unavailable.getClass().getSimpleName() : cause.getClass().getSimpleName()));
            attachRenderer(new NativeRouteMap(context, latitude, longitude), true);
        }
    }

    private void attachRenderer(Renderer next, boolean fallbackAfterError) {
        renderer = next;
        View view = next.view();
        view.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        addView(view, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        if (previewAction != null) addView(previewAction, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        if (next instanceof NativeRouteMap) {
            NativeRouteMap.addOsmCredit(this);
            if (fallbackAfterError) {
                TextView notice = new TextView(getContext());
                notice.setText("카카오맵 연결 불가 · 기본 지도");
                notice.setTextSize(11);
                notice.setTextColor(0xff171716);
                notice.setPadding(dp(5), dp(3), dp(5), dp(3));
                GradientDrawable background = new GradientDrawable();
                background.setColor(0xffffffff);
                background.setCornerRadius(dp(3));
                notice.setBackground(background);
                LayoutParams layout = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT,
                        Gravity.TOP | Gravity.START);
                layout.setMargins(dp(3), dp(3), 0, 0);
                addView(notice, layout);
            }
        }
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void onKakaoFailure() {
        post(() -> {
            if (closed || renderer instanceof NativeRouteMap) return;
            renderer.close();
            removeAllViews();
            Renderer fallback = new NativeRouteMap(getContext(), latitude, longitude);
            if (dayStops != null) {
                fallback.showDay(dayStops, roadCoordinates);
                fallback.setDayPlayback(playbackRequested);
            } else {
                fallback.showRoute(routeGeometry);
            }
            attachRenderer(fallback, true);
        });
    }

    void setPreviewAction(View action) {
        previewAction = action;
        // The preview is a tap target, while fallback attribution is still an independent link.
        addView(action, 1, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    void showRoute(JSONObject geometry) {
        routeGeometry = geometry;
        dayStops = null;
        roadCoordinates = null;
        renderer.showRoute(geometry);
    }

    void showDay(JSONArray stops, JSONArray geometry) {
        dayStops = stops;
        roadCoordinates = geometry;
        routeGeometry = null;
        renderer.showDay(stops, geometry);
    }

    void zoomBy(int steps) { renderer.zoomBy(steps); }

    boolean dayPlaybackRequested() { return renderer.dayPlaybackRequested(); }

    boolean setDayPlayback(boolean enabled) {
        playbackRequested = enabled && ValueAnimator.areAnimatorsEnabled();
        return renderer.setDayPlayback(enabled);
    }

    void close() {
        if (closed) return;
        closed = true;
        renderer.close();
    }
}
