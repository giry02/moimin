package kr.moimin.android;

import java.text.Normalizer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Resolves explicit trip duration and purpose in the user's planning sentence. */
final class NativePlanningIntent {
    private static final Pattern NIGHTS = Pattern.compile("(?<![0-9])([0-9]+)\\s*박(?:\\s*([0-9]+)\\s*일)?");
    private static final Pattern DAYS = Pattern.compile("(?<![0-9])([0-9]+)\\s*일\\s*(동안|간|짜리|일정|여행|나들이|코스)");
    private static final Pattern CALENDAR_MONTH = Pattern.compile("[0-9]+\\s*월\\s*$");
    private static final Pattern TRIP = Pattern.compile("여행|숙박|휴가");
    private static final Pattern OUTING = Pattern.compile("나들이|피크닉|소풍");
    private static final Pattern MEETING = Pattern.compile("회식|식사\\s*약속|저녁\\s*약속|점심\\s*약속");
    final String purpose;
    final int dayCount;

    private NativePlanningIntent(String purpose,int dayCount) {
        this.purpose=purpose;
        this.dayCount=dayCount;
    }

    static NativePlanningIntent resolve(String sentence,String selectedPurpose,int selectedDays) {
        String text=Normalizer.normalize(sentence,Normalizer.Form.NFKC).trim();
        Integer requestedDays=duration(text);
        String purpose=selectedPurpose;
        if ((requestedDays!=null&&requestedDays>1)||TRIP.matcher(text).find()) purpose="TRIP";
        else if(OUTING.matcher(text).find()) purpose="OUTING";
        else if(MEETING.matcher(text).find()) purpose="MEETUP";
        int dayCount="TRIP".equals(purpose)?requestedDays!=null?requestedDays:"TRIP".equals(selectedPurpose)?selectedDays:1:1;
        if(dayCount<1||dayCount>7) throw invalidDuration();
        return new NativePlanningIntent(purpose,dayCount);
    }

    private static Integer duration(String text) {
        Matcher nights=NIGHTS.matcher(text);
        if(nights.find()) {
            int overnight=number(nights.group(1));
            int days=nights.group(2)==null?overnight+1:number(nights.group(2));
            if(days!=overnight+1||days<1||days>7) throw invalidDuration();
            return days;
        }
        Matcher days=DAYS.matcher(text);
        while(days.find()) {
            String suffix=days.group(2);
            // In "12월 2일 여행", 2일 is a date. Explicit duration wording still wins.
            if(CALENDAR_MONTH.matcher(text.substring(0,days.start())).find() && !"동안".equals(suffix)&&!"간".equals(suffix)&&!"짜리".equals(suffix)) continue;
            int count=number(days.group(1));
            if(count<1||count>7) throw invalidDuration();
            return count;
        }
        return text.contains("당일")?1:null;
    }

    private static int number(String value) {
        try { return Integer.parseInt(value); }
        catch(NumberFormatException error) { throw invalidDuration(); }
    }

    private static IllegalArgumentException invalidDuration() {
        return new IllegalArgumentException("여행 기간을 1~7일로 확인해 주세요.");
    }
}
