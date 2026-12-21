package kr.moimin.android;

import android.content.Context;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import org.json.JSONObject;
import java.util.function.Consumer;

public final class FirebasePushProvider implements NativePush.Provider {
    private static final String CONFIG="moimin-firebase-client";
    private static boolean valid(Context context,JSONObject value){
        String sender=value.optString("senderId"),project=value.optString("projectId");
        return context.getPackageName().equals(value.optString("packageName"))
            &&sender.matches("[0-9]{6,20}")&&project.matches("[a-z][a-z0-9-]{4,28}[a-z0-9]")
            &&value.optString("appId").matches("1:"+sender+":android:[0-9a-f]{10,64}")
            &&value.optString("apiKey").matches("AIza[A-Za-z0-9_-]{30,80}");
    }

    @Override public synchronized boolean configure(Context context,JSONObject value){
        if(value==null||!valid(context,value))return false;
        try{
            String existing=project(context);
            if(!existing.isEmpty())return existing.equals(value.optString("projectId"));
            FirebaseOptions options=new FirebaseOptions.Builder().setApplicationId(value.optString("appId"))
                .setApiKey(value.optString("apiKey")).setGcmSenderId(value.optString("senderId"))
                .setProjectId(value.optString("projectId")).build();
            FirebaseApp.initializeApp(context,options);
            context.getSharedPreferences(CONFIG,Context.MODE_PRIVATE).edit().putString("options",value.toString()).apply();
            return !project(context).isEmpty();
        }catch(IllegalArgumentException|IllegalStateException unavailable){return false;}
    }

    static void restore(Context context){
        try{
            String saved=context.getSharedPreferences(CONFIG,Context.MODE_PRIVATE).getString("options","");
            if(!saved.isEmpty())new FirebasePushProvider().configure(context,new JSONObject(saved));
        }catch(Exception unavailable){/* No client options were configured yet. */}
    }
    @Override public String project(Context context) {
        try {
            String project=FirebaseApp.getInstance().getOptions().getProjectId();
            return project==null?"":project;
        } catch (IllegalStateException unavailable) { return ""; }
    }

    @Override public void token(Context context,Consumer<String> done) {
        try {
            FirebaseMessaging.getInstance().getToken()
                .addOnCompleteListener(result->done.accept(result.isSuccessful()?result.getResult():null));
        } catch(IllegalStateException unavailable) { done.accept(null); }
    }

    @Override public void deleteToken(Context context) {
        try { FirebaseMessaging.getInstance().setAutoInitEnabled(false); FirebaseMessaging.getInstance().deleteToken(); }
        catch(IllegalStateException unavailable) { /* The server has its own revocation record. */ }
    }

    @Override public void enableAutoInit(Context context){
        try{FirebaseMessaging.getInstance().setAutoInitEnabled(true);}catch(IllegalStateException unavailable){/* Retry next app launch. */}
    }
}
