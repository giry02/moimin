package kr.moimin.android;

import android.app.Activity;
import android.content.*;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.*;
import android.widget.Toast;
import java.io.*;
import java.util.*;
import org.json.JSONObject;
import static android.Manifest.permission.*;

/** The deployed screens own navigation, account and product state. Android owns device services. */
public final class MainActivity extends Activity {
    static final String ORIGIN="https://giry02.github.io";
    static final String ROOT="/moimin/";
    static final String HOME=ORIGIN+ROOT+"#home";
    static final int GPS=10, FILE=11;
    private WebView view;
    private WebMessagePort sender;
    private String requestedOrigin;
    private GeolocationPermissions.Callback gpsCallback;
    private ValueCallback<Uri[]> fileCallback;
    private Uri photo;
    private static boolean ours(Uri uri){
        return uri!=null && "https".equals(uri.getScheme()) && "giry02.github.io".equals(uri.getEncodedAuthority());
    }
    private static boolean main(String url) {
        if(url==null)return false;
        Uri uri=Uri.parse(url);
        return ours(uri) && (ROOT.equals(uri.getEncodedPath()) || (ROOT+"index.html").equals(uri.getEncodedPath()));
    }
    private boolean inApp(){return view!=null && main(view.getUrl());}

    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        boolean qa=(getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE)!=0;
        WebView.setWebContentsDebuggingEnabled(qa);
        view=new WebView(this);
        WebSettings s=view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setUseWideViewPort(true);
        view.setBackgroundColor(0xfff8f8f6);
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);
        view.setWebViewClient(new WebViewClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                return asset(getAssets(),r);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r){
                Uri target=r.getUrl();
                if (!r.isForMainFrame()) return !"https".equals(target.getScheme()) && !"about:blank".equals(target.toString());
                if(main(target.toString()))return false;
                String scheme=target.getScheme();
                if(r.hasGesture() && ("https".equals(scheme)||"tel".equals(scheme)||"mailto".equals(scheme)||"kakaomap".equals(scheme))){
                    try{startActivity(new Intent("tel".equals(scheme)?Intent.ACTION_DIAL:Intent.ACTION_VIEW,target));}
                    catch(ActivityNotFoundException e){Toast.makeText(MainActivity.this,"링크를 열 수 있는 앱이 없어요.",Toast.LENGTH_SHORT).show();}
                }
                return true;
            }
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){
                closePort();
            }
            @Override public void onPageFinished(WebView v,String url){
                if(inApp() && main(url))enableAndroidShare(v);
            }
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail details){
                if (v==view) { closePort(); view=null; v.destroy();recreate(); }
                return true;
            }
        });
        view.setWebChromeClient(new WebChromeClient(){
            @Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback cb) {
                if(!inApp() || !ours(Uri.parse(origin)) || gpsCallback!=null){cb.invoke(origin,false,false);return;}
                if(hasLocation()){cb.invoke(origin,true,false);return;}
                gpsCallback=cb; requestedOrigin=origin;
                requestPermissions(new String[]{ACCESS_FINE_LOCATION,ACCESS_COARSE_LOCATION},GPS);
            }
            @Override public void onGeolocationPermissionsHidePrompt(){gpsCallback=null;}
            @Override public boolean onShowFileChooser(WebView v,ValueCallback<Uri[]> cb,FileChooserParams params){
                if(!inApp() || fileCallback!=null)return false;
                fileCallback=cb;
                String type=String.join(",",params.getAcceptTypes()).toLowerCase(Locale.ROOT);
                if(params.isCaptureEnabled() && type.contains("image")){
                    try {
                        photo=CaptureProvider.create(MainActivity.this);
                        Intent camera=new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT,photo)
                          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                        camera.setClipData(ClipData.newRawUri("스팟인모임",photo));
                        startActivityForResult(camera,FILE);
                        return true;
                    } catch(IOException|ActivityNotFoundException|SecurityException e){photo=null;}
                }
                Intent picker=params.createIntent();
                if(params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE)picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);
                if(type.contains("video")&&type.contains("image"))picker.setType("*/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/*","video/*"});
                try {startActivityForResult(picker,FILE);return true;}
                catch(ActivityNotFoundException e){fileCallback=null;return false;}
            }
        });
        final AssetManager publicFiles=getApplicationContext().getAssets();
        ServiceWorkerController.getInstance().setServiceWorkerClient(new StaticFiles(publicFiles));
        setContentView(view);
        if (state==null || view.restoreState(state)==null) view.loadUrl(HOME);
    }

    private static final class StaticFiles extends ServiceWorkerClient {
        private final AssetManager files;
        StaticFiles(AssetManager files){this.files=files;}
        @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest r){return asset(files,r);}
    }
    private static WebResourceResponse asset(AssetManager files,WebResourceRequest req){
        Uri u=req.getUrl();
        if(!ours(u))return null;
        String path=u.getEncodedPath();
        if(path==null || !path.startsWith(ROOT) || !"GET".equals(req.getMethod()))return missing();
        String relative=path.substring(ROOT.length());
        if(relative.isEmpty())relative="index.html";
        if(req.isForMainFrame()&&!"index.html".equals(relative))return missing();
        if(!relative.matches("[a-zA-Z0-9_.\\-/]+")||relative.contains("..")||relative.startsWith("/"))return missing();
        String ext=relative.substring(relative.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
        String mime;
        switch(ext){
            case "html":mime="text/html";break;
            case "js":mime="text/javascript";break;
            case "css":mime="text/css";break;
            case "json":mime="application/json";break;
            case "gz":mime="application/gzip";break;
            case "wasm":mime="application/wasm";break;
            case "txt":case "md":mime="text/plain";break;
            default:mime=MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        }
        if(mime==null)mime="application/octet-stream";
        String encoding=mime.startsWith("text/")||ext.equals("json")?"UTF-8":null;
        try {return new WebResourceResponse(mime,encoding,200,"OK",Collections.singletonMap("X-Content-Type-Options","nosniff"),files.open(relative));}
        catch(IOException e){return missing();}
    }
    private static WebResourceResponse missing(){return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));}
    private void closePort(){if(sender!=null){sender.close();sender=null;}}
    private void enableAndroidShare(WebView v){
        if(sender!=null)return;
        // Bind a send-only share port to the packaged top-level document, never to third-party frames.
        WebMessagePort[] pair=v.createWebMessageChannel();
        sender=pair[0];
        sender.setWebMessageCallback(new WebMessagePort.WebMessageCallback(){
            @Override public void onMessage(WebMessagePort port,WebMessage message){
                if(!inApp() || port!=sender || !hasWindowFocus() || message.getData()==null || message.getData().length()>12000)return;
                try {
                    JSONObject payload=new JSONObject(message.getData());
                    String text=payload.getString("text");
                    if(text.trim().isEmpty())return;
                    Intent share=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,text)
                        .putExtra(Intent.EXTRA_SUBJECT,payload.optString("title"));
                    startActivity(Intent.createChooser(share,null));
                } catch(Exception ignored){Toast.makeText(MainActivity.this,"기기에서 공유 창을 열 수 없어요.",Toast.LENGTH_SHORT).show();}
            }
        });
        v.evaluateJavascript("(function(){if(navigator.share)return;function receive(e){if(e.data!=='moimin-share-v1'||e.ports.length!==1)return;"
           +"window.removeEventListener('message',receive);const port=e.ports[0];navigator.share=async function(p){"
           +"if(navigator.userActivation&&!navigator.userActivation.isActive)throw new DOMException('Tap to share','NotAllowedError');"
           +"port.postMessage(JSON.stringify({title:p.title||'',text:[p.text,p.url].filter(Boolean).join('\\n')}));};}"
           +"window.addEventListener('message',receive);})()",null);
        v.postWebMessage(new WebMessage("moimin-share-v1",new WebMessagePort[]{pair[1]}),Uri.parse(ORIGIN));
    }
    private boolean hasLocation(){return checkSelfPermission(ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED||
            checkSelfPermission(ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED;}
    @Override public void onRequestPermissionsResult(int code,String[] names,int[] results){
        super.onRequestPermissionsResult(code,names,results);
        if(code==GPS && gpsCallback!=null){
            GeolocationPermissions.Callback cb=gpsCallback;gpsCallback=null;
            cb.invoke(requestedOrigin,inApp()&&hasLocation(),false);
        }
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(code!=FILE||fileCallback==null)return;
        ArrayList<Uri> selected=new ArrayList<>();
        if(inApp() && result==RESULT_OK){
            if(photo!=null)selected.add(photo);
            else if(data!=null && data.getClipData()!=null){
                ClipData items=data.getClipData();
                for(int i=0;i<items.getItemCount();i++)selected.add(items.getItemAt(i).getUri());
            }else if(data!=null)selected.add(data.getData());
        }
        if(photo!=null)revokeUriPermission(photo,Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
        selected.removeIf(u->u==null||!"content".equals(u.getScheme())||(!u.equals(photo)&&(getPackageName()+".capture").equals(u.getAuthority())));
        ValueCallback<Uri[]> cb=fileCallback;fileCallback=null;photo=null;
        cb.onReceiveValue(selected.isEmpty()?null:selected.toArray(new Uri[0]));
    }
    @Override protected void onSaveInstanceState(Bundle out){super.onSaveInstanceState(out);if(view!=null)view.saveState(out);}
    @Override public void onBackPressed(){if(view!=null&&view.canGoBack())view.goBack();else super.onBackPressed();}
    @Override protected void onDestroy(){
        closePort();
        if(fileCallback!=null)fileCallback.onReceiveValue(null);
        if(gpsCallback!=null)gpsCallback.invoke(requestedOrigin,false,false);
        if(view!=null){view.destroy();view=null;}
        super.onDestroy();
    }
}
