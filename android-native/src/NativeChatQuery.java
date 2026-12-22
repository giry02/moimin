package kr.moimin.android;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Locale;
import org.json.JSONObject;

/** Bounded, room-scoped search and summary selections. */
final class NativeChatQuery {
    static final ZoneId SEOUL=ZoneId.of("Asia/Seoul");
    static final String[] TYPES={"전체 유형","일반 대화","링크","투표","준비·할 일","공지","이모티콘","지도·장소","사진·영상·문서"};
    static final int MAX_PAGES=5;
    final String query,author;
    final int type;
    final Instant from,to;

    NativeChatQuery(String query,String author,int type,LocalDate first,LocalDate last){
        this.query=query.trim().toLowerCase(Locale.ROOT);this.author=author;this.type=type;
        if(first.isAfter(last)||first.isBefore(last.minusDays(89)))throw new IllegalArgumentException("date range");
        from=first.atStartOfDay(SEOUL).toInstant();to=last.plusDays(1).atStartOfDay(SEOUL).toInstant();
    }
    boolean matches(JSONObject message){
        if(message.optBoolean("deleted")||!author.isEmpty()&&!author.equals(message.optString("authorId")))return false;
        Instant created;
        try{created=Instant.parse(message.optString("createdAt"));}catch(Exception invalid){return false;}
        if(created.isBefore(from)||!created.isBefore(to))return false;
        String body=message.optString("body"),entity=message.optJSONObject("entity")==null?"":message.optJSONObject("entity").optString("type");
        boolean sticker=!message.optString("stickerId").isEmpty(),location=message.optJSONObject("sharedLocation")!=null||message.optJSONObject("placeProposal")!=null;
        JSONObject attachment=message.optJSONObject("attachment");
        boolean link=body.contains("https://")||body.contains("http://");
        switch(type){
            case 1: if(sticker||location||link||attachment!=null||!entity.isEmpty())return false;break;
            case 2: if(!link)return false;break;
            case 3: if(!entity.equals("POLL"))return false;break;
            case 4: if(!entity.equals("TASK"))return false;break;
            case 5: if(!entity.equals("NOTICE")&&!message.optString("category").equals("NOTICE"))return false;break;
            case 6: if(!sticker)return false;break;
            case 7: if(!location)return false;break;
            case 8: if(attachment==null)return false;break;
            default:break;
        }
        JSONObject proposal=message.optJSONObject("placeProposal"),shared=message.optJSONObject("sharedLocation");
        String searchable=body+" "+message.optString("title")+" "+(proposal==null?"":proposal.optString("name"))+" "+(shared==null?"":shared.optString("name")+" "+shared.optString("address"))+" "+(attachment==null?"":attachment.optString("name"));
        return query.isEmpty()||searchable.toLowerCase(Locale.ROOT).contains(query);
    }
}
