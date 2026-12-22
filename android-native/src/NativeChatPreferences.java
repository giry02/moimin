package kr.moimin.android;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.HashSet;
import java.util.Set;
import java.util.ArrayList;
import java.util.Collections;
import org.json.JSONArray;

/** Device preferences are isolated by server origin and active account. */
final class NativeChatPreferences {
    private NativeChatPreferences(){}
    private static SharedPreferences prefs(Context context){return context.getSharedPreferences("moimin-room-preferences",Context.MODE_PRIVATE);}
    private static String account(NativeAccount.Session session){return session.origin+"|"+session.id;}
    static int font(Context context,NativeAccount.Session session,String room){return prefs(context).getInt(account(session)+"|font|"+room,14);}
    static void font(Context context,NativeAccount.Session session,String room,int size){prefs(context).edit().putInt(account(session)+"|font|"+room,Math.max(14,Math.min(20,size))).apply();}
    static Set<String> mutedRooms(Context context,NativeAccount.Session session){return new HashSet<>(prefs(context).getStringSet(account(session)+"|muted",new HashSet<>()));}
    static boolean muted(Context context,NativeAccount.Session session,String room){return mutedRooms(context,session).contains(room);}
    static void mute(Context context,NativeAccount.Session session,String room,boolean muted){
        Set<String> rooms=mutedRooms(context,session);if(muted)rooms.add(room);else rooms.remove(room);
        prefs(context).edit().putStringSet(account(session)+"|muted",rooms).apply();
    }
    static JSONArray mutedJson(Context context,NativeAccount.Session session){JSONArray rooms=new JSONArray();ArrayList<String> sorted=new ArrayList<>(mutedRooms(context,session));Collections.sort(sorted);for(String room:sorted)rooms.put(room);return rooms;}
}
