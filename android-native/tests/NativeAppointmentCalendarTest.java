package kr.moimin.android;

import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.json.JSONObject;

/** Run with app_process to use the platform org.json implementation. */
public final class NativeAppointmentCalendarTest {
    private static JSONObject event(String id,String date,String end,String startTime,String endTime,String status,boolean joined) throws Exception {
        return new JSONObject().put("id",id).put("groupId","group").put("title","약속, 여행; 일정")
            .put("description","두 줄\n내용").put("meetingPoint","서울역").put("date",date).put("endDate",end)
            .put("startTime",startTime).put("endTime",endTime).put("status",status)
            .put("participants",new JSONObject().put("actor",joined?"JOINED":"MAYBE"));
    }
    private static void check(boolean condition,String name){if(!condition)throw new AssertionError(name);System.out.println("OK "+name);}
    public static void main(String[] args)throws Exception{
        JSONObject trip=event("trip","2026-12-30","2027-01-02","09:00","18:00","PLANNED",true);
        JSONObject touched=event("touch","2027-01-02","2027-01-02","17:30","19:30","PLANNED",true);
        JSONObject after=event("after","2027-01-02","2027-01-02","18:00","19:30","PLANNED",true);
        check(NativeAppointmentCalendar.includes(trip,LocalDate.parse("2027-01-01"))&&!NativeAppointmentCalendar.includes(trip,LocalDate.parse("2027-01-03")),"multi-day date range");
        check(NativeAppointmentCalendar.intersects(trip,YearMonth.parse("2026-12"))&&NativeAppointmentCalendar.intersects(trip,YearMonth.parse("2027-01")),"cross-month calendar");
        check(NativeAppointmentCalendar.conflicts(trip,touched)&&!NativeAppointmentCalendar.conflicts(trip,after),"overlap and adjacent interval");
        JSONObject undated=event("undated","","","","","PLANNED",true);
        check(!NativeAppointmentCalendar.includes(undated,LocalDate.now())&&NativeAppointmentCalendar.time(undated,false)==null,"blank dates");
        JSONObject allDay=event("all-day","2027-01-03","2027-01-04","","","COMPLETED",true);
        allDay.put("description",String.join("",Collections.nCopies(14,"긴 한국어와 이모지 🎉")));
        JSONObject cancelled=event("cancel","2027-01-03","","","","CANCELLED",true),unjoined=event("unjoined","2027-01-03","","","","PLANNED",false);
        Map<String,JSONObject> clubs=new HashMap<>();clubs.put("group",new JSONObject().put("name","우리 가족"));
        String export=NativeAppointmentCalendar.export(Arrays.asList(trip,allDay,undated,cancelled,unjoined),clubs,"actor");
        check(export.contains("UID:trip@moimin")&&export.contains("DTSTART:20261230T000000Z")&&export.contains("DTEND:20270102T090000Z"),"Korean local times converted to UTC");
        check(export.contains("DTSTART;VALUE=DATE:20270103")&&export.contains("DTEND;VALUE=DATE:20270105"),"inclusive all-day period exported exclusively");
        check(!export.contains("UID:cancel@moimin")&&!export.contains("UID:unjoined@moimin")&&!export.contains("UID:undated@moimin"),"cancelled, nonattended and undated excluded");
        check(export.contains("약속\\, 여행\\; 일정")&&export.contains("두 줄\\n내용"),"reserved calendar characters escaped");
        for(String line:export.split("\r\n"))if(line.getBytes(StandardCharsets.UTF_8).length>75)throw new AssertionError("folded UTF-8 line");
        check(export.contains("\r\n "),"long Korean and emoji lines folded without splitting UTF-8");
        check(NativeAppointmentCalendar.export(Collections.singletonList(cancelled),clubs,"actor").isEmpty(),"no empty file");
    }
}
