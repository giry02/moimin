package kr.moimin.android;

import android.animation.ValueAnimator;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.HttpResponseCache;
import android.os.SystemClock;
import android.util.LruCache;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.animation.LinearInterpolator;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Renders only the visible map tiles and validated route geometry in an Android view. */
final class NativeRouteMap extends View implements NativeMapSurface.Renderer {
    @Override public View view() { return this; }
    private static final int MIN_ZOOM = 5;
    private static final int MAX_ZOOM = 18;
    private static final int MAX_PENDING = 12;
    private static final long CACHE_SIZE = 20L * 1024 * 1024;
    private static final int MAX_PNG_BYTES = 512 * 1024;
    private static final int PAPER = 0xfff1efeb;
    private static final int INK = 0xff171716;
    private static final int WHITE = 0xffffffff;
    private static final int CORAL = 0xffd64f37;
    private static final String TILE_HOST = "https://tile.openstreetmap.org";
    private static final String USER_AGENT = "Spotinmoim-Android/1.0 (+https://github.com/giry02/moimin)";

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final ExecutorService workers = Executors.newFixedThreadPool(2);
    private final LruCache<String, Bitmap> tiles = new LruCache<String, Bitmap>(12 * 1024 * 1024) {
        @Override protected int sizeOf(String key, Bitmap value) { return value.getAllocationByteCount(); }
    };
    private final LruCache<String, Long> failures = new LruCache<>(80);
    private final Set<String> pending = new HashSet<>();
    private volatile Set<String> visible = new HashSet<>();
    private volatile boolean closed;
    private volatile long holdUntil;
    private long tileRetryAt = Long.MAX_VALUE;
    private boolean incompleteTiles;
    private final Runnable retryVisibleTiles = () -> {
        tileRetryAt = Long.MAX_VALUE;
        if (!closed && isAttachedToWindow() && isShown() && getWindowVisibility() == VISIBLE
                && getLocalVisibleRect(new Rect())) {
            invalidate();
        }
    };
    private final float density;
    private final double tileSide;
    private final DashPathEffect walkingDashes;
    private final Point destination;
    private Point origin;
    private final List<Point> dayMarkers = new ArrayList<>();
    private List<Point> dayTrack = new ArrayList<>();
    private double[] dayDistances = new double[0];
    private Point playbackPosition;
    private float playbackBearing;
    private boolean playbackRequested = ValueAnimator.areAnimatorsEnabled();
    private ValueAnimator playback;
    private final Rect playbackVisibleRect = new Rect();
    private final ViewTreeObserver.OnScrollChangedListener playbackScroll = this::updatePlayback;
    private ViewTreeObserver playbackObserver;
    private List<RouteLine> route = new ArrayList<>();
    private double centerX, centerY;
    private int zoom = 15;
    private float lastX, lastY, scaleProgress;
    private final ScaleGestureDetector pinch;
    private final boolean cacheAvailable;

