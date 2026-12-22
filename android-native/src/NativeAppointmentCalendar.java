package kr.moimin.android;

import java.time.*;
import java.time.format.DateTimeFormatter;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.JSONObject;

final class NativeAppointmentCalendar {
    static LocalDate end(JSONObject event){
        String end=event.optString("endDate");
        return LocalDate.parse(end.isEmpty()?event.optString("date"):end);
    }
    static boolean includes(JSONObject event,LocalDate date){
        try{return !date.isBefore(LocalDate.parse(event.optString("date")))&&!date.isAfter(end(event));}
        catch(Exception invalid){return false;}
    }
    static boolean intersects(JSONObject event,YearMonth month){
        try{return !LocalDate.parse(event.optString("date")).isAfter(month.atEndOfMonth())&&!end(event).isBefore(month.atDay(1));}
        catch(Exception invalid){return false;}
    }
    static LocalDateTime time(JSONObject event,boolean finish){
        try{return LocalDateTime.of(finish?end(event):LocalDate.parse(event.optString("date")),LocalTime.parse(event.optString(finish?"endTime":"startTime")));}
        catch(Exception invalid){return null;}
    }
    static boolean attending(JSONObject event,String actor){
        JSONObject participants=event.optJSONObject("participants");
        return participants!=null&&"JOINED".equals(participants.optString(actor));
    }
    static boolean conflicts(JSONObject left,JSONObject right){
        LocalDateTime leftStart=time(left,false),leftEnd=time(left,true),rightStart=time(right,false),rightEnd=time(right,true);
        return leftStart!=null&&leftEnd!=null&&rightStart!=null&&rightEnd!=null&&leftEnd.isAfter(leftStart)&&rightEnd.isAfter(rightStart)
            &&leftStart.isBefore(rightEnd)&&rightStart.isBefore(leftEnd);
    }
    private static String escaped(String s){
        return s.replace("\\","\\\\").replace(";","\\;").replace(",","\\,").replace("\r\n","\\n").replace("\n","\\n").replace("\r","\\n");
    }
    private static void line(StringBuilder result,String value){
        int bytes=0;
        for(int offset=0;offset<value.length();){
            int code=value.codePointAt(offset);
            String character=new String(Character.toChars(code));
            int length=character.getBytes(StandardCharsets.UTF_8).length;
            if(bytes+length>75){result.append("\r\n ");bytes=1;}
            result.append(character);bytes+=length;offset+=Character.charCount(code);
        }
        result.append("\r\n");
    }
    static String export(List<JSONObject> events,Map<String,JSONObject> clubs,String actor){
        StringBuilder result=new StringBuilder("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//MOIMIN//Calendar//KO\r\nCALSCALE:GREGORIAN\r\n");
        DateTimeFormatter stamp=DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);
        ZoneId zone=ZoneId.of("Asia/Seoul");int count=0;
        for(JSONObject event:events){
            JSONObject club=clubs.get(event.optString("groupId")),temporary=club==null?null:club.optJSONObject("temporaryRoom");
            if(club==null||temporary!=null&&"TRASH".equals(temporary.optString("disposition"))||"CANCELLED".equals(event.optString("status"))||!attending(event,actor))continue;
            try{
                LocalDate start=LocalDate.parse(event.optString("date")),end=end(event);
                if(end.isBefore(start))continue;
                LocalDateTime startTime=time(event,false),endTime=time(event,true);
                result.append("BEGIN:VEVENT\r\nUID:").append(escaped(event.optString("id"))).append("@moimin\r\nDTSTAMP:").append(stamp.format(Instant.now())).append("\r\n");
                if(startTime!=null&&endTime!=null&&endTime.isAfter(startTime)){
                    result.append("DTSTART:").append(stamp.format(startTime.atZone(zone).toInstant())).append("\r\nDTEND:").append(stamp.format(endTime.atZone(zone).toInstant())).append("\r\n");
                }else result.append("DTSTART;VALUE=DATE:").append(start.format(DateTimeFormatter.BASIC_ISO_DATE)).append("\r\nDTEND;VALUE=DATE:").append(end.plusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE)).append("\r\n");
                line(result,"SUMMARY:"+escaped(event.optString("title")));
                line(result,"LOCATION:"+escaped(event.optString("meetingPoint")));
                line(result,"DESCRIPTION:"+escaped(club.optString("name")+"\n"+event.optString("description")));
                result.append("END:VEVENT\r\n");
                count++;
            }catch(Exception invalid){/* Invalid dates cannot be exported. */}
        }
        return count==0?"":result.append("END:VCALENDAR\r\n").toString();
    }
}
