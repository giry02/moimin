package kr.moimin.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Handler;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

import static kr.moimin.android.NativeUi.*;

/** A distance origin is chosen explicitly and held only in this recommendation session. */
final class NativePlaceDistance {
    static final int REQUEST_PERMISSION = 4206;
    private final MainActivity app;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private double lat = Double.NaN, lng = Double.NaN, radiusKm, promptRadiusKm;
    private String originName = "", automaticHint="", suppressedHint="", requestedHint="";
    private TextView originButton, radiusButton, status;
    private View controls;
    private Runnable changed;
    private LocationManager locationManager;
    private LocationListener listener;
    private Runnable timeout;
    private boolean waiting;
    private Consumer<Location> regionResult;
    private Runnable regionFailure;

    NativePlaceDistance(MainActivity app) { this.app = app; }
    void requestRegion(View window,Consumer<Location> result,Runnable failure){
        controls=window;regionResult=result;regionFailure=failure;
        // AlertDialog.show() can return before the decor is attached. Start on its first
        // UI turn so an already-granted permission doesn't bypass the GPS request.
        window.post(()->{if(active())app.requestRecommendationLocation(this);else failure.run();});
    }
    private void failLookup(String message){
        if(regionFailure!=null)regionFailure.run();else app.toast(message);
    }

    boolean hasOrigin() { return Double.isFinite(lat) && Double.isFinite(lng); }

    void inherit(PlaceRecommendation.Criteria criteria) {
        if(criteria==null||!criteria.hasOrigin())return;
        lat=criteria.originLat;lng=criteria.originLng;radiusKm=criteria.radiusKm;
        originName="선택한 기준 위치";updateControls();
    }

    PlaceRecommendation.Criteria apply(PlaceRecommendation.Criteria criteria) {
        return apply(criteria, 0);
    }

    PlaceRecommendation.Criteria apply(PlaceRecommendation.Criteria criteria, double automaticRadiusKm) {
        if(!automaticHint.isEmpty()&&!automaticHint.equals(criteria.originHint)){
            originName=automaticHint="";lat=lng=Double.NaN;radiusKm=0;updateControls();
        }
        if(!hasOrigin() && !criteria.originHint.isEmpty()&&!criteria.originHint.equals(suppressedHint)) {
            JSONObject exact=criteria.resolveRegisteredOrigin(app.rows("places"));
            if(exact!=null)useVerifiedOrigin(criteria,exact,automaticRadiusKm);
        }
        requestedHint=criteria.originHint;
        promptRadiusKm=criteria.radiusKm;updateControls();
        return hasOrigin() ? criteria.withOrigin(lat, lng, radiusKm) : criteria;
    }

    boolean canLookupOrigin(PlaceRecommendation.Criteria criteria) {
        return !criteria.originHint.equals(suppressedHint)&&criteria.canLookupNamedOrigin(app.rows("places"));
    }

    void useVerifiedOrigin(PlaceRecommendation.Criteria criteria,JSONObject place,double automaticRadiusKm) {
        double y=place.optDouble("lat"),x=place.optDouble("lng");
        if(!usable(y,x)||!place.optBoolean("locationVerified",true))return;
        originName=automaticHint=criteria.originHint;
        lat=y;lng=x;radiusKm=criteria.radiusKm>0?0:automaticRadiusKm;
        updateControls();
    }

