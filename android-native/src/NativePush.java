package kr.moimin.android;

import android.Manifest;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import org.json.JSONObject;
import org.json.JSONArray;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/** Baseline APKs omit the provider. The Firebase build supplies the official SDK bridge. */
final class NativePush {
    interface Provider {
        String project(Context context);
        boolean configure(Context context, JSONObject options);
        void token(Context context, Consumer<String> done);
        void enableAutoInit(Context context);
        void deleteToken(Context context);
    }

    private static final String RPC="/api/rpc/moimin_android_push_";
    private static final String OPEN="kr.moimin.android.action.PUSH_OPEN";
    private static final String CHANNEL="moimin-inbox";
    private static final int PERMISSION=4291;
    private static final Pattern UUID_PATTERN=Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private static final ExecutorService IO=Executors.newSingleThreadExecutor();
    private static final AtomicBoolean syncing=new AtomicBoolean();
    private static final AtomicInteger registrationRevision=new AtomicInteger();
    private static String pendingTarget;
    private static String registeredToken;
    private static String registeredMuteState="";

    private NativePush() {}

    private static Provider provider() {
        try {
            return (Provider)Class.forName("kr.moimin.android.FirebasePushProvider").getDeclaredConstructor().newInstance();
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return null;
        }
    }

    static boolean available(Context context) {
        return provider()!=null;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("moimin-android-push",Context.MODE_PRIVATE);
    }

    private static synchronized String installation(Context context) {
        SharedPreferences state=prefs(context);
        String value=state.getString("installation","");
        if (!UUID_PATTERN.matcher(value).matches()) {
            value=UUID.randomUUID().toString();
            state.edit().putString("installation",value).apply();
        }
        return value;
    }

    private static boolean enabled(Context context, NativeAccount.Session session) {
        SharedPreferences state=prefs(context);
        return state.getBoolean("enabled",false) && session!=null
            && session.id.equals(state.getString("actor","")) && session.origin.equals(state.getString("origin",""));
    }

    private static JSONObject rpc(Context context, NativeAccount.Session session, String action, JSONObject fields) throws Exception {
        fields.put("p_installation_id",installation(context));
        return (JSONObject)session.request(RPC+action,fields);
    }

    private static void message(MainActivity activity, String text) {
        activity.runOnUiThread(()->{ if (!activity.isDestroyed()) activity.toast(text); });
    }

    static void showSettings(MainActivity activity) {
        Provider sdk=provider();
        NativeAccount.Session session=NativeAccount.current;
        if (sdk==null || session==null) return;
        IO.execute(()->{
            try {
                String project=sdk.project(activity);
                if(project.isEmpty()){
                    JSONObject config=session.pushConfiguration().optJSONObject("android");
                    if(config==null||!sdk.configure(activity.getApplicationContext(),config)){
                        message(activity,"운영 서버의 Android 푸시 연결이 준비되면 시스템 알림을 켤 수 있어요. 앱 안의 알림은 계속 이용할 수 있어요.");return;
                    }
                    project=sdk.project(activity);
                }
                JSONObject status=rpc(activity,session,"status",new JSONObject().put("p_project",project));
                if (!status.optBoolean("available")) {
                    message(activity,"서버의 Android 푸시 설정이 필요해요.");
                    return;
                }
                String configuredProject=project;
                activity.runOnUiThread(()->{
                    if (NativeAccount.current==session && !activity.isDestroyed()) {
                        showControls(activity,session,sdk,configuredProject);
                    }
                });
            } catch(Exception unavailable) { message(activity,"서버 알림 설정을 불러오지 못했어요."); }
        });
    }

