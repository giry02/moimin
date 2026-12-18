package kr.moimin.android;

import android.app.*;
import android.content.*;
import android.content.res.ColorStateList;
import android.graphics.*;
import android.graphics.drawable.*;
import android.net.Uri;
import android.os.*;
import android.text.*;
import android.util.LruCache;
import android.view.*;
import android.view.inputmethod.*;
import android.widget.*;
import java.io.*;
import java.util.concurrent.*;

abstract class NativeUi extends Activity {
    static final int WHITE=0xffffffff,INK=0xff171716, GRAY=0xff6f6f69, LIGHT=0xfff1f1ee,
        PAPER=0xfff8f8f6, LINE=0xffe9e9e5, CORAL=0xffff5a3d, RED=0xffb63b25, BLUSH=0xffffeee9, MID=0xff858991,
        TEAL=0xff13715e, MATCH=-1, WRAP=-2;
    LinearLayout header;
    abstract void go(String target);
    abstract void back();
    abstract boolean showNav();
    abstract String activeTab();
    private final ExecutorService pictures=Executors.newFixedThreadPool(2);
    private final LruCache<String,Bitmap> cache=new LruCache<String,Bitmap>(16*1024*1024){
        @Override protected int sizeOf(String key, Bitmap value){return value.getAllocationByteCount();}
    };
    private Toast currentToast;
    int dp(int unit){return Math.round(unit*getResources().getDisplayMetrics().density);}
    static ProgressBar spinner(Context context, int sizeDp) {
        ProgressBar progress = new ProgressBar(context, null, android.R.attr.progressBarStyleSmall);
        progress.setIndeterminate(true);
        progress.setIndeterminateTintList(ColorStateList.valueOf(INK));
        int size = Math.round(sizeDp * context.getResources().getDisplayMetrics().density);
        progress.setLayoutParams(new LinearLayout.LayoutParams(size, size));
        progress.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return progress;
    }
    static LinearLayout loadingRow(Context context, String label) {
        float density = context.getResources().getDisplayMetrics().density;
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        row.setMinimumHeight(Math.round(58 * density));
        int horizontal = Math.round(16 * density), vertical = Math.round(12 * density);
        row.setPadding(horizontal, vertical, horizontal, vertical);
        ProgressBar progress = spinner(context, 22);
        LinearLayout.LayoutParams spinnerLayout = new LinearLayout.LayoutParams(progress.getLayoutParams());
        spinnerLayout.setMarginEnd(Math.round(10 * density));
        row.addView(progress, spinnerLayout);
        TextView status = new TextView(context);
        status.setText(label);
        status.setTextSize(14);
        status.setTextColor(GRAY);
        status.setIncludeFontPadding(false);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        row.addView(status, new LinearLayout.LayoutParams(WRAP, WRAP));
        return row;
    }
    void toast(String s){ if(currentToast!=null)currentToast.cancel();currentToast=Toast.makeText(this,s,Toast.LENGTH_SHORT);currentToast.show(); }
    void dismissKeys(){
        View f=getCurrentFocus();
        if(f!=null){((InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(f.getWindowToken(),0);f.clearFocus();}
    }
    LinearLayout col(){LinearLayout v=new LinearLayout(this);v.setOrientation(LinearLayout.VERTICAL);return v;}
    LinearLayout row(){LinearLayout v=new LinearLayout(this);v.setGravity(Gravity.CENTER_VERTICAL);return v;}
    void pad(View v,int x,int y){v.setPadding(dp(x),dp(y),dp(x),dp(y));}
    LinearLayout.LayoutParams lp(int w,int h){return new LinearLayout.LayoutParams(w,h);}
    LinearLayout.LayoutParams fill(){return new LinearLayout.LayoutParams(0,WRAP,1f);}
    LinearLayout.LayoutParams rest(){return new LinearLayout.LayoutParams(MATCH,0,1f);}
    void gap(LinearLayout v,int n){v.addView(new Space(this),v.getOrientation()==LinearLayout.VERTICAL?lp(1,dp(n)):lp(dp(n),1));}
    void line(LinearLayout v){View sep=new View(this); sep.setBackgroundColor(LINE);v.addView(sep,MATCH,Math.max(1,dp(1)/2));}
    GradientDrawable bg(int color,int radius){GradientDrawable g=new GradientDrawable();g.setColor(color);g.setCornerRadius(dp(radius));return g;}
    GradientDrawable border(int color,int radius){GradientDrawable g=bg(color,radius);g.setStroke(dp(1),LINE);return g;}
    void tappable(View v,Runnable r){
        v.setOnClickListener(x->r.run());v.setFocusable(true);
        v.setForeground(new RippleDrawable(ColorStateList.valueOf(0x1b7a7e86),null,bg(WHITE,12)));
    }
    TextView txt(String s,int size,int color,boolean bold){
        TextView v=new TextView(this);v.setText(s);v.setTextSize(size);v.setTextColor(color);
        v.setIncludeFontPadding(false);v.setLineSpacing(dp(3),1f);v.setLetterSpacing(-.015f);
        if(bold) v.setTypeface(Typeface.create("sans-serif-medium",Typeface.BOLD));
        return v;
    }
    TextView limit(TextView v,int lines){v.setMaxLines(lines);v.setEllipsize(TextUtils.TruncateAt.END);return v;}

    GradientDrawable chatBubble(boolean own) {
        GradientDrawable bubble = bg(own ? 0xffffede6 : WHITE, 16);
        bubble.setStroke(dp(1), own ? 0xfff7dfd3 : LINE);
        float rounded = dp(16), leading = dp(own ? 16 : 4), trailing = dp(own ? 4 : 16);
        bubble.setCornerRadii(new float[]{leading, leading, trailing, trailing, rounded, rounded, rounded, rounded});
        return bubble;
    }
    TextView chatSendButton(EditText input, Runnable send) {
        TextView button = txt("전송", 15, 0xff492f27, true);
        button.setGravity(Gravity.CENTER);
        button.setSingleLine(true);
        button.setMinWidth(dp(64));
        button.setMinHeight(dp(60));
        pad(button, 12, 9);
        int[] disabled = {-android.R.attr.state_enabled};
        int[] enabled = {android.R.attr.state_enabled};
        GradientDrawable active = bg(0xfff4c6b6, 14);
        active.setStroke(dp(1), 0xffe9ae9b);
        StateListDrawable colors = new StateListDrawable();
        colors.addState(disabled, border(0xffefeeeb, 14));
        colors.addState(enabled, active);
        button.setBackground(colors);
        button.setTextColor(new ColorStateList(new int[][]{disabled, enabled}, new int[]{0xff71665e, 0xff492f27}));
        tappable(button, send);
        button.setEnabled(!input.getText().toString().trim().isEmpty());
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence text, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence text, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable text) {
                button.setEnabled(!text.toString().trim().isEmpty());
            }
        });
        return button;
    }
    void addChatQuote(LinearLayout bubble, String author, String original, boolean own) {
        // Measure the quote independently from a one-character reply.
        bubble.setMinimumWidth(dp(182));
        LinearLayout quote = col();
        quote.setMinimumWidth(dp(156));
        quote.setBackground(bg(own ? 0xfff8dfd4 : 0xfff1f3ef, 9));
        pad(quote, 9, 7);
        int titleColor = 0xff47695a;
        int textColor = 0xff624d44;
        String title = author.isEmpty() ? "이전 메시지에 답장"
                : author + ("나".equals(author) ? "에게 답장" : "님에게 답장");
        quote.addView(limit(txt(title, 12, titleColor, true), 1), WRAP, WRAP);
        if (!original.isEmpty()) {
            gap(quote, 4);
            quote.addView(limit(txt(original.replace('\n', ' ').replace('\r', ' ').trim(), 12, textColor, false), 2), WRAP, WRAP);
        }
        bubble.addView(quote, WRAP, WRAP);
        gap(bubble, 7);
    }
    TextView btn(String s,boolean dark,Runnable r){
        TextView v=txt(s,15,dark?WHITE:INK,true);v.setGravity(Gravity.CENTER);v.setMinHeight(dp(44));
        v.setBackground(dark?bg(INK,10):border(WHITE,10));pad(v,12,9);tappable(v,r);return v;
    }
    TextView chip(String s,boolean on,Runnable r){
        TextView v=txt(s,13,on?WHITE:GRAY,true);v.setGravity(Gravity.CENTER);
        v.setBackground(bg(on?INK:LIGHT,20));pad(v,14,9);v.setMinHeight(dp(37));v.setSelected(on);tappable(v,r);return v;
    }
    TextView link(String s,int color,Runnable r){
        TextView v=txt(s,14,color,true);v.setGravity(Gravity.CENTER);v.setMinHeight(dp(44));pad(v,6,8);tappable(v,r);return v;
    }
    TextView badge(String s,int fg,int color){
        TextView v=txt(s,12,fg,true);v.setBackground(bg(color,8));pad(v,9,5);v.setGravity(Gravity.CENTER);return v;
    }
    EditText input(String hint,String value,int max){
        EditText v=new EditText(this);v.setSingleLine(true);v.setTextSize(15);v.setTextColor(INK);v.setHintTextColor(MID);v.setHint(hint);v.setText(value);
        v.setBackground(bg(LIGHT,12));pad(v,14,12);v.setMinHeight(dp(50));v.setFilters(new InputFilter[]{new InputFilter.LengthFilter(max)});
        v.setImeOptions(EditorInfo.IME_ACTION_DONE|EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        return v;
    }
    Drawable iconDraw(String key,int color,int size){
        int id=getResources().getIdentifier(key.equals("launcher")?key:"ic_"+key,"drawable",getPackageName());
        if(id==0) id=android.R.drawable.ic_menu_help;
        Drawable d=getDrawable(id).mutate();if(color!=0)d.setTint(color);d.setBounds(0,0,dp(size),dp(size));return d;
    }
    ImageView icon(String key,int size,int color){
        ImageView img=new ImageView(this);img.setImageDrawable(iconDraw(key,color,size));img.setScaleType(ImageView.ScaleType.FIT_CENTER);
        img.setLayoutParams(lp(dp(size),dp(size)));img.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);return img;
    }
    ImageView action(String key,String label,Runnable r){
        ImageView v=icon(key,22,INK);v.setContentDescription(label);v.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        v.setLayoutParams(lp(dp(44),dp(44)));pad(v,11,11);tappable(v,r);return v;
    }
    void withIcon(TextView text,String key,int color,int size){
        text.setCompoundDrawables(iconDraw(key,color,size),null,null,null);text.setCompoundDrawablePadding(dp(6));
    }
    LinearLayout section(LinearLayout parent,String title,String label,Runnable r){
        LinearLayout row=row();row.setMinimumHeight(dp(50));row.addView(txt(title,18,INK,true),fill());
        if(label!=null)row.addView(link(label,GRAY,r));parent.addView(row,MATCH,WRAP);return row;
    }
    void option(LinearLayout parent,String iconName,String title,String note,Runnable r){
        LinearLayout v=row();v.setMinimumHeight(dp(56));pad(v,0,12);v.addView(icon(iconName,20,INK));gap(v,13);
        LinearLayout c=col();c.addView(txt(title,15,INK,true)); if(!TextUtils.isEmpty(note)){gap(c,4);c.addView(txt(note,13,GRAY,false));}
        v.addView(c,fill());gap(v,8);v.addView(icon("chevronright",17,MID));tappable(v,r);parent.addView(v,MATCH,WRAP);
    }
    LinearLayout strip(LinearLayout parent){
        HorizontalScrollView scroll=new HorizontalScrollView(this);scroll.setHorizontalScrollBarEnabled(false);scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
        LinearLayout v=row();scroll.addView(v,WRAP,WRAP);parent.addView(scroll,MATCH,WRAP);return v;
    }
    LinearLayout scroll(LinearLayout parent){
        ScrollView sv=new ScrollView(this);sv.setVerticalScrollBarEnabled(false);sv.setFillViewport(true);
        LinearLayout v=col();v.setPadding(dp(16),0,dp(16),dp(28));sv.addView(v,MATCH,WRAP);parent.addView(sv,rest());return v;
    }
    LinearLayout screen(String title,boolean leading){
        dismissKeys();
        FrameLayout windowContent = new FrameLayout(this);
        windowContent.setBackgroundColor(PAPER);
        LinearLayout root = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(MeasureSpec.getSize(widthSpec), dp(460));
                super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), heightSpec);
            }
        };
        root.setOrientation(LinearLayout.VERTICAL);
        root.setFocusableInTouchMode(true);
        windowContent.addView(root, new FrameLayout.LayoutParams(MATCH, MATCH, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        header=row();header.setPadding(dp(leading?4:16),dp(4),dp(16),dp(4));header.setMinimumHeight(dp(56));
        if(leading)header.addView(action("arrowleft","뒤로",this::back));
        if(!TextUtils.isEmpty(title)){
            header.addView(limit(txt(title,20,INK,true),2),fill());root.addView(header,MATCH,WRAP); line(root);
        }
        LinearLayout body=col();root.addView(body,rest());
        if(showNav()){
            line(root);LinearLayout nav=row();nav.setBackgroundColor(0xfffcfcfa);pad(nav,10,2);
            String[] targets={"home","find","mine","chats","profile"};
            String[] labels={"홈","모임 찾기","내 모임","대화함","마이"};
            String[] icons={"house","compass","users","messagecircle","circleuserround"};
            for(int i=0;i<targets.length;i++){
                String target=targets[i];boolean active=target.equals(activeTab());int tint=active?INK:GRAY;
                LinearLayout item=col();item.setGravity(Gravity.CENTER);item.setMinimumHeight(dp(66));pad(item,0,6);
                item.addView(icon(icons[i],23,tint));gap(item,4);
                TextView t=txt(labels[i],12,tint,active);t.setGravity(Gravity.CENTER);item.addView(t);
                item.setSelected(active);tappable(item,()->go(target));nav.addView(item,fill());
            }
            root.addView(nav,MATCH,WRAP);
        }
        setContentView(windowContent);
        SafeInsets.apply(getWindow(), windowContent);
        root.requestFocus();
        return body;
    }
    private InputStream imageStream(String path) throws Exception{
        if(path.startsWith("content://"))return getContentResolver().openInputStream(Uri.parse(path));
        return getAssets().open(path);
    }
    private String bundledPhotoPath(String path) {
        if (path.startsWith("/media/catalog/") && !path.contains("..")
                && path.matches("/media/catalog/[A-Za-z0-9_./-]+")) return path.substring(1);
        return path;
    }
    private void loadPhotoPlaceholder(ImageView view) {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            view.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
            view.setImageDrawable(iconDraw("image", 0xffafa99f, 24));
        });
    }
    ImageView photo(String path,int size,int radius){
        ImageView v=new ImageView(this);v.setScaleType(ImageView.ScaleType.CENTER_CROP);v.setLayoutParams(lp(dp(size),dp(size)));
        v.setBackground(bg(0xffedece9,radius));v.setClipToOutline(true);
        if(path==null||path.isEmpty()){
            v.setImageDrawable(iconDraw("mappin",0xffafa99f,26));v.setScaleType(ImageView.ScaleType.CENTER);return v;
        }
        String source = bundledPhotoPath(path);
        String key=source+"@"+size;Bitmap previous=cache.get(key);
        if(previous!=null){v.setImageBitmap(previous);return v;}
        int target=Math.min(1440,dp(size));
        pictures.execute(()->{
            if(isDestroyed())return;
            Bitmap image=cache.get(key);
            if(image==null){
                BitmapFactory.Options o=new BitmapFactory.Options();o.inJustDecodeBounds=true;
                try(InputStream in=imageStream(source)){BitmapFactory.decodeStream(in,null,o);}
                catch(Exception unavailable){loadPhotoPlaceholder(v);return;}
                if(o.outWidth<=0||o.outHeight<=0){loadPhotoPlaceholder(v);return;}
                o.inSampleSize=1;
                while(Math.max(o.outWidth,o.outHeight)/o.inSampleSize>=target*2)o.inSampleSize*=2;
                o.inJustDecodeBounds=false;
                try(InputStream in=imageStream(source)){image=BitmapFactory.decodeStream(in,null,o);}
                catch(Exception unavailable){loadPhotoPlaceholder(v);return;}
                if(image==null){loadPhotoPlaceholder(v);return;}
                cache.put(key,image);
            }
            Bitmap ready=image;
            runOnUiThread(()->{if(!isDestroyed())v.setImageBitmap(ready);});
        });return v;
    }
    @Override protected void onDestroy(){pictures.shutdownNow();cache.evictAll();super.onDestroy();}
}
