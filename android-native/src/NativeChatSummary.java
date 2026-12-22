package kr.moimin.android;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** The AI endpoint receives only original messages from the selected, loaded room. */
final class NativeChatSummary {
    static final int MAX_MESSAGES=80, MAX_CHARACTERS=12000;

    private NativeChatSummary() { }

    static final class Snapshot {
        final JSONObject request;
        final Map<String,JSONObject> sources;
        private final String room;

        Snapshot(JSONObject request, Map<String,JSONObject> sources, String room) {
            this.request=request;
            this.sources=sources;
            this.room=room;
        }

        /** Do not present a captured summary after its originals have been altered or removed. */
        boolean matches(JSONArray current) {
            Map<String,JSONObject> originals=uniqueOriginals(current,room,Instant.MAX);
            for(JSONObject captured:sources.values()) {
                JSONObject live=originals.get(captured.optString("id"));
                if(live==null || !sameMessage(captured,live))return false;
            }
            return true;
        }
    }

    static Snapshot capture(String user,String group,String activity,JSONArray loaded,Instant cutoff) throws JSONException {
        return capture(user,group,activity,loaded,cutoff,"KEY_POINTS","latest","",null,null,null);
    }

    static Snapshot capture(String user,String group,String activity,JSONArray loaded,Instant cutoff,String purpose,String selectionScope,String author,Instant from,Instant to,Set<String> unreadIds) throws JSONException {
        String room=activity.isEmpty()?"group:"+group:"activity:"+activity;
        Map<String,JSONObject> originals=uniqueOriginals(loaded,room,cutoff);
        originals.entrySet().removeIf(entry->{
            JSONObject source=entry.getValue();Instant date=Instant.parse(source.optString("createdAt"));
            return !author.isEmpty()&&!author.equals(source.optString("authorId"))||from!=null&&date.isBefore(from)||to!=null&&!date.isBefore(to)||unreadIds!=null&&!unreadIds.contains(entry.getKey());
        });
        List<JSONObject> ordered=new ArrayList<>(originals.values());
        ordered.sort((left,right)->Instant.parse(right.optString("createdAt")).compareTo(Instant.parse(left.optString("createdAt"))));
        JSONArray selected=new JSONArray();
        Map<String,JSONObject> captured=new LinkedHashMap<>();
        int characters=0;
        for(JSONObject message:ordered) {
            String body=message.getString("body");
            if(selected.length()==MAX_MESSAGES || characters+body.length()>MAX_CHARACTERS)break;
            JSONObject source=new JSONObject();
            for(String key:new String[]{"id","roomId","authorId","body","createdAt"})source.put(key,message.getString(key));
            selected.put(source);
            captured.put(source.getString("id"),source);
            characters+=body.length();
        }
        JSONObject scope=new JSONObject().put("userId",user).put("groupId",group).put("roomId",room);
        JSONObject filters=new JSONObject().put("scope",selectionScope);
        if(!author.isEmpty())filters.put("authorId",author);
        JSONObject payload=new JSONObject().put("purpose",purpose)
            .put("filters",filters).put("cutoff",cutoff.toString()).put("sources",selected);
        JSONObject request=new JSONObject().put("schemaVersion",1).put("requestId",UUID.randomUUID().toString())
            .put("feature","CHAT_SUMMARY").put("scope",scope).put("payload",payload);
        return new Snapshot(request,captured,room);
    }

    private static Map<String,JSONObject> uniqueOriginals(JSONArray messages,String room,Instant cutoff) {
        Map<String,Integer> counts=new HashMap<>();
        Map<String,JSONObject> sources=new LinkedHashMap<>();
        for(int i=0;i<messages.length();i++) {
            JSONObject message=messages.optJSONObject(i);
            if(message==null)continue;
            String id=message.optString("id");
            counts.put(id,counts.getOrDefault(id,0)+1);
            if(!isOriginal(message,room,cutoff))continue;
            sources.put(id,message);
        }
        sources.entrySet().removeIf(entry->counts.get(entry.getKey())!=1);
        return sources;
    }

    private static boolean isOriginal(JSONObject message,String room,Instant cutoff) {
        String id=message.optString("id"),author=message.optString("authorId");
        if(!id.matches("[A-Za-z0-9_-]{1,128}") || !author.matches("[A-Za-z0-9_-]{1,180}") || "former-member".equals(author)
            || !room.equals(message.optString("roomId")) || message.optBoolean("deleted") || !message.isNull("entity")
            || !message.isNull("placeProposal") || !message.isNull("sharedLocation") || !message.isNull("attachment") || !message.isNull("stickerId") || !text(message.opt("body"),6000))return false;
        try{return !Instant.parse(message.getString("createdAt")).isAfter(cutoff);}
        catch(Exception invalid){return false;}
    }

    private static boolean sameMessage(JSONObject a,JSONObject b) {
        for(String key:new String[]{"id","roomId","authorId","body","createdAt"})
            if(!a.optString(key).equals(b.optString(key)))return false;
        return true;
    }

    private static boolean text(Object value,int limit) {
        if(!(value instanceof String))return false;
        String s=(String)value;
        return !s.trim().isEmpty() && s.length()<=limit && !s.matches("(?s).*[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F].*");
    }

    /** Accept only a response to this request in the same room and citations of the captured originals. */
    static JSONObject verifiedOutput(Snapshot snapshot,JSONObject response) throws IOException,JSONException {
        JSONObject scope=response.optJSONObject("scope"),expected=snapshot.request.getJSONObject("scope");
        if(response.optInt("schemaVersion")!=1 || !snapshot.request.optString("requestId").equals(response.optString("requestId")) || scope==null)
            throw invalid();
        for(String key:new String[]{"userId","groupId","roomId"})if(!expected.getString(key).equals(scope.optString(key)))throw invalid();
        JSONObject output=response.optJSONObject("output");
        if(output==null || !text(output.opt("title"),80))throw invalid();
        JSONArray sections=output.optJSONArray("sections");
        if(sections==null || sections.length()==0 || sections.length()>5)throw invalid();
        int total=0;
        for(int i=0;i<sections.length();i++) {
            JSONObject section=sections.optJSONObject(i);
            if(section==null || !text(section.opt("heading"),80)
                || !section.optString("kind").matches("TIME_PLACE|PREPARATION|CHANGED|OPEN_QUESTIONS|OTHER"))throw invalid();
            JSONArray items=section.optJSONArray("items");
            if(items==null || items.length()==0 || items.length()>4)throw invalid();
            for(int j=0;j<items.length();j++) {
                JSONObject item=items.optJSONObject(j);
                if(++total>16 || item==null || !text(item.opt("text"),240))throw invalid();
                JSONArray ids=item.optJSONArray("sourceIds");
                if(ids==null || ids.length()==0 || ids.length()>4)throw invalid();
                String speaker=item.has("speakerId")?item.optString("speakerId"):"";
                Set<String> seen=new HashSet<>();
                boolean speakerCited=speaker.isEmpty();
                for(int k=0;k<ids.length();k++) {
                    String id=ids.optString(k);
                    JSONObject source=snapshot.sources.get(id);
                    if(source==null || !seen.add(id))throw invalid();
                    if(speaker.equals(source.optString("authorId")))speakerCited=true;
                }
                if(!speakerCited || item.has("speakerId") && speaker.isEmpty()
                    || item.has("volunteered") && (!Boolean.TRUE.equals(item.opt("volunteered")) || speaker.isEmpty()))throw invalid();
            }
        }
        return output;
    }

    private static IOException invalid(){return new IOException("Invalid chat summary response");}
}
