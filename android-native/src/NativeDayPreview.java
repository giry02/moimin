package kr.moimin.android;

import android.animation.ValueAnimator;
import android.graphics.Rect;
import android.view.View;
import android.view.ViewTreeObserver;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import static kr.moimin.android.NativeUi.*;

/** A scroll-aware visit-order preview. The full DAY map retrieves road geometry when available. */
final class NativeDayPreview extends LinearLayout implements View.OnAttachStateChangeListener, ViewTreeObserver.OnPreDrawListener {
    private final MainActivity host;
    private final JSONArray stops;
    private final FrameLayout frame;
    private final TextView play;
    private final Rect visible = new Rect();
    private ViewTreeObserver observer;
    private NativeMapSurface map;
    private final String mapLabel;
    private final Runnable openMap;
    private boolean playing = ValueAnimator.areAnimatorsEnabled();

    NativeDayPreview(MainActivity host, JSONArray stops, String label, Runnable openMap) {
        super(host);
        this.host=host;
        this.stops=stops;
        this.mapLabel=label;
        this.openMap=openMap;
        setOrientation(VERTICAL);
        frame=new FrameLayout(host);
        frame.setBackgroundColor(LIGHT);
        int mapWidth=Math.min(host.getResources().getConfiguration().screenWidthDp,460)-32;
        int mapHeight=Math.max(176,Math.min(240,mapWidth*5/8));
        addView(frame,MATCH,host.dp(mapHeight));

        LinearLayout controls=host.row();
        host.pad(controls,12,0);
        controls.setMinimumHeight(host.dp(44));
        TextView source=host.txt(stops.length()>1?"방문 순서 · 추정 동선":"방문 장소 위치",12,GRAY,false);
        controls.addView(source,host.fill());
        if(stops.length()>1) {
            play=host.link(playing?"동선 일시정지":"동선 재생",INK,this::toggle);
            play.setTextSize(12);
            controls.addView(play,WRAP,WRAP);
        } else play=null;
        addView(controls,MATCH,WRAP);
        addOnAttachStateChangeListener(this);
    }

    private void toggle() {
        playing=!playing;
        if(map!=null && !map.setDayPlayback(playing)) {
            playing=false;
            map.setDayPlayback(false);
            host.toast("재생할 이동 구간이 없거나 애니메이션이 꺼져 있어요.");
        }
        play.setText(playing?"동선 일시정지":"동선 재생");
    }

    @Override public void onViewAttachedToWindow(View view) {
        observer=view.getViewTreeObserver();
        observer.addOnPreDrawListener(this);
    }

    @Override public boolean onPreDraw() {
        boolean hasVisibleArea=frame.isShown()&&frame.getLocalVisibleRect(visible);
        boolean inViewport=hasVisibleArea&&visible.height()>=host.dp(40);
        if(inViewport&&map==null) {
            JSONObject first=stops.optJSONObject(0);
            map=new NativeMapSurface(host,first.optDouble("lat"),first.optDouble("lng"));
            map.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            View open=new View(host);
            open.setContentDescription(mapLabel+" 지도 크게 보기");
            open.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
            host.tappable(open,openMap);
            map.setPreviewAction(open);
            map.showDay(stops,null);
            map.setDayPlayback(playing);
            frame.addView(map,0,new FrameLayout.LayoutParams(MATCH,MATCH));
        }
        if(map!=null) {
            if(!hasVisibleArea) releaseMap();
            else if(map.getVisibility()!=(inViewport?View.VISIBLE:View.INVISIBLE))
                map.setVisibility(inViewport?View.VISIBLE:View.INVISIBLE);
        }
        return true;
    }

    @Override public void onViewDetachedFromWindow(View view) {
        if(observer!=null&&observer.isAlive())observer.removeOnPreDrawListener(this);
        observer=null;
        releaseMap();
    }

    private void releaseMap() {
        if(map==null)return;
        map.close();
        frame.removeView(map);
        map=null;
    }
}