    void addControls(LinearLayout parent, Runnable onChange) {
        changed = onChange;
        LinearLayout row = app.row();
        originButton = app.btn("거리 기준 선택", false, this::chooseOrigin);
        originButton.setTextSize(13);
        originButton.setMaxLines(2);
        row.addView(originButton, app.fill());
        app.gap(row, 8);
        radiusButton = app.btn("거리 범위", false, this::chooseRadius);
        radiusButton.setTextSize(13);
        row.addView(radiusButton, app.fill());
        parent.addView(row, MATCH, WRAP);
        status = app.txt("", 12, GRAY, false);
        app.gap(parent, 4);
        parent.addView(status, MATCH, WRAP);
        controls = row;
        row.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            public void onViewAttachedToWindow(View view) { }
            public void onViewDetachedFromWindow(View view) { if (controls == view) cancelLookup(); }
        });
        updateControls();
    }

    private void updateControls() {
        if (originButton == null) return;
        originButton.setText(waiting ? "위치 확인 중…" : hasOrigin() ? originName : "거리 기준 선택");
        originButton.setEnabled(!waiting);
        radiusButton.setEnabled(!waiting && hasOrigin());
        double effective=promptRadiusKm>0?(radiusKm>0?Math.min(promptRadiusKm,radiusKm):promptRadiusKm):radiusKm;
        radiusButton.setText(!hasOrigin() ? "거리 범위" : effective > 0 ? radiusLabel(effective) + " 이내" : "가까운순");
        status.setText(hasOrigin() ? "기준 위치에서의 직선거리" : "현재 위치 또는 기준 장소로 거리 조건을 적용할 수 있어요.");
    }

    private static String radiusLabel(double radius) {
        return radius < 1 ? Math.round(radius * 1000) + "m" : String.format(Locale.ROOT, "%g", radius).replaceFirst("\\.?0+$", "") + "km";
    }

    private void chooseOrigin() {
        if (waiting) return;
        List<String> choices=new ArrayList<>();
        choices.add("현재 위치 사용");choices.add("기준 장소 고르기");
        if(app.canSearchBusinesses())choices.add("카카오 기준 장소 검색");
        if(hasOrigin())choices.add("거리 기준 해제");
        NativeDialogs.builder(app).setTitle("어디를 기준으로 찾을까요?").setItems(choices.toArray(new String[0]), (dialog, choice) -> {
            switch(choices.get(choice)){
            case "현재 위치 사용":app.requestRecommendationLocation(this);break;
            case "기준 장소 고르기":choosePlace();break;
            case "카카오 기준 장소 검색":
                app.businessSearch().pickOrigin(requestedHint,place->{
                    if(active())setOrigin(place.optString("name"),place.optDouble("lat"),place.optDouble("lng"));
                });break;
            default:clear();
            }
        }).setNegativeButton("닫기", null).show();
    }

    private void chooseRadius() {
        if (!hasOrigin()) { chooseOrigin(); return; }
        double[] values = {0, .5, 1, 3, 5, 10, 20};
        String[] labels = {promptRadiusKm>0?"문장 거리 조건 적용":"거리 제한 없음 · 가까운순", "500m 이내", "1km 이내", "3km 이내", "5km 이내", "10km 이내", "20km 이내"};
        int checked = 0;
        for (int i = 0; i < values.length; i++) if (values[i] == radiusKm) checked = i;
        NativeDialogs.builder(app).setTitle("직선거리 범위").setSingleChoiceItems(labels, checked, (dialog, choice) -> {
            radiusKm = values[choice]; dialog.dismiss(); notifyChanged();
        }).setNegativeButton("닫기", null).show();
    }

    private void choosePlace() {
        List<JSONObject> places = new ArrayList<>();
        for (JSONObject place : app.rows("places")) {
            double y = place.optDouble("lat"), x = place.optDouble("lng");
            if (usable(y, x) && (!place.has("locationVerified") || place.optBoolean("locationVerified"))) places.add(place);
        }
        LinearLayout content = app.col(); app.pad(content, 18, 12);
        EditText query = app.input("기준 장소 이름·지역", "", 100);
        query.setContentDescription("기준 장소 검색"); content.addView(query, MATCH, WRAP);
        LinearLayout rows = app.col(); content.addView(rows, MATCH, WRAP);
        ScrollView scroll = new ScrollView(app); scroll.addView(content, MATCH, WRAP);
        AlertDialog dialog = NativeDialogs.builder(app).setTitle("기준 장소 고르기").setView(scroll).setNegativeButton("닫기", null).show();
        Runnable draw = () -> {
            rows.removeAllViews(); String term = query.getText().toString().trim().toLowerCase(Locale.ROOT);
            int shown = 0;
            for (JSONObject place : places) {
                String name = place.optString("name"), area = place.optString("area"), address = place.optString("address");
                if (!term.isEmpty() && !(name + " " + area + " " + address).toLowerCase(Locale.ROOT).contains(term)) continue;
                app.option(rows, "mappin", name, area, () -> { dialog.dismiss(); setOrigin(name, place.optDouble("lat"), place.optDouble("lng")); });
                app.line(rows); if (++shown >= 30) break;
            }
            if (shown == 0) rows.addView(app.txt("좌표가 확인된 기준 장소가 없어요. 검색어를 바꿔 보세요.", 13, GRAY, false));
        };
        query.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            public void onTextChanged(CharSequence s, int start, int before, int count) { draw.run(); }
            public void afterTextChanged(Editable value) { }
        });
        draw.run();
    }

    private static boolean usable(double y, double x) { return y >= 32 && y <= 40 && x >= 123 && x <= 133; }

    private void setOrigin(String name, double y, double x) {
        if (!usable(y, x)) { app.toast("국내 위치를 확인해 주세요."); return; }
        originName = name; automaticHint=suppressedHint=""; lat = y; lng = x; notifyChanged();
    }

    void clear() {
        cancelLookup(); suppressedHint=automaticHint; automaticHint=""; lat = lng = Double.NaN; originName = ""; radiusKm = 0; notifyChanged();
    }

    void resetForPrompt() {
        clear();
        suppressedHint=requestedHint="";
    }

    private void notifyChanged() {
        updateControls();
        if (changed != null && controls != null && controls.isAttachedToWindow()) changed.run();
    }

    private boolean active() { return controls != null && controls.isAttachedToWindow() && !app.isFinishing() && !app.isDestroyed(); }

    @SuppressLint("MissingPermission")
    void locate() {
        if (!active() || waiting) return;
        boolean precise = app.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = app.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!precise && !coarse) { failLookup("거리 기준에 위치 권한이 필요해요. 기준 장소도 선택할 수 있어요."); return; }
        locationManager = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
        if (locationManager == null) { failLookup("위치 기능을 사용할 수 없어요."); return; }
        List<String> providers = locationManager.getProviders(true);
        String provider = precise && providers.contains(LocationManager.GPS_PROVIDER) ? LocationManager.GPS_PROVIDER
            : providers.contains("fused") ? "fused" : providers.contains(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER : "";
        if (provider.isEmpty()) { failLookup("위치 기능을 켜거나 기준 장소를 골라 주세요."); return; }
        waiting = true; updateControls();
        long started = SystemClock.elapsedRealtimeNanos();
        timeout = () -> { cancelLookup(); if (active()) failLookup("새 위치를 확인하지 못했어요. 다시 시도하거나 기준 장소를 골라 주세요."); };
        listener = new LocationListener() {
            @Override public void onProviderEnabled(String provider) { }
            @Override public void onProviderDisabled(String provider) { }
            @Override public void onStatusChanged(String provider,int status,Bundle extras) { }
            @Override public void onLocationChanged(Location location) {
                long measured = location.getElapsedRealtimeNanos();
                if (!waiting || !active() || measured < started || measured > SystemClock.elapsedRealtimeNanos()) return;
                if(regionResult!=null&&(!location.hasAccuracy()||location.getAccuracy()>10000))return;
                cancelLookup();
                if(regionResult!=null){regionResult.accept(location);return;}
                setOrigin(precise ? "현재 위치" : "현재 위치(대략)", location.getLatitude(), location.getLongitude());
            }
        };
        try {
            locationManager.requestLocationUpdates(provider, 0, 0, listener, Looper.getMainLooper());
            handler.postDelayed(timeout, 15000);
        } catch (SecurityException | IllegalArgumentException failure) { cancelLookup(); failLookup("위치 기능을 확인해 주세요."); }
    }

    void cancelLookup() {
        if (timeout != null) handler.removeCallbacks(timeout);
        if (listener != null && locationManager != null) {
            try { locationManager.removeUpdates(listener); } catch (SecurityException ignored) { }
        }
        listener = null; timeout = null; waiting = false;
        updateControls();
    }
}