    NativeRouteMap(Context context, double latitude, double longitude) {
        super(context);
        density = getResources().getDisplayMetrics().density;
        tileSide = 256 * Math.min(2f, density);
        walkingDashes = new DashPathEffect(new float[]{dp(5), dp(5)}, 0);
        destination = project(latitude, longitude);
        centerX = destination.x;
        centerY = destination.y;
        setContentDescription("경로 지도. 출발과 도착 표시");
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        cacheAvailable = configureCache(context);
        pinch = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override public boolean onScaleBegin(ScaleGestureDetector detector) {
                scaleProgress = 1;
                return true;
            }
            @Override public boolean onScale(ScaleGestureDetector detector) {
                scaleProgress *= detector.getScaleFactor();
                if (scaleProgress >= 1.4f || scaleProgress <= 0.7f) {
                    zoomTo(zoom + (scaleProgress > 1 ? 1 : -1), detector.getFocusX(), detector.getFocusY());
                    scaleProgress = 1;
                }
                return true;
            }
        });
        pinch.setQuickScaleEnabled(false);
    }

    private static synchronized boolean configureCache(Context context) {
        if (HttpResponseCache.getInstalled() != null) return true;
        try {
            HttpResponseCache.install(new File(context.getApplicationContext().getCacheDir(), "native-map-tiles"), CACHE_SIZE);
            return true;
        } catch (IOException unavailable) {
            return false;
        }
    }

    private static final class Point {
        final double x, y;
        Point(double x, double y) { this.x = x; this.y = y; }
    }

    private static final class RouteLine {
        final List<Point> points;
        final int color;
        final boolean walk;
        RouteLine(List<Point> points, int color, boolean walk) {
            this.points = points;
            this.color = color;
            this.walk = walk;
        }
    }

    private static Point project(double latitude, double longitude) {
        double sin = Math.sin(Math.toRadians(latitude));
        return new Point((longitude + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI));
    }

    private static Point project(JSONArray lonLat) {
        return project(lonLat.optDouble(1), lonLat.optDouble(0));
    }

    @Override public void showRoute(JSONObject geometry) {
        route = new ArrayList<>();
        origin = null;
        if (geometry != null) {
            origin = project(geometry.optJSONArray("start"));
            JSONArray lines = geometry.optJSONArray("lines");
            for (int i = 0; i < lines.length(); i++) {
                JSONObject entry = lines.optJSONObject(i);
                JSONArray coordinates = entry.optJSONArray("points");
                List<Point> points = new ArrayList<>(coordinates.length());
                for (int j = 0; j < coordinates.length(); j++) points.add(project(coordinates.optJSONArray(j)));
                route.add(new RouteLine(points, android.graphics.Color.parseColor(entry.optString("color")), entry.optBoolean("walk")));
            }
            fitRoute();
        }
        invalidate();
    }

    @Override public void showDay(JSONArray stops, JSONArray roadCoordinates) {
        resetPlayback();
        playbackPosition = null;
        dayMarkers.clear();
        for (int i = 0; i < stops.length(); i++) {
            JSONObject stop = stops.optJSONObject(i);
            dayMarkers.add(project(stop.optDouble("lat"), stop.optDouble("lng")));
        }
        dayTrack = new ArrayList<>();
        if (roadCoordinates == null) {
            for (Point marker : dayMarkers) addTrackPoint(marker);
        } else {
            for (int i = 0; i < roadCoordinates.length(); i++) addTrackPoint(project(roadCoordinates.optJSONArray(i)));
        }
        route = new ArrayList<>();
        if (dayTrack.size() > 1) route.add(new RouteLine(dayTrack, roadCoordinates == null ? 0xff62615d : CORAL, roadCoordinates == null));
        dayDistances = new double[dayTrack.size()];
        for (int i = 1; i < dayTrack.size(); i++) {
            Point current = dayTrack.get(i);
            Point previous = dayTrack.get(i - 1);
            dayDistances[i] = dayDistances[i - 1] + Math.hypot(current.x - previous.x, current.y - previous.y);
        }
        fitRoute();
        if (hasDayMotion()) positionAt(0);
        updatePlayback();
        invalidate();
    }

    private void addTrackPoint(Point point) {
        if (!dayTrack.isEmpty()) {
            Point previous=dayTrack.get(dayTrack.size()-1);
            if (point.x==previous.x && point.y==previous.y) return;
        }
        dayTrack.add(point);
    }

    private boolean hasDayMotion() {
        return dayDistances.length >= 2 && dayDistances[dayDistances.length - 1] > 0;
    }

    @Override public boolean dayPlaybackRequested() { return playbackRequested && ValueAnimator.areAnimatorsEnabled(); }

    @Override public boolean setDayPlayback(boolean enabled) {
        playbackRequested = enabled && ValueAnimator.areAnimatorsEnabled();
        updatePlayback();
        return !enabled || playbackRequested && hasDayMotion();
    }

    private void updatePlayback() {
        boolean shouldRun = !closed && dayPlaybackRequested() && hasDayMotion()
                && isAttachedToWindow() && isShown() && getWindowVisibility() == VISIBLE
                && getLocalVisibleRect(playbackVisibleRect) && playbackVisibleRect.height() >= dp(40);
        if (!shouldRun) {
            if (playback != null && playback.isStarted() && !playback.isPaused()) playback.pause();
            return;
        }
        if (playback == null) {
            playback = ValueAnimator.ofFloat(0, 1);
            playback.setDuration(Math.max(6500, Math.min(15000, 2800L * (dayMarkers.size()-1))));
            playback.setRepeatCount(ValueAnimator.INFINITE);
            playback.setInterpolator(new LinearInterpolator());
            playback.addUpdateListener(animation -> {
                positionAt((float)animation.getAnimatedValue());
                invalidate();
            });
            playback.start();
        } else if (playback.isPaused()) playback.resume();
    }

    @Override public void onVisibilityAggregated(boolean visible) {
        super.onVisibilityAggregated(visible);
        updatePlayback();
        if (visible) invalidate();
        else cancelTileRetry();
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        playbackObserver = getViewTreeObserver();
        playbackObserver.addOnScrollChangedListener(playbackScroll);
        updatePlayback();
    }

    @Override protected void onDetachedFromWindow() {
        if (playbackObserver != null && playbackObserver.isAlive())
            playbackObserver.removeOnScrollChangedListener(playbackScroll);
        playbackObserver = null;
        resetPlayback();
        cancelTileRetry();
        super.onDetachedFromWindow();
    }

    private void resetPlayback() {
        if (playback != null) {
            playback.removeAllUpdateListeners();
            playback.cancel();
            playback = null;
        }
    }

    private void positionAt(float progress) {
        double distance = progress * dayDistances[dayDistances.length - 1];
        int index = Arrays.binarySearch(dayDistances, distance);
        int next = index >= 0 ? Math.min(index + 1, dayTrack.size() - 1)
                : Math.min(-index - 1, dayTrack.size() - 1);
        Point left = dayTrack.get(next - 1), right = dayTrack.get(next);
        double fraction = (distance - dayDistances[next - 1]) / (dayDistances[next] - dayDistances[next - 1]);
        playbackPosition = new Point(left.x + fraction * (right.x - left.x), left.y + fraction * (right.y - left.y));
        playbackBearing = (float)Math.toDegrees(Math.atan2(right.y-left.y,right.x-left.x));
    }

    private double worldSize(int atZoom) {
        return tileSide * (1 << atZoom);
    }

    @Override protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        if (origin != null || !dayMarkers.isEmpty()) fitRoute();
        updatePlayback();
    }

    private void fitRoute() {
        if (getWidth() == 0 || getHeight() == 0) return;
        List<Point> markers = dayMarkers.isEmpty() ? Arrays.asList(origin, destination) : dayMarkers;
        Point first = markers.get(0);
        if (first == null) return;
        double minX = first.x, maxX = first.x;
        double minY = first.y, maxY = first.y;
        for (Point marker : markers) {
            minX = Math.min(minX, marker.x);
            maxX = Math.max(maxX, marker.x);
            minY = Math.min(minY, marker.y);
            maxY = Math.max(maxY, marker.y);
        }
        for (RouteLine line : route) {
            for (Point point : line.points) {
                minX = Math.min(minX, point.x);
                maxX = Math.max(maxX, point.x);
                minY = Math.min(minY, point.y);
                maxY = Math.max(maxY, point.y);
            }
        }
        centerX = (minX + maxX) / 2;
        centerY = (minY + maxY) / 2;
        double availableWidth = Math.max(40, getWidth() - dp(98));
        double availableHeight = Math.max(40, getHeight() - dp(86));
        if (minX == maxX && minY == maxY) {
            zoom = 15;
            return;
        }
        zoom = MIN_ZOOM;
        for (int candidate = MAX_ZOOM - 1; candidate > MIN_ZOOM; candidate--) {
            double world = worldSize(candidate);
            if ((maxX - minX) * world <= availableWidth && (maxY - minY) * world <= availableHeight) {
                zoom = candidate;
                break;
            }
        }
    }

    private float dp(float value) { return density * value; }

    @Override public void zoomBy(int steps) { zoomTo(zoom + steps, getWidth() / 2f, getHeight() / 2f); }

    private void zoomTo(int requested, float anchorX, float anchorY) {
        int next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, requested));
        if (next == zoom) return;
        double difference = 1 / worldSize(zoom) - 1 / worldSize(next);
        centerX += (anchorX - getWidth() / 2d) * difference;
        centerY += (anchorY - getHeight() / 2d) * difference;
        zoom = next;
        invalidate();
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        pinch.onTouchEvent(event);
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                getParent().requestDisallowInterceptTouchEvent(true);
                lastX = event.getX();
                lastY = event.getY();
                return true;
            case MotionEvent.ACTION_MOVE:
                if (!pinch.isInProgress() && event.getPointerCount() == 1) {
                    centerX = Math.max(0, Math.min(1, centerX - (event.getX() - lastX) / worldSize(zoom)));
                    centerY = Math.max(0, Math.min(1, centerY - (event.getY() - lastY) / worldSize(zoom)));
                    invalidate();
                }
                lastX = event.getX();
                lastY = event.getY();
                return true;
            case MotionEvent.ACTION_POINTER_UP:
                int next = event.getActionIndex() == 0 ? 1 : 0;
                lastX = event.getX(next);
                lastY = event.getY(next);
                return true;
            case MotionEvent.ACTION_CANCEL:
            case MotionEvent.ACTION_UP:
                getParent().requestDisallowInterceptTouchEvent(false);
                return true;
            default:
                return true;
        }
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        canvas.drawColor(PAPER);
        double world = worldSize(zoom);
        double left = centerX * world - getWidth() / 2d;
        double top = centerY * world - getHeight() / 2d;
        boolean hasTiles = drawTiles(canvas, left, top);
        for (RouteLine line : route) drawLine(canvas, line, world, left, top);
        if (dayMarkers.isEmpty()) {
            if (origin != null) drawPin(canvas, origin, "출발", INK, world, left, top);
            drawPin(canvas, destination, "도착", CORAL, world, left, top);
        } else {
            if (playbackPosition != null) drawTraveler(canvas, world, left, top);
            for (int i = 0; i < dayMarkers.size(); i++) {
                drawPin(canvas, dayMarkers.get(i), String.valueOf(i + 1), CORAL, world, left, top);
            }
        }
        if (!hasTiles) {
            String label = pending.isEmpty() ? "지도 배경을 불러오지 못했어요" : "지도 불러오는 중…";
            caption(canvas, label, dp(10), dp(9), INK, WHITE, 11);
        } else if (incompleteTiles && pending.isEmpty()) {
            caption(canvas, "지도 일부 다시 불러오는 중…", dp(10), dp(9), INK, WHITE, 11);
        }
    }

    private void drawTraveler(Canvas canvas, double world, double left, double top) {
        float x = (float)(playbackPosition.x * world - left);
        float y = (float)(playbackPosition.y * world - top);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(WHITE);
        canvas.drawCircle(x,y,dp(12),paint);
        paint.setColor(INK);
        canvas.drawCircle(x,y,dp(10),paint);
        canvas.save();
        canvas.translate(x,y);
        canvas.rotate(playbackBearing);
        Path arrow=new Path();
        arrow.moveTo(dp(6),0);
        arrow.lineTo(dp(-5),dp(5));
        arrow.lineTo(dp(-3),0);
        arrow.lineTo(dp(-5),dp(-5));
        arrow.close();
        paint.setColor(WHITE);
        canvas.drawPath(arrow,paint);
        canvas.restore();
    }

    private boolean drawTiles(Canvas canvas, double left, double top) {
        int max = (1 << zoom) - 1;
        int xStart = Math.max(0, (int)Math.floor(left / tileSide));
        int yStart = Math.max(0, (int)Math.floor(top / tileSide));
        int xEnd = Math.min(max, (int)Math.floor((left + getWidth() - 1) / tileSide));
        int yEnd = Math.min(max, (int)Math.floor((top + getHeight() - 1) / tileSide));
        Map<String, RectF> viewport = new HashMap<>();
        for (int x = xStart; x <= xEnd; x++) {
            for (int y = yStart; y <= yEnd; y++) {
                float dx = (float)(x * tileSide - left), dy = (float)(y * tileSide - top);
                viewport.put(zoom + "/" + x + "/" + y, new RectF(dx, dy, dx + (float)tileSide, dy + (float)tileSide));
            }
        }
        visible = viewport.keySet();
        long now = SystemClock.elapsedRealtime();
        boolean hasTiles = false;
        incompleteTiles = false;
        long nextRetry = Long.MAX_VALUE;
        for (Map.Entry<String, RectF> entry : viewport.entrySet()) {
            Bitmap tile = tiles.get(entry.getKey());
            if (tile != null) {
                paint.setStyle(Paint.Style.FILL);
                paint.setAlpha(255);
                canvas.drawBitmap(tile, null, entry.getValue(), paint);
                hasTiles = true;
                continue;
            }
            incompleteTiles = true;
            if (!cacheAvailable || closed) continue;
            Long blocked = failures.get(entry.getKey());
            long eligibleAt = Math.max(holdUntil, blocked == null ? 0 : blocked);
            if (eligibleAt > now) {
                nextRetry = Math.min(nextRetry, eligibleAt);
                continue;
            }
            if (pending.size() < MAX_PENDING && pending.add(entry.getKey())) {
                String key = entry.getKey();
                workers.execute(() -> loadTile(key));
            }
        }
        scheduleTileRetry(nextRetry, now);
        return hasTiles;
    }

    // A stationary map also needs a redraw after a transient tile failure.
    // Reuse the existing backoff, including the provider's Retry-After time.
    private void scheduleTileRetry(long when, long now) {
        if (tileRetryAt == when) return;
        cancelTileRetry();
        if (when == Long.MAX_VALUE || closed || !isAttachedToWindow() || !isShown()
                || getWindowVisibility() != VISIBLE) return;
        tileRetryAt = when;
        postDelayed(retryVisibleTiles, Math.max(1, when - now));
    }

    private void cancelTileRetry() {
        removeCallbacks(retryVisibleTiles);
        tileRetryAt = Long.MAX_VALUE;
    }

    private void loadTile(String key) {
        Bitmap image = null;
        boolean requested = false;
        try {
            if (closed || !visible.contains(key) || holdUntil > SystemClock.elapsedRealtime()) return;
            requested = true;
            HttpURLConnection request = (HttpURLConnection)new URL(TILE_HOST + "/" + key + ".png").openConnection();
            try {
                request.setRequestProperty("User-Agent", USER_AGENT);
                request.setConnectTimeout(4500);
                request.setReadTimeout(5000);
                request.setInstanceFollowRedirects(false);
                request.setUseCaches(true);
                int status = request.getResponseCode();
                if (status == 200) image = readPng(request);
                else if (status == 403 || status == 429) {
                    String retry = request.getHeaderField("Retry-After");
                    long dateWait = request.getHeaderFieldDate("Retry-After", 0) - System.currentTimeMillis();
                    try { dateWait = Math.multiplyExact(Long.parseLong(retry), 1_000); }
                    catch (ArithmeticException | NumberFormatException ignored) { }
                    long pause = Math.min(86_400_000, Math.max(300_000, dateWait));
                    holdUntil = SystemClock.elapsedRealtime() + pause;
                }
            } finally {
                request.disconnect();
            }
        } catch (IOException ignored) {
            // A failed tile leaves the validated route and pins on a schematic background.
        } finally {
            Bitmap loaded = image;
            boolean failed = requested && image == null;
            post(() -> {
                pending.remove(key);
                if (closed) return;
                long now = SystemClock.elapsedRealtime();
                if (loaded != null) tiles.put(key, loaded);
                else if (failed && visible.contains(key)) failures.put(key, now + 30_000);
                invalidate();
            });
        }
    }

    private static Bitmap readPng(HttpURLConnection request) throws IOException {
        try (InputStream in = request.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            for (int size; (size = in.read(buffer)) != -1; ) {
                if (out.size() + size > MAX_PNG_BYTES) return null;
                out.write(buffer, 0, size);
            }
            byte[] png = out.toByteArray();
            BitmapFactory.Options info = new BitmapFactory.Options();
            info.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(png, 0, png.length, info);
            if (info.outWidth != 256 || info.outHeight != 256) return null;
            return BitmapFactory.decodeByteArray(png, 0, png.length);
        }
    }

    private void drawLine(Canvas canvas, RouteLine line, double world, double left, double top) {
        Path path = new Path();
        Point first = line.points.get(0);
        path.moveTo((float)(first.x * world - left), (float)(first.y * world - top));
        for (int i = 1; i < line.points.size(); i++) {
            Point point = line.points.get(i);
            path.lineTo((float)(point.x * world - left), (float)(point.y * world - top));
        }
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeJoin(Paint.Join.ROUND);
        paint.setPathEffect(line.walk ? walkingDashes : null);
        paint.setColor(WHITE);
        paint.setStrokeWidth(dp(line.walk ? 5 : 8));
        canvas.drawPath(path, paint);
        paint.setColor(line.color);
        paint.setStrokeWidth(dp(line.walk ? 3 : 5));
        canvas.drawPath(path, paint);
        paint.setPathEffect(null);
        paint.setStyle(Paint.Style.FILL);
    }

    private void drawPin(Canvas canvas, Point point, String text, int color, double world, double left, double top) {
        float x = (float)(point.x * world - left), y = (float)(point.y * world - top);
        paint.setTypeface(Typeface.DEFAULT_BOLD);
        paint.setTextSize(dp(12));
        caption(canvas, text, x - paint.measureText(text) / 2 - dp(8), y - dp(14), WHITE, color, 12);
    }

    private void caption(Canvas canvas, String text, float x, float y, int foreground, int background, int size) {
        paint.setStyle(Paint.Style.FILL);
        paint.setTypeface(Typeface.DEFAULT_BOLD);
        paint.setTextSize(dp(size));
        RectF box = new RectF(x, y, x + paint.measureText(text) + dp(16), y + dp(size + 12));
        paint.setColor(background);
        canvas.drawRoundRect(box, dp(12), dp(12), paint);
        paint.setColor(foreground);
        canvas.drawText(text, x + dp(8), y + dp(size + 3), paint);
    }

    /** Compact, continuously visible credit required for the public OSM tiles. */
    static void addOsmCredit(FrameLayout frame) {
        Context context = frame.getContext();
        float density = context.getResources().getDisplayMetrics().density;
        TextView credit = new TextView(context);
        credit.setText("© OpenStreetMap");
        credit.setTextColor(INK);
        credit.setTextSize(11);
        credit.setIncludeFontPadding(false);
        credit.setGravity(Gravity.CENTER);
        credit.setMinimumHeight(Math.round(22 * density));
        credit.setPadding(Math.round(5 * density), Math.round(2 * density),
                Math.round(5 * density), Math.round(2 * density));
        GradientDrawable background = new GradientDrawable();
        background.setColor(WHITE);
        background.setCornerRadius(3 * density);
        credit.setBackground(background);
        credit.setContentDescription("OpenStreetMap 지도 출처 및 라이선스");
        credit.setFocusable(true);
        credit.setOnClickListener(view -> {
            try {
                context.startActivity(new Intent(Intent.ACTION_VIEW,
                        Uri.parse("https://www.openstreetmap.org/copyright")));
            } catch (ActivityNotFoundException unavailable) {
                Toast.makeText(context, "openstreetmap.org/copyright", Toast.LENGTH_SHORT).show();
            }
        });
        FrameLayout.LayoutParams layout = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.END);
        int margin = Math.round(3 * density);
        layout.setMargins(0, 0, margin, margin);
        frame.addView(credit, layout);
    }

    @Override public void close() {
        cancelTileRetry();
        resetPlayback();
        closed = true;
        visible = new HashSet<>();
        workers.shutdownNow();
        tiles.evictAll();
    }
}
