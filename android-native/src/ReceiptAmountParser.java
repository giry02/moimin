package kr.moimin.android;

import java.text.Normalizer;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only proposes an explicitly labelled, unambiguous whole-won final amount. */
final class ReceiptAmountParser {
    private static final long MAX_WON = 100_000_000L;
    private static final Pattern NUMBER = Pattern.compile("(?<![\\d,.\\-])(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,12})(?![\\d,.])");
    private static final Pattern AMOUNT_ONLY = Pattern.compile("(?i)^[:\\s]*(?:KRW\\s*)?[₩￦]?\\s*(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,12})\\s*(?:원|KRW)?\\s*$");
    private static final Pattern PAYMENT = Pattern.compile("(?:실제결제금액|최종결제금액|실결제금액|총결제금액|총결제액|결제하실금액|결제금액|결제액|받을금액|청구금액|지불금액|승인금액|AMOUNTDUE|AMOUNTPAID|PAYMENTAMOUNT|GRANDTOTAL)");
    private static final Pattern FINAL_TOTAL = Pattern.compile("(?:총합계|총금액|합계금액|총액|합계|\\bTOTAL\\b)");
    private static final Pattern NON_TOTAL = Pattern.compile("(?:소계|중간합계|상품합계|공급가액|부가세|할인|받은금액|거스름돈|SUBTOTAL|TAX|CHANGE|DISCOUNT|CASHRECEIVED)");

    private ReceiptAmountParser() { }

    static Long find(String text) {
        if (text == null || text.isEmpty()) return null;
        String[] lines = Normalizer.normalize(text, Normalizer.Form.NFKC).split("\\r?\\n");
        int best = 0;
        Set<Long> totals = new HashSet<>();
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i].trim();
            String label = line.toUpperCase(Locale.ROOT).replaceAll("\\s+", "");
            int priority = 0;
            if (PAYMENT.matcher(label).find()) priority = 2;
            else if (!NON_TOTAL.matcher(label).find() && FINAL_TOTAL.matcher(label.replaceAll("(?<=\\p{L})(?=\\d)", " ")).find()) priority = 1;
            if (priority == 0) continue;
            Set<Long> amounts = amountsOn(line);
            if (amounts.isEmpty() && i + 1 < lines.length && AMOUNT_ONLY.matcher(lines[i + 1].trim()).matches())
                amounts = amountsOn(lines[i + 1]);
            if (amounts.isEmpty()) continue;
            if (priority > best) { totals.clear(); best = priority; }
            if (priority == best) totals.addAll(amounts);
        }
        return totals.size() == 1 ? totals.iterator().next() : null;
    }

    private static Set<Long> amountsOn(String line) {
        Set<Long> amounts = new HashSet<>();
        Matcher match = NUMBER.matcher(line);
        while (match.find()) {
            long amount;
            try { amount = Long.parseLong(match.group().replace(",", "")); }
            catch (NumberFormatException invalid) { continue; }
            if (amount > 0 && amount <= MAX_WON) amounts.add(amount);
        }
        return amounts;
    }
}
