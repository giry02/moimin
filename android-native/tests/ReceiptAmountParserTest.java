package kr.moimin.android;

public final class ReceiptAmountParserTest {
    public static void main(String[] args) {
        expect(60000L,"식당 영수증\n소계 54,545\n부가세 5,455\n합계 60,000원\n카드번호 1234");
        expect(82000L,"공급가액 74,545\n결 제 금 액\n82,000 원\n받은금액 100,000\n거스름돈 18,000");
        expect(43000L,"Subtotal 39,091\nTax 3,909\nTOTAL 43,000");
        expect(71000L,"합계 80,000\n할인 9,000\n최종 결제금액 71,000원");
        expect(null,"소계 60,000\n부가세 6,000\n카드번호 1234");
        expect(null,"합계 30,000\n합계 42,000");
        expect(null,"합계 30000 42000");
        expect(null,"AMOUNT DUE $12.50");
        expect(null,"합계 -15,000");
        expect(12000L,"총금액 １２，０００원");
        expect(null,"할인합계 2000\n결제금액 0원");
        System.out.println("ReceiptAmountParserTest passed");
    }

    private static void expect(Long expected,String text) {
        Long actual=ReceiptAmountParser.find(text);
        if (!java.util.Objects.equals(expected,actual)) throw new AssertionError("Expected "+expected+", got "+actual+" for "+text);
    }
}
