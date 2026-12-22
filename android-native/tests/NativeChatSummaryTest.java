package kr.moimin.android;

import org.json.JSONArray;
import org.json.JSONObject;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Collections;

/** Run on Android with app_process: uses the platform org.json implementation. */
public final class NativeChatSummaryTest {
    private static final Instant NOW=Instant.parse("2026-12-21T06:00:00Z");
    private static final String ROOM="activity:trip",GROUP="group",ACTIVITY="trip",USER="viewer";

    private static JSONObject message(String id,String author,String body,int seconds) throws Exception {
        return new JSONObject().put("id",id).put("authorId",author).put("roomId",ROOM)
            .put("body",body).put("createdAt",NOW.plusSeconds(seconds).toString());
    }

    private static NativeChatSummary.Snapshot capture(JSONArray rows) throws Exception {
        return NativeChatSummary.capture(USER,GROUP,ACTIVITY,rows,NOW);
    }

    private static JSONObject response(NativeChatSummary.Snapshot snapshot,String sourceId,String speaker) throws Exception {
        JSONObject item=new JSONObject().put("text","우산을 챙겨요").put("sourceIds",new JSONArray().put(sourceId));
        if(speaker!=null)item.put("speakerId",speaker);
        JSONObject section=new JSONObject().put("kind","PREPARATION").put("heading","준비할 일").put("items",new JSONArray().put(item));
        return new JSONObject().put("schemaVersion",1).put("requestId",snapshot.request.getString("requestId"))
            .put("scope",new JSONObject(snapshot.request.getJSONObject("scope").toString()))
            .put("output",new JSONObject().put("title","준비물").put("sections",new JSONArray().put(section)));
    }

    private interface Check { void run() throws Exception; }
    private static void reject(Check test) throws Exception {
        try{test.run();throw new AssertionError("Expected invalid response");}
        catch(java.io.IOException expected){ }
    }
    private static void check(boolean condition,String message){if(!condition)throw new AssertionError(message);System.out.println("PASS "+message);}

    public static void main(String[] args) throws Exception {
        JSONObject a=message("one","member-a","오후 2시에 모여요",-5),b=message("two","member-b","우산을 챙겨요",-1);
        JSONArray rows=new JSONArray().put(a).put(b)
            .put(message("tool","member-a","투표를 올렸어요",-2).put("entity",new JSONObject()))
            .put(message("place","member-a","장소 추천 카드",-2).put("placeProposal",new JSONObject()))
            .put(message("location","member-a","현재 위치 공유",-2).put("sharedLocation",new JSONObject().put("lat",37.5).put("lng",127.0)))
            .put(message("deleted","member-a","삭제한 원문",-2).put("deleted",true))
            .put(message("sticker","member-a","이모티콘",-2).put("stickerId","test"))
            .put(message("attachment","member-a","파일 설명",-2).put("attachment",new JSONObject().put("name","photo.png")))
            .put(message("future","member-a","미래 원문",1))
            .put(message("other","member-a","다른 방의 원문",-2).put("roomId","group:another"))
            .put(message("former","former-member","탈퇴한 발언",-2))
            .put(message("duplicate","member-a","중복 원문",-3))
            .put(message("duplicate","member-a","중복 원문",-3));
        NativeChatSummary.Snapshot snapshot=capture(rows);
        check(snapshot.sources.size()==2 && snapshot.sources.containsKey("two") && snapshot.sources.containsKey("one"),"only scoped human originals selected");
        check(snapshot.matches(rows),"unchanged sources match");
        check(!snapshot.matches(new JSONArray().put(a)),"removed source invalidates summary");
        check(!snapshot.matches(new JSONArray().put(a).put(new JSONObject(b.toString()).put("body","원문 변경"))),"edited source invalidates summary");
        check(snapshot.matches(new JSONArray().put(a).put(b).put(message("new","member-b","새 원문",1))),"new messages do not invalidate captured originals");
        JSONObject output=NativeChatSummary.verifiedOutput(snapshot,response(snapshot,"two","member-b"));
        check("준비물".equals(output.getString("title")),"same request with cited original accepted");
        reject(()->NativeChatSummary.verifiedOutput(snapshot,response(snapshot,"tool",null)));
        reject(()->NativeChatSummary.verifiedOutput(snapshot,response(snapshot,"two","member-a")));
        reject(()->NativeChatSummary.verifiedOutput(snapshot,response(snapshot,"two",null).put("requestId","wrong")));
        JSONObject wrong=response(snapshot,"two",null);wrong.getJSONObject("scope").put("roomId","activity:other");
        reject(()->NativeChatSummary.verifiedOutput(snapshot,wrong));
        check(true,"foreign sources, attribution, request and room rejected");
        JSONArray many=new JSONArray();
        for(int i=0;i<90;i++)many.put(message("msg-"+i,"member-a","x",-90+i));
        NativeChatSummary.Snapshot limited=capture(many);
        check(limited.sources.size()==80&&limited.sources.containsKey("msg-89")&&!limited.sources.containsKey("msg-0"),"recent 80-message bound");
        String longText=new String(new char[6000]).replace('\0','x');
        JSONArray longRows=new JSONArray().put(message("old","member-a",longText,-3)).put(message("mid","member-a",longText,-2)).put(message("new","member-a",longText,-1));
        check(capture(longRows).sources.size()==2,"12,000-character bound");
        NativeChatSummary.Snapshot person=NativeChatSummary.capture(USER,GROUP,ACTIVITY,rows,NOW,"PERSON","today","member-b",NOW.minusSeconds(60),NOW.plusSeconds(1),null);
        check(person.sources.size()==1&&person.sources.containsKey("two")&&"PERSON".equals(person.request.getJSONObject("payload").getString("purpose")),"author and date range select original before model request");
        NativeChatSummary.Snapshot unread=NativeChatSummary.capture(USER,GROUP,ACTIVITY,rows,NOW,"KEY_POINTS","unread","",null,null,Collections.singleton("one"));
        check(unread.sources.size()==1&&unread.sources.containsKey("one"),"unread selection uses only captured unread IDs");
        NativeChatQuery query=new NativeChatQuery("우산","member-b",1,LocalDate.parse("2026-12-21"),LocalDate.parse("2026-12-21"));
        check(query.matches(b)&&!query.matches(a)&&!query.matches(new JSONObject(b.toString()).put("deleted",true)),"search filters text, author, date and deletion");
        NativeChatQuery sticker=new NativeChatQuery("","",6,LocalDate.parse("2026-12-21"),LocalDate.parse("2026-12-21"));
        check(sticker.matches(message("sticker-2","member-a","",-1).put("stickerId","pack.one"))&&!sticker.matches(a),"message type filter excludes plain messages");
        try{new NativeChatQuery("","",0,LocalDate.parse("2026-01-01"),LocalDate.parse("2026-12-21"));throw new AssertionError("Expected range rejection");}catch(IllegalArgumentException expected){}
        check(true,"unbounded date search rejected");
    }
}