    private static void showControls(MainActivity activity,NativeAccount.Session session,Provider sdk,String project) {
        boolean optedIn=enabled(activity,session);
        NativeDialogs.builder(activity).setTitle("시스템 알림")
            .setMessage(optedIn ? "이 기기는 앱을 닫은 뒤에도 새 대화와 공지를 받을 수 있어요."
                : "앱이 닫혀 있을 때도 새 대화와 공지를 받으려면 이 기기의 알림을 켜 주세요.")
            .setNegativeButton("닫기",null)
            .setPositiveButton(optedIn?"끄기":"켜기",(dialog,which)->{
                if (optedIn) IO.execute(()->{
                    if (NativeAccount.current!=session) return;
                    boolean removed=disable(activity,session,sdk);
                    message(activity,removed?"이 기기의 시스템 알림을 껐어요.":"이 기기에서 알림을 껐어요. 서버 연결을 확인해 주세요.");
                });
                else if (Build.VERSION.SDK_INT>=33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) {
                    activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},PERMISSION);
                } else register(activity,session,sdk,project,true);
            }).show();
    }

    static boolean permissionResult(MainActivity activity,int requestCode) {
        if (requestCode!=PERMISSION) return false;
        Provider sdk=provider();
        NativeAccount.Session session=NativeAccount.current;
        if (Build.VERSION.SDK_INT<33 || activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED) {
            if (sdk!=null && session!=null) register(activity,session,sdk,sdk.project(activity),true);
        } else message(activity,"시스템 알림을 받으려면 알림 권한을 허용해 주세요.");
        return true;
    }

    static void resume(MainActivity activity) {
        Provider sdk=provider();
        NativeAccount.Session session=NativeAccount.current;
        if (sdk==null || session==null) return;
        String project=sdk.project(activity);
        if (project.isEmpty()) return;
        if (enabled(activity,session)) register(activity,session,sdk,project,false);
        String target=pendingTarget;
        if (target==null) return;
        pendingTarget=null;
        IO.execute(()->{
            try {
                JSONObject destination=rpc(activity,session,"open",new JSONObject().put("p_target",target));
                activity.runOnUiThread(()->{
                    if (NativeAccount.current==session && !activity.isDestroyed()) activity.openPushDestination(destination);
                });
            } catch(Exception unavailable) {
                message(activity,"로그인한 계정에서 볼 수 있는 알림인지 확인해 주세요.");
            }
        });
    }

    static boolean handleIntent(MainActivity activity, Intent intent) {
        if (intent==null || !OPEN.equals(intent.getAction())) return false;
        String target=intent.getStringExtra("target");
        intent.removeExtra("target");
        intent.setAction(null);
        if (target==null || !UUID_PATTERN.matcher(target).matches() || !available(activity)) return true;
        pendingTarget=target;
        if (NativeAccount.current==null) activity.go("login");
        else resume(activity);
        return true;
    }

    private static void register(MainActivity activity,NativeAccount.Session session,Provider sdk,String project,boolean explicit) {
        if (project.isEmpty() || !syncing.compareAndSet(false,true)) return;
        int revision=registrationRevision.get();
        Context context=activity.getApplicationContext();
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        if (manager==null || !manager.areNotificationsEnabled()) {
            syncing.set(false);
            if (explicit) message(activity,"휴대폰 설정에서 앱의 알림을 허용해 주세요.");
            return;
        }
        sdk.token(context,token->IO.execute(()->{
            try {
                if (NativeAccount.current!=session || registrationRevision.get()!=revision) return;
                if (token==null || token.isEmpty()) throw new IllegalStateException();
                JSONArray muted=NativeChatPreferences.mutedJson(context,session);
                String muteState=muted.toString();
                if (!explicit && (!enabled(context,session) || token.equals(registeredToken)&&muteState.equals(registeredMuteState))) return;
                JSONObject fields=new JSONObject().put("p_project",project).put("p_token",token).put("p_muted_rooms",muted);
                if (!rpc(context,session,"register",fields).optBoolean("ok")) throw new IllegalStateException();
                if (NativeAccount.current!=session || registrationRevision.get()!=revision) {
                    if (NativeAccount.current==session) rpc(context,session,"remove",new JSONObject());
                    return;
                }
                registeredToken=token;
                registeredMuteState=muteState;
                prefs(context).edit().putBoolean("enabled",true).putString("actor",session.id).putString("origin",session.origin).apply();
                sdk.enableAutoInit(context);
                if (explicit) message(activity,"이 기기의 시스템 알림을 켰어요.");
            } catch(Exception unavailable) {
                if (explicit) message(activity,"서버 알림을 연결하지 못했어요. 연결 상태를 확인해 주세요.");
            } finally { syncing.set(false); }
        }));
    }

    static void onToken(Context context,String token) {
        NativeAccount.Session session=NativeAccount.current;
        Provider sdk=provider();
        if (token==null || sdk==null || !enabled(context,session)) return;
        String project=sdk.project(context);
        IO.execute(()->{
            if (NativeAccount.current!=session || !enabled(context,session) || project.isEmpty()) return;
            try {
                JSONObject fields=new JSONObject().put("p_project",project).put("p_token",token).put("p_muted_rooms",NativeChatPreferences.mutedJson(context,session));
                if (rpc(context,session,"register",fields).optBoolean("ok")) {registeredToken=token;registeredMuteState=fields.getJSONArray("p_muted_rooms").toString();}
            } catch(Exception unavailable) { /* The next active app session checks registration again. */ }
        });
    }

    private static boolean disable(Context context,NativeAccount.Session session,Provider sdk) {
        registrationRevision.incrementAndGet();
        prefs(context).edit().remove("actor").remove("origin").putBoolean("enabled",false).apply();
        registeredToken=null;
        registeredMuteState="";
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        if (manager!=null) manager.cancelAll();
        sdk.deleteToken(context);
        try { return rpc(context,session,"remove",new JSONObject()).optBoolean("ok"); }
        catch(Exception unavailable) { return false; }
    }

    static void signOut(Context context,NativeAccount.Session session) {
        Provider sdk=provider();
        if (sdk==null || session==null) return;
        if (enabled(context,session) || syncing.get()) disable(context,session,sdk);
    }

    static void receive(Context context,String target) {
        if (target==null || !UUID_PATTERN.matcher(target).matches() || !prefs(context).getBoolean("enabled",false)) return;
        NotificationManager manager=context.getSystemService(NotificationManager.class);
        if (manager==null || !manager.areNotificationsEnabled()) return;
        NotificationChannel channel=new NotificationChannel(CHANNEL,"모임·약속 대화",NotificationManager.IMPORTANCE_DEFAULT);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
        Intent open=new Intent(context,MainActivity.class).setAction(OPEN)
            .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .setData(Uri.parse("moimin-push://open/"+target)).putExtra("target",target);
        PendingIntent tap=PendingIntent.getActivity(context,0,open,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        int icon=context.getResources().getIdentifier("ic_bell","drawable",context.getPackageName());
        Notification notification=new Notification.Builder(context,CHANNEL)
            .setSmallIcon(icon==0?android.R.drawable.ic_dialog_info:icon)
            .setContentTitle("스팟인모임").setContentText("새 대화나 공지가 있어요.")
            .setContentIntent(tap).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(Notification.CATEGORY_MESSAGE).build();
        manager.notify(CHANNEL,1,notification);
    }
}
