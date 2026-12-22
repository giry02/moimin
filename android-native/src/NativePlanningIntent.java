package kr.moimin.android;

import java.text.Normalizer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Resolves explicit trip duration and purpose in the user's planning sentence. */
final class NativePlanningIntent {
    private static final Pattern NIGHTS = Pattern.compile("(?<![0-9])([0-9]+)\\s*박(?:\\s*([0-9]+)\\s*일)?");
    private static final Pattern DAYS = Pattern.compile("(?<![0-9])([0-9]+)\\s*일\\s*(동안|간|짜리|일정|여행|나들이|코스|정도|로|쯤|만|$|(?=[,.;!?]))");
    private static final Pattern CALENDAR_MONTH = Pattern.compile("[0-9]+\\s*월\\s*(?:[0-9]+\\s*일\\s*(?:~|～|–|—|-|부터|에서)\\s*)?$");
    private static final String KOREAN_DAY_WORDS = "하루|이틀|사흘|나흘|닷새|엿새|이레|일주일|한\\s*주|여드레|아흐레|열흘|보름";
    private static final Pattern KOREAN_DAYS = Pattern.compile("(?<![가-힣])("+KOREAN_DAY_WORDS+")(?=$|[\\s,.!?]|동안|간|짜리|정도|로|쯤|만|후|뒤|전|여행|나들이|코스|일정)");
    private static final Pattern KOREAN_QUERY_DURATION = Pattern.compile("(?<![가-힣])(?:"+KOREAN_DAY_WORDS+"|당일)\\s*(?:동안|간|짜리|정도|로|쯤|만|후에?|뒤에?|전에?)?(?=$|[\\s,.!?]|여행|나들이|코스|일정)");
    private static final Pattern PLANNING_DIRECTIVE = Pattern.compile("(?<![가-힣])(?:만들어\\s*(?:줘요?|주세요|주실래요|주겠어요)|만들고\\s*싶(?:어요|습니다|어)|짜\\s*(?:줘요?|주세요)|정해\\s*(?:줘요?|주세요)|계획해\\s*(?:줘요?|주세요))[\\s,.!?]*$");
    private static final Pattern RELATIVE_DAY = Pattern.compile("^\\s*(?:후|뒤|전|있다가|있으면|지나)");
    private static final Pattern TRIP = Pattern.compile("여행|숙박|휴가");
    private static final Pattern OUTING = Pattern.compile("나들이|피크닉|소풍");
    private static final Pattern MEETING = Pattern.compile("회식|식사\\s*약속|저녁\\s*약속|점심\\s*약속");
    private static final Pattern NEGATED_TRIP = Pattern.compile("(?:(?:[0-9]+\\s*박(?:\\s*[0-9]+\\s*일)?|[0-9]+\\s*일|"+KOREAN_DAY_WORDS+")\\s*)?(?:여행|숙박|휴가)(?:은|는|을|를)?\\s*(?:말고|빼고|제외하고|아니고|대신)");
    final String purpose;
    final int dayCount;

    private NativePlanningIntent(String purpose,int dayCount) {
        this.purpose=purpose;
        this.dayCount=dayCount;
    }

    static NativePlanningIntent resolve(String sentence,String selectedPurpose,int selectedDays) {
        String text=NEGATED_TRIP.matcher(Normalizer.normalize(sentence,Normalizer.Form.NFKC).trim()).replaceAll(" ");
        Integer requestedDays=duration(text);
        String purpose=selectedPurpose;
        if ((requestedDays!=null&&requestedDays>1)||TRIP.matcher(text).find()) purpose="TRIP";
        else if(OUTING.matcher(text).find()) purpose="OUTING";
        else if(MEETING.matcher(text).find()) purpose="MEETUP";
        int dayCount="TRIP".equals(purpose)?requestedDays!=null?requestedDays:"TRIP".equals(selectedPurpose)?selectedDays:1:1;
        if(dayCount<1||dayCount>7) throw invalidDuration();
        return new NativePlanningIntent(purpose,dayCount);
    }

    /** Duration belongs to the itinerary, not the list of required place-name keywords. */
    static String candidatePrompt(String sentence) {
        String text=NEGATED_TRIP.matcher(Normalizer.normalize(sentence,Normalizer.Form.NFKC)).replaceAll(" ");
        text=NIGHTS.matcher(text).replaceAll(" ");
        text=DAYS.matcher(text).replaceAll(" ");
        text=PLANNING_DIRECTIVE.matcher(text).replaceAll(" ");
        return KOREAN_QUERY_DURATION.matcher(text).replaceAll(" ")
                .replaceAll("(?<![가-힣])주세요(?=$|[\\s,.!?])"," ").replaceAll("\\s+"," ").trim();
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
        Matcher koreanDays=KOREAN_DAYS.matcher(text);
        while(koreanDays.find()) {
            if(RELATIVE_DAY.matcher(text.substring(koreanDays.end())).find()) continue;
            switch(koreanDays.group(1).replaceAll("\\s+","")) {
                case "하루": return 1;
                case "이틀": return 2;
                case "사흘": return 3;
                case "나흘": return 4;
                case "닷새": return 5;
                case "엿새": return 6;
                case "이레": case "일주일": case "한주": return 7;
                default: throw invalidDuration();
            }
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
