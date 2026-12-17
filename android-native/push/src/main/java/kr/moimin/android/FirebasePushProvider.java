package kr.moimin.android;

import android.content.Context;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.function.Consumer;

public final class FirebasePushProvider implements NativePush.Provider {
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
        try { FirebaseMessaging.getInstance().deleteToken(); }
        catch(IllegalStateException unavailable) { /* The server has its own revocation record. */ }
    }
}
