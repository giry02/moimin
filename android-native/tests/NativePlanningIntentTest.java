package kr.moimin.android;

public final class NativePlanningIntentTest {
    public static void main(String[] args) {
        expect("서울에서 2일 여행하고 싶어요","MEETUP",1,"TRIP",2);
        expect("부산 가족 1박 2일 여행","MEETUP",1,"TRIP",2);
        expect("제주 2박 가고 싶어요","MEETUP",1,"TRIP",3);
        expect("서울에서 ３일 동안 여유 있게 돌아볼래요","OUTING",1,"TRIP",3);
        expect("해운대 당일 여행","TRIP",4,"TRIP",1);
        expect("서울숲 산책과 카페","TRIP",4,"TRIP",4);
        expect("서울숲 산책과 카페","OUTING",1,"OUTING",1);
        expect("서울숲에서 만나고 싶어요","MEETUP",1,"MEETUP",1);
        expect("12월 24일 여행","MEETUP",1,"TRIP",1);
        expect("12월 2일 여행","TRIP",3,"TRIP",3);
        expect("친구와 나들이","MEETUP",1,"OUTING",1);
        expect("회식 약속","MEETUP",1,"MEETUP",1);
        expect("제주 6박 7일 여행","MEETUP",1,"TRIP",7);
        expect("서울에서 이틀 여행하고 싶어요","MEETUP",1,"TRIP",2);
        expect("서울에서 이틀간 여행","MEETUP",1,"TRIP",2);
        expect("서울 여행 2일로 추천해 주세요","MEETUP",1,"TRIP",2);
        expect("서울 여행 3일 정도 가고 싶어요","MEETUP",1,"TRIP",3);
        expect("제주 여행 4일","MEETUP",1,"TRIP",4);
        expect("부산에서 하루 여행","TRIP",3,"TRIP",1);
        expect("사흘 동안 경주 여행","MEETUP",1,"TRIP",3);
        expect("나흘간 여행","MEETUP",1,"TRIP",4);
        expect("닷새 여행","MEETUP",1,"TRIP",5);
        expect("엿새간 여행","MEETUP",1,"TRIP",6);
        expect("이레 여행","MEETUP",1,"TRIP",7);
        expect("일주일 여행","MEETUP",1,"TRIP",7);
        expect("한 주 여행","MEETUP",1,"TRIP",7);
        expect("여행 말고 회식 약속","MEETUP",1,"MEETUP",1);
        expect("2일 여행 말고 회식 약속","MEETUP",1,"MEETUP",1);
        expect("여행 대신 나들이","MEETUP",1,"OUTING",1);
        expect("12월 2일로 서울 여행을 추천해 주세요","TRIP",3,"TRIP",3);
        expect("12월 2일 ~ 3일 여행","TRIP",2,"TRIP",2);
        expect("이틀 후 서울 여행","TRIP",3,"TRIP",3);
        expect("사흘 뒤 회식 약속","MEETUP",1,"MEETUP",1);
        expect("이틀 후 하루 여행","MEETUP",1,"TRIP",1);
        invalid("서울 8일 여행");
        invalid("2박 2일 여행");
        invalid("8박 여행");
        invalid("서울 여행 8일로");
        invalid("여드레 여행");
        invalid("열흘간 여행");
        query("서울에서 이틀 여행하고 싶어요","서울에서 여행하고 싶어요");
        query("서울에서 이틀간 카페 여행","서울에서 카페 여행");
        query("서울 여행 2일로 추천해 주세요","서울 여행 추천해");
        query("서울 이틀 후 하루 여행","서울 여행");
        query("하루카페를 가고 싶어요","하루카페를 가고 싶어요");
        expect("하루카페를 가고 싶어요","TRIP",3,"TRIP",3);
        query("서울숲 근처 저녁 식사하고 카페에 갈 약속을 만들어줘","서울숲 근처 저녁 식사하고 카페에 갈 약속을");
        query("서울 성동구에서 저녁 식사하고 카페에 갈 약속을 만들어주세요.","서울 성동구에서 저녁 식사하고 카페에 갈 약속을");
        query("서울에서 카페 갈 약속을 짜 줘","서울에서 카페 갈 약속을");
        query("서울숲 근처에서 약속을 만들고 싶어요","서울숲 근처에서 약속을");
        query("서울숲 근처에서 이디야커피랩을 가고 싶어요","서울숲 근처에서 이디야커피랩을 가고 싶어요");
        System.out.println("NativePlanningIntentTest passed (51 cases)");
    }

    private static void expect(String prompt,String selectedPurpose,int selectedDays,String purpose,int days) {
        NativePlanningIntent actual=NativePlanningIntent.resolve(prompt,selectedPurpose,selectedDays);
        if(!purpose.equals(actual.purpose)||days!=actual.dayCount) throw new AssertionError(prompt+": "+actual.purpose+" / "+actual.dayCount);
    }

    private static void invalid(String prompt) {
        try { NativePlanningIntent.resolve(prompt,"MEETUP",1); }
        catch(IllegalArgumentException expected) { return; }
        throw new AssertionError("Invalid duration accepted: "+prompt);
    }

    private static void query(String prompt,String expected) {
        String actual=NativePlanningIntent.candidatePrompt(prompt);
        if(!expected.equals(actual)) throw new AssertionError(prompt+": "+actual+" expected "+expected);
    }
}
