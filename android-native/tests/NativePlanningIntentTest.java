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
        invalid("서울 8일 여행");
        invalid("2박 2일 여행");
        invalid("8박 여행");
        System.out.println("NativePlanningIntentTest passed (16 cases)");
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
}
