package kr.moimin.android;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public final class MoiminFirebaseMessagingService extends FirebaseMessagingService {
    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String,String> data=message.getData();
        if ("MOIMIN_INBOX".equals(data.get("type"))) NativePush.receive(this,data.get("target"));
    }

    @Override public void onNewToken(String token) {
        NativePush.onToken(this,token);
    }
}
