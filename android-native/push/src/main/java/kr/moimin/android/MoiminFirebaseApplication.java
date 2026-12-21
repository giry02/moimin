package kr.moimin.android;

import android.app.Application;

/** Rehydrate public Firebase client options before a background message service starts. */
public final class MoiminFirebaseApplication extends Application {
    @Override public void onCreate(){
        super.onCreate();
        FirebasePushProvider.restore(this);
    }
}
