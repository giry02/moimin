package kr.moimin.android;
import android.app.Activity;
import android.os.Bundle;
import android.content.pm.ApplicationInfo;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebSettings;
import android.webkit.WebResourceRequest;

/** Test fixture only. Load GitHub Pages directly on the same device, with no packaged web resources. */
public final class MainActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE)==0
                || !getPackageName().equals("kr.moimin.android.webref")) { finish();return; }
        WebView.setWebContentsDebuggingEnabled(true);
        WebView reference=new WebView(this);
        WebSettings s=reference.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUseWideViewPort(true);
        reference.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){
                return r.isForMainFrame()&&!r.getUrl().toString().startsWith("https://giry02.github.io/moimin/");
            }
        });
        setContentView(reference);
        reference.loadUrl("https://giry02.github.io/moimin/#home");
    }
}
