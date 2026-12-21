package kr.moimin.android;

import android.app.AlertDialog;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

import java.text.NumberFormat;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.Locale;
import java.util.function.LongConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static kr.moimin.android.NativeUi.*;

final class NativeBudget {
    private static final int MAX_PEOPLE = 500;
    private static final int MAX_PANEL_WIDTH = 520;
    private static final int MAX_UNITS = 20_000;
    private static final long MAX_RATE = 10_000_000;
    private static final int[] RESERVES = { 0, 5, 10, 15 };
    private static final Pattern HEADCOUNT = Pattern.compile("(?<![0-9])([0-9]{1,4})\\s*(?:명|인(?!당|원))");

    private static final Pattern NIGHTS = Pattern.compile("(?<![0-9])([0-9]{1,2})\\s*박");
    private static final Pattern NEGATED_ITEM = Pattern.compile(
            "(?:는|은|를|을|도)?\\s*(?:없이|제외|빼고|말고|안\\s*(?:먹|마시|가|갈)|필요\\s*없|불필요).*");
    private static final Pattern UNCERTAIN_REQUEST = Pattern.compile(
            "없이|제외|빼고|말고|대신|안\\s*(?:먹|마시|가|갈)|필요\\s*없|불필요|미정|모르|아무거나|아무렇게");
    private static final Pattern EMPTY_REQUEST = Pattern.compile(
            "[\\s,.?!·]*(?:(?:예상|예산|비용|금액|얼마|정도|나올까|인당|추천|알려|계산|해줘|주세요)[\\s,.?!·]*)*");

    private enum Unit {
        PERSON("인분"), CAR("대"), ROOM("실·박"), BOOKING("회");
        final String label;
        Unit(String label) { this.label = label; }
        int unitsFor(int people) {
            switch (this) {
                case ROOM: return (people + 1) / 2;
                case CAR: return (people + 3) / 4;
                case BOOKING: return 1;
                default: return people;
            }
        }
    }

    private enum Option {
        PORK("돼지고기 구이", "인당", Unit.PERSON, 18_000, 25_000, 35_000, "삼겹살|오겹살|항정살|목살|돼지고기|돼지 ?갈비|돼지 ?구이"),
        BEEF("소고기 구이", "인당", Unit.PERSON, 35_000, 55_000, 85_000, "소고기|쇠고기|한우|소 ?갈비|채끝|등심"),
        MEAT("고기·구이", "인당", Unit.PERSON, 20_000, 32_000, 55_000, "고기|고깃집|바비큐|바베큐|육류"),
        FISH("회·해산물", "인당", Unit.PERSON, 26_000, 42_000, 65_000, "횟집|회덮밥|모[둠듬]회|생선회|막회|사시미|숙성회|참치회|광어회?|방어회?|연어회|해산물|수산시장|(?<![가-힣0-9])회(?=$|[^가-힣]|를|로|는|은|을|랑|와|과|도|가|만)"),
        MEAL("일반 식사", "인당", Unit.PERSON, 9_000, 15_000, 24_000, "한식|백반|국밥|점심|저녁|식사|회식|분식|뷔페|파스타|치킨|피자|냉면"),
        CAFE("카페·디저트", "인당", Unit.PERSON, 4_000, 7_000, 12_000, "카페|커피|디저트|케이크|아메리카노|라떼|찻집|티타임|말차|녹차|홍차|차\\s*(?:를\\s*)?한\\s*잔"),
        DRINK("주류·음료", "인당", Unit.PERSON, 4_000, 9_000, 18_000, "주류|맥주|소주|와인|하이볼|음료|(?:^|[^가-힣])술(?:$|[^가-힣]|도|은|를)") ,
        TRANSIT("교통", "인당", Unit.PERSON, 3_000, 8_000, 18_000, "교통|버스|지하철|기차|KTX|택시|왕복|차비"),
        PARKING("주차", "차량당", Unit.CAR, 2_000, 8_000, 20_000, "주차"),
        STAY("숙박", "객실 1박당", Unit.ROOM, 65_000, 130_000, 220_000, "숙박|숙소|호텔|펜션|리조트|(?:^|[^0-9])[0-9]+박"),
        ACTIVITY("체험·입장", "인당", Unit.PERSON, 8_000, 20_000, 45_000, "체험|입장|전시|관람|공연|워크숍|클래스|공방"),
        VENUE("공간 대관", "대관 1회당", Unit.BOOKING, 40_000, 90_000, 200_000, "대관|회의실|공간 대여|파티룸|장소 대여");
        final String label;
        final String basis;
        final Unit unit;
        final Money reference;
        final Pattern terms;
        Option(String label, String basis, Unit unit, long low, long mid, long high, String terms) {
            this.label = label;
            this.basis = basis;
            this.unit = unit;
            this.reference = new Money(low, mid, high);
            this.terms = Pattern.compile(terms, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
        }
    }

    private static final class AmountEntry {
        int quantity;
        int nights = 1;
        long rate;
    }

    private static final class Money {
        static final Money ZERO = new Money(0, 0, 0);
        final long low, mid, high;
        Money(long low, long mid, long high) { this.low = low; this.mid = mid; this.high = high; }
        Money plus(Money other) { return new Money(low + other.low, mid + other.mid, high + other.high); }
        Money times(int factor) { return new Money(low * factor, mid * factor, high * factor); }
        Money dividedUp(int count) { return new Money(divide(low, count), divide(mid, count), divide(high, count)); }
        private static long divide(long value, int count) { return (value + count - 1) / count; }
    }

    private static final class Evidence {
        long amount, people, low = Long.MAX_VALUE, high;
        int count, receipts, examples;
        Money serverRate;
        void add(long cost, int diners, boolean receipt) {
            long perPerson = (cost + diners / 2) / diners;
            amount += cost;
            people += diners;
            low = Math.min(low, perPerson);
            high = Math.max(high, perPerson);
            count++;
            if (receipt) receipts++;
        }
        Money observed() { return serverRate == null ? new Money(low, (amount + people / 2) / people, high) : serverRate; }
        String detail() {
            return (examples > 0 ? "예시 기록 평균 " : "기록 평균 ") + count + "건 · 참여 " + people + "명분"
                    + (receipts > 0 ? "\n영수증 " + receipts + "건" : "");
        }
    }

    private final MainActivity a;
    private final EnumMap<Option, AmountEntry> selected = new EnumMap<>(Option.class);
    private final EnumMap<Option, Evidence> history = new EnumMap<>(Option.class);
    private final EnumMap<Option, TextView> chips = new EnumMap<>(Option.class);
    private final NumberFormat wonFormat = NumberFormat.getIntegerInstance(Locale.KOREA);
    private Dialog dialog;
    private EditText attendees;
    private LinearLayout results;
    private TextView apply;
    private TextView footerTotal;
    private TextView suggestionStatus;
    private LinearLayout reserveOptions;
    private int reservePercent;
    private long proposed;
    private boolean sharedHistory;

    NativeBudget(MainActivity a) { this.a = a; }

    void show(int headcount, JSONArray expenses, LongConsumer onApply) {
        show(headcount, expenses, null, onApply);
    }

    void show(int headcount, JSONArray expenses, JSONObject evidence, LongConsumer onApply) {
        selected.clear();
        chips.clear();
        reservePercent = 10;
        history.clear();
        sharedHistory = evidence != null;
        if (sharedHistory) history.putAll(serverEvidence(evidence));
        else history.putAll(collectEvidence(expenses, MainActivity.today()));

        dialog = new Dialog(a);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout root = a.col();
        root.setBackground(a.bg(WHITE, 20));
        root.setClipToOutline(true);
        root.setFocusableInTouchMode(true);
        root.addView(a.modalHeader("AI 예상 예산",dialog::dismiss), MATCH, WRAP);
        a.line(root);

        ScrollView scroll = new ScrollView(a);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        LinearLayout page = a.col();
        page.setPadding(a.dp(16), a.dp(16), a.dp(16), a.dp(20));
        scroll.addView(page, MATCH, WRAP);
        root.addView(scroll, a.rest());

        attendees = numberInput("예상 참여 인원", Integer.toString(Math.max(1, Math.min(headcount, MAX_PEOPLE))), 3);
        attendees.setGravity(Gravity.CENTER);
        LinearLayout people = a.row();
        people.addView(a.txt("인원 수", 16, INK, true), a.fill());
        people.addView(attendees, a.dp(80), WRAP);
        a.gap(people, 8);
        people.addView(a.txt("명", 14, GRAY, false));
        page.addView(people, MATCH, WRAP);
        a.gap(page, 16);

        LinearLayout draft = a.col();
        a.pad(draft, 12, 12);
        draft.setBackground(a.border(LIGHT, 12));
        draft.addView(a.txt("문장으로 항목 고르기", 15, INK, true));
        a.gap(draft, 4);
        draft.addView(a.txt("문장에서 인원과 항목을 찾고, 필요하면 기기 내 한국어 AI가 항목을 제안해요.", 12, GRAY, false));
        a.gap(draft, 8);
        EditText prompt = a.input("예: 8명 삼겹살 먹고 카페", "", 120);
        prompt.setBackground(a.border(WHITE, 10));
        prompt.setContentDescription("예상 비용 조건");
        prompt.setSingleLine(false);
        prompt.setMaxLines(3);
        prompt.setHorizontallyScrolling(false);
        prompt.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        prompt.setMinHeight(a.dp(48));
        a.pad(prompt,12,8);
        draft.addView(prompt, MATCH, WRAP);
        a.gap(draft,8);
        LinearLayout promptActions=a.row();
        TextView example=a.link("예: 8명 삼겹살·카페", GRAY, () -> {
            prompt.setText("8명 삼겹살 먹고 카페");
            applyPrompt(prompt);
        });
        example.setTextSize(12);a.pad(example,4,8);
        TextView find=a.btn("항목 찾아 담기",true,()->applyPrompt(prompt));
        find.setTextSize(13);a.pad(find,8,8);
        example.measure(0,0);
        find.measure(0,0);
        boolean stacked = example.getMeasuredWidth() + find.getMeasuredWidth() + a.dp(8) > contentWidth() - a.dp(24);
        if (stacked) promptActions.setOrientation(LinearLayout.VERTICAL);
        promptActions.addView(example, stacked ? a.lp(MATCH, WRAP) : a.fill());
        a.gap(promptActions, stacked ? 4 : 8);
        promptActions.addView(find, stacked ? MATCH : WRAP, WRAP);
        draft.addView(promptActions,MATCH,WRAP);
        suggestionStatus = a.txt("", 13, GRAY, false);
        suggestionStatus.setVisibility(View.GONE);
        suggestionStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        suggestionStatus.setPadding(0,a.dp(8),0,0);
        draft.addView(suggestionStatus, MATCH, WRAP);
        page.addView(draft, MATCH, WRAP);
        a.gap(page, 24);

        page.addView(a.txt("비용 항목", 17, INK, true));
        a.gap(page, 8);
        addCategoryRows(page);
        a.gap(page, 20);
        page.addView(a.txt("예비비", 15, INK, true));
        a.gap(page, 8);
        reserveOptions = a.row();
        page.addView(reserveOptions, MATCH, WRAP);
        updateReserveOptions();
        a.gap(page, 20);
        results = a.col();
        page.addView(results, MATCH, WRAP);
        a.line(root);

        LinearLayout footer = a.col();
        a.pad(footer, 16, 12);
        apply = a.btn("예상 비용을 예산에 적용", true, () -> {
            if (proposed <= 0 || onApply == null) return;
            dialog.dismiss();
            onApply.accept(proposed);
        });
        if (onApply == null) apply.setVisibility(View.GONE);
        footerTotal = a.txt("", 13, GRAY, true);
        footerTotal.setGravity(Gravity.CENTER);
        footerTotal.setFontFeatureSettings("tnum");
        footerTotal.setVisibility(View.GONE);
        footer.addView(footerTotal, MATCH, WRAP);
        LinearLayout.LayoutParams applyLayout = a.lp(MATCH, WRAP);
        applyLayout.topMargin = a.dp(8);
        footer.addView(apply, applyLayout);
        root.addView(footer, MATCH, WRAP);
        watch(attendees, this::renderEstimate);
        renderEstimate();
        dialog.setContentView(root);
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE |
                    WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        }
        dialog.show();
        a.sizeModalPanel(window,MAX_PANEL_WIDTH,760);
        root.requestFocus();
    }

    private int contentWidth() {
        // sizeModalPanel leaves 12dp on each side. Page and footer each use 16dp padding.
        return a.dp(Math.min(MAX_PANEL_WIDTH, a.getResources().getConfiguration().screenWidthDp - 24) - 32);
    }

    private void addCategoryRows(LinearLayout page) {
        Option[] options = Option.values();
        int widest = 0;
        for (Option option : options) {
            TextView chip = a.chip(option.label, false, () -> toggle(option));
            chip.setMinHeight(a.dp(44));
            a.pad(chip,8,8);
            chip.setBackground(a.border(WHITE,10));
            chip.setTextColor(INK);
            chips.put(option, chip);
            chip.measure(0, 0);
            widest = Math.max(widest, chip.getMeasuredWidth());
        }
        int columns = Math.max(1, Math.min(3, (contentWidth() + a.dp(8)) / (widest + a.dp(8))));
        for (int i = 0; i < options.length; i += columns) {
            LinearLayout line = a.row();
            for (int j = i; j < Math.min(i + columns, options.length); j++) {
                if (j > i) a.gap(line, 8);
                line.addView(chips.get(options[j]), a.fill());
            }
            page.addView(line, MATCH, WRAP);
            if(i+columns<options.length)a.gap(page,8);
        }
    }

    private void updateReserveOptions() {
        reserveOptions.removeAllViews();
        for (int percent : RESERVES) {
            if (percent != 0) a.gap(reserveOptions, 8);
            TextView chip = a.chip(percent + "%", percent == reservePercent, () -> {
                reservePercent = percent;
                updateReserveOptions();
                renderEstimate();
            });
            chip.setMinHeight(a.dp(44));
            a.pad(chip,4,8);
            chip.setBackground(a.bg(percent==reservePercent?INK:LIGHT,10));
            chip.setContentDescription("예비비 " + percent + "퍼센트");
            reserveOptions.addView(chip, a.fill());
        }
    }

    private void toggle(Option option) {
        if (selected.containsKey(option)) selected.remove(option);
        else selected.put(option, new AmountEntry());
        syncChips();
        renderEstimate();
    }

    private void syncChips() {
        for (Option option : Option.values()) {
            TextView chip = chips.get(option);
            boolean checked = selected.containsKey(option);
            chip.setSelected(checked);
            chip.setTextColor(checked ? WHITE : INK);
            chip.setBackground(checked?a.bg(INK,10):a.border(WHITE,10));
        }
    }

    private void applyPrompt(EditText prompt) {
        String message = prompt.getText().toString().trim();
        if (message.isEmpty()) { prompt.requestFocus(); prompt.setError("인원이나 원하는 항목을 적어 주세요."); return; }
        Matcher count = HEADCOUNT.matcher(message);
        boolean peopleFound = count.find();
        if (peopleFound) {
            long number = parse(count.group(1));
            if (number < 1 || number > MAX_PEOPLE) { prompt.setError("인원은 1~500명까지 입력해 주세요."); return; }
            attendees.setText(Long.toString(number));
        }
        if (UNCERTAIN_REQUEST.matcher(message).find()) {
            suggestionStatus.setText("제외하거나 아직 정하지 않은 조건이 있어 아래 항목을 직접 확인해 주세요.");
            suggestionStatus.setVisibility(View.VISIBLE);
            return;
        }
        boolean pork = hasTerms(Option.PORK, message), beef = hasTerms(Option.BEEF, message);
        boolean fish = hasTerms(Option.FISH, message);
        boolean parking = hasTerms(Option.PARKING, message);
        boolean meat = pork || beef || hasTerms(Option.MEAT, message);
        EnumMap<Option, AmountEntry> suggestions = new EnumMap<>(Option.class);
        for (Option option : Option.values()) {
            if (!hasTerms(option, message)) continue;
            if (option == Option.MEAT && (pork || beef)
                    || option == Option.MEAL && (meat || fish) && !message.matches(".*(?:한식|백반|국밥|브런치|뷔페).*")
                    || option == Option.TRANSIT && parking && !message.matches(".*(?:버스|지하철|기차|KTX|택시|왕복|차비).*")) continue;
            suggestions.put(option, selected.getOrDefault(option, new AmountEntry()));
        }
        int found = suggestions.size();
        Option modelSuggestion = found == 0 ? localModelSuggestion(message) : null;
        if (modelSuggestion != null) suggestions.put(modelSuggestion, selected.getOrDefault(modelSuggestion, new AmountEntry()));
        if (!suggestions.isEmpty()) {
            selected.clear();
            selected.putAll(suggestions);
        }
        Matcher stay = NIGHTS.matcher(message);
        if (selected.containsKey(Option.STAY) && stay.find()) {
            int nights = (int) parse(stay.group(1));
            if (nights >= 1 && nights <= 30) selected.get(Option.STAY).nights = nights;
        }
        suggestionStatus.setText(found > 0 ? "비용 항목 " + found + "개를 골랐어요. 아래에서 바꿀 수 있어요."
                : modelSuggestion != null ? "한국어 AI가 ‘" + modelSuggestion.label + "’ 항목을 제안했어요. 아래에서 바꿀 수 있어요."
                : peopleFound ? "인원만 확인했어요. 아래에서 비용 항목을 골라 주세요."
                : "알아본 항목이 없어요. ‘삼겹살’, ‘회’, ‘카페’처럼 적거나 직접 골라 주세요.");
        suggestionStatus.setVisibility(View.VISIBLE);
        syncChips();
        renderEstimate();
    }

    private Option localModelSuggestion(String message) {
        Option[] options = Option.values();
        String query = HEADCOUNT.matcher(message).replaceAll(" ").trim();
        if (UNCERTAIN_REQUEST.matcher(query).find() || EMPTY_REQUEST.matcher(query).matches()) return null;
        String[] labels = new String[options.length];
        for (int i = 0; i < options.length; i++) labels[i] = modelLabel(options[i]);
        int suggested = a.costSuggestion(query, labels);
        return suggested >= 0 && suggested < options.length ? options[suggested] : null;
    }

    private static String modelLabel(Option option) {
        switch (option) {
            case PORK: return "돼지고기 삼겹살 목살 돼지갈비 숯불구이";
            case BEEF: return "소고기 한우 스테이크 등심 소갈비";
            case MEAT: return "고기구이 육류 숯불 바비큐 고깃집";
            case FISH: return "신선한 생선회 횟집 해산물 수산시장";
            case MEAL: return "함께 먹는 점심 저녁 식사 한끼 식당 한식";
            case CAFE: return "커피 티타임 카페 디저트 케이크 빵집";
            case DRINK: return "술 주류 칵테일 음료 가벼운 한잔 펍";
            case TRANSIT: return "교통 요금 이동 버스 기차 택시";
            case PARKING: return "자동차 주차장 주차료 차량";
            case STAY: return "숙박 방 예약 숙소 방에서 하룻밤 호텔";
            case ACTIVITY: return "체험 입장권 티켓 공연 문화생활 놀거리";
            case VENUE: return "대관 모임 공간 빌리기 회의실 파티룸";
            default: return option.label;
        }
    }

    private void renderEstimate() {
        results.removeAllViews();
        proposed = 0;
        footerTotal.setVisibility(View.GONE);
        int people = people();
        if (people == 0 || selected.isEmpty()) {
            results.addView(a.txt(people == 0 ? "예상 인원을 1~500명 사이로 입력해 주세요."
                    : "항목을 고르면 예상 비용과 1인당 금액이 나와요.", 14, GRAY, false));
            toggleApply(false);
            return;
        }
        Money subtotal = Money.ZERO;
        final EnumMap<Option, Money> totals = new EnumMap<>(Option.class);
        for (Option option : selected.keySet()) {
            AmountEntry line = selected.get(option);
            Money total = unitsPrice(option, line).times(quantity(option, line, people));
            totals.put(option, total);
            subtotal = subtotal.plus(total);
        }
        Money reserve = subtotal.times(reservePercent).dividedUp(100);
        Money all = subtotal.plus(reserve);
        Money individual = all.dividedUp(people);
        proposed = all.mid;
        joinAmounts(footerTotal, "총 " + won(all.mid), "1인당 " + won(individual.mid), contentWidth());
        footerTotal.setVisibility(View.VISIBLE);

        LinearLayout summary = a.col();
        a.pad(summary, 13, 13);
        summary.setBackground(a.bg(LIGHT, 13));
        summary.addView(a.txt("총 예상 비용 · " + people + "명", 14, GRAY, true));
        a.gap(summary, 4);
        TextView totalAmount = a.txt(won(all.mid), 26, INK, true);
        totalAmount.setFontFeatureSettings("tnum");
        totalAmount.setMaxLines(1);
        totalAmount.setAutoSizeTextTypeUniformWithConfiguration(13, 26, 1, TypedValue.COMPLEX_UNIT_SP);
        summary.addView(totalAmount, MATCH, WRAP);
        a.gap(summary, 4);
        int width = contentWidth() - summary.getPaddingLeft() - summary.getPaddingRight();
        summary.addView(rangeLabel("예상 범위", all, 13, width), MATCH, WRAP);
        a.gap(summary, 10);
        summary.addView(priceLabel("모임 전 1인당 준비 예상 금액", won(individual.mid), 14, INK, true, width), MATCH, WRAP);
        a.gap(summary, 4);
        summary.addView(rangeLabel("1인당 예상 범위", individual, 12, width), MATCH, WRAP);
        a.gap(summary, 8);
        TextView subtotalLabel = a.txt("", 13, GRAY, false);
        joinAmounts(subtotalLabel, "항목 소계 " + won(subtotal.mid), "예비비 " + won(reserve.mid), width);
        summary.addView(subtotalLabel, MATCH, WRAP);
        results.addView(summary, MATCH, WRAP);
        a.gap(results, 13);
        results.addView(a.txt("항목별 예상 비용", 17, INK, true));
        for (Option option : totals.keySet()) addBreakdown(option, totals.get(option), people);
        a.gap(results, 9);
        results.addView(a.txt("기준 단가는 예산을 잡기 위한 참고값이에요. 기록 평균은 "
                + (sharedHistory ? "이 모임과 약속의 최근 1년 지출 기준이에요." : "이 정산의 최근 1년 지출 기준이에요.")
                + " 실제 메뉴 가격은 예약 전에 확인해 주세요.", 13, GRAY, false));
        toggleApply(true);
    }

    private void joinAmounts(TextView target, String first, String second, int width) {
        String line = first + " · " + second;
        target.setText(target.getPaint().measureText(line) <= width ? line : first + "\n" + second);
    }

    private TextView priceLabel(String label, String price, int size, int color, boolean bold, int width) {
        TextView text = a.txt(label + " " + price, size, color, bold);
        if (text.getPaint().measureText(text.getText().toString()) > width) text.setText(label + "\n" + price);
        return text;
    }

    private TextView rangeLabel(String label, Money money, int size, int width) {
        if (money.low == money.high) return priceLabel(label, won(money.mid), size, GRAY, false, width);
        String low = won(money.low), high = won(money.high);
        TextView text = priceLabel(label, low + " ~ " + high, size, GRAY, false, width);
        if (text.getPaint().measureText(low + " ~ " + high) > width) {
            String join = text.getPaint().measureText(label + " " + low) <= width ? " " : "\n";
            text.setText(label + join + low + "\n~ " + high);
        }
        return text;
    }

    private void addBreakdown(Option option, Money total, int people) {
        AmountEntry line = selected.get(option);
        Money rate = unitsPrice(option, line);
        LinearLayout item = a.row();
        item.setPadding(0, a.dp(11), 0, a.dp(10));
        LinearLayout details = a.col();
        TextView edit = a.link("수정", GRAY, () -> edit(option, line));
        edit.setMinWidth(a.dp(44));
        edit.setContentDescription(option.label + " 예상 비용 수정");
        edit.measure(0, 0);
        int width = contentWidth() - edit.getMeasuredWidth() - a.dp(8);
        TextView itemTotal = a.txt("", 15, INK, true);
        joinAmounts(itemTotal, option.label, won(total.mid), width);
        details.addView(itemTotal, MATCH, WRAP);
        a.gap(details, 4);
        details.addView(priceLabel(quantity(option, line, people) + option.unit.label + " ×", won(rate.mid), 13, GRAY, false, width), MATCH, WRAP);
        if(total.low!=total.high){
            a.gap(details,4);
            details.addView(rangeLabel("예상 범위", total, 13, width), MATCH, WRAP);
        }
        a.gap(details, 4);
        Evidence sample = history.get(option);
        String source = line.rate > 0 ? "직접 입력 단가" : sample != null
            ? sample.detail() : "예산 계산용 참고 단가 (실시간 가격 미조회)";
        details.addView(a.txt(source, 12, GRAY, false));
        item.addView(details, a.fill());
        a.gap(item, 8);
        item.addView(edit, WRAP, WRAP);
        results.addView(item, MATCH, WRAP);
        a.line(results);
    }

    private void edit(Option option, AmountEntry line) {
        int people = people();
        if (people == 0) return;
        long suggestedRate = line.rate > 0 ? unitsPrice(option, new AmountEntry()).mid : unitsPrice(option, line).mid;
        LinearLayout form = a.col();
        a.pad(form, 20, 10);
        form.addView(a.txt("수량 · " + option.unit.label, 14, INK, true));
        a.gap(form, 5);
        EditText quantity = numberInput("자동 " + automaticQuantity(option, line, people), line.quantity == 0 ? "" : Integer.toString(line.quantity), 5);
        form.addView(quantity, MATCH, WRAP);
        a.gap(form, 12);
        form.addView(a.txt("단가 · " + option.basis, 14, INK, true));
        a.gap(form, 5);
        EditText rate = numberInput(won(suggestedRate), line.rate == 0 ? "" : Long.toString(line.rate), 8);
        form.addView(rate, MATCH, WRAP);
        a.gap(form, 8);
        form.addView(a.txt("비워두면 권장 수량과 기록 또는 기준 단가를 적용해요.", 13, GRAY, false));
        AlertDialog edit = NativeDialogs.builder(a).setTitle(option.label + " 비용 수정")
                .setView(form).setNegativeButton("취소", null).setPositiveButton("적용", null).create();
        edit.show();
        edit.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            long enteredQuantity = parse(quantity.getText().toString());
            long enteredRate = parse(rate.getText().toString());
            if (enteredQuantity < 0 || enteredQuantity > MAX_UNITS || enteredQuantity == 0 && quantity.length() != 0) {
                quantity.setError("수량을 1~20,000 사이로 입력해 주세요.");
                return;
            }
            if (enteredRate < 0 || enteredRate > MAX_RATE || enteredRate == 0 && rate.length() != 0) {
                rate.setError("단가를 1원~1,000만 원 사이로 입력해 주세요.");
                return;
            }
            line.quantity = (int) enteredQuantity;
            line.rate = enteredRate;
            edit.dismiss();
            renderEstimate();
        });
    }

    private void toggleApply(boolean enabled) {
        apply.setEnabled(enabled);
        apply.setAlpha(enabled ? 1f : .4f);
    }

    private int people() {
        long parsed = parse(attendees.getText().toString());
        return parsed < 1 || parsed > MAX_PEOPLE ? 0 : (int) parsed;
    }

    private EditText numberInput(String hint, String value, int length) {
        EditText field = a.input(hint, value, length);
        field.setContentDescription(hint);
        field.setInputType(InputType.TYPE_CLASS_NUMBER);
        return field;
    }

    private static long parse(String value) {
        if (value.isEmpty()) return 0;
        try { return Long.parseLong(value); }
        catch (NumberFormatException e) { return -1; }
    }

    private static void watch(EditText input, Runnable listener) {
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { listener.run(); }
            @Override public void afterTextChanged(Editable value) { }
        });
    }

    private Money unitsPrice(Option option, AmountEntry line) {
        if (line.rate > 0) return new Money(line.rate, line.rate, line.rate);
        Evidence sample = history.get(option);
        return sample == null ? option.reference : sample.observed();
    }

    private static int quantity(Option option, AmountEntry line, int people) {
        return line.quantity > 0 ? line.quantity : automaticQuantity(option, line, people);
    }

    private static int automaticQuantity(Option option, AmountEntry line, int people) {
        return option.unit.unitsFor(people) * line.nights;
    }

    private String won(long value) { return wonFormat.format(value) + "원"; }

    private static EnumMap<Option, Evidence> collectEvidence(JSONArray expenses, LocalDate today) {
        EnumMap<Option, Evidence> matches = new EnumMap<>(Option.class);
        LocalDate earliest = today.minusDays(365);
        java.util.List<JSONObject> records = MainActivity.rows(expenses);
        records.sort(Comparator.comparing((JSONObject expense) -> expense.optString("date")).reversed());
        for (JSONObject expense : records) {
            Option category = expenseCategory(expense.optString("title"), expense.optString("category"));
            if (category == null || category.unit != Unit.PERSON) continue;
            JSONArray ids = expense.optJSONArray("participantIds");
            int people = expense.optInt("people", ids == null ? 0 : ids.length());
            long amount = expense.optLong("amount");
            if (people < 1 || people > MAX_PEOPLE || amount < people || amount > MAX_RATE * people) continue;
            try {
                LocalDate date = LocalDate.parse(expense.optString("date"));
                if (date.isBefore(earliest) || date.isAfter(today)) continue;
            } catch (DateTimeException invalidDate) { continue; }
            Evidence sample = matches.computeIfAbsent(category, unused -> new Evidence());
            if (sample.count >= 30) continue;
            boolean receipt = expense.optJSONObject("receipt") != null || !expense.optString("receiptUri").isEmpty()
                    || !expense.optString("receipt", "").isEmpty();
            sample.add(amount, people, receipt);
        }
        return matches;
    }

    private static EnumMap<Option, Evidence> serverEvidence(JSONObject records) {
        EnumMap<Option, Evidence> matches = new EnumMap<>(Option.class);
        for (Option option : Option.values()) {
            JSONObject record = records.optJSONObject(option.name());
            if (record == null || option.unit != Unit.PERSON) continue;
            long low = record.optLong("low"), mid = record.optLong("mid"), high = record.optLong("high");
            long people = record.optLong("people");
            int count = record.optInt("count"), receipts = record.optInt("receipts"), examples = record.optInt("examples");
            if (low <= 0 || low > mid || mid > high || high > MAX_RATE || people < 1 || count < 1
                    || receipts < 0 || receipts > count || examples < 0 || examples > count) continue;
            Evidence sample = new Evidence();
            sample.people = people;
            sample.count = count;
            sample.receipts = receipts;
            sample.examples = examples;
            sample.serverRate = new Money(low, mid, high);
            matches.put(option, sample);
        }
        return matches;
    }

    private static boolean hasTerms(Option category, String text) {
        Matcher terms = category.terms.matcher(text);
        while (terms.find()) {
            String tail = text.substring(terms.end()).trim();
            if (!NEGATED_ITEM.matcher(tail).matches()) return true;
        }
        return false;
    }

    private static Option expenseCategory(String title, String category) {
        Option match = null;
        for (Option option : Option.values()) {
            if (!option.terms.matcher(title).find()) continue;
            if (option == Option.MEAL || option == Option.MEAT && (match == Option.PORK || match == Option.BEEF)
                    || option == Option.TRANSIT && Option.PARKING.terms.matcher(title).find()) continue;
            if (match != null) return null;
            match = option;
        }
        if (match != null) return match;
        switch (category) {
            case "교통·주차": return null;
            case "일반 식사": return Option.MEAL;
            default:
                for (Option option : Option.values()) if (option.label.equals(category)) return option;
                return Option.MEAL.terms.matcher(title).find() ? Option.MEAL : null;
        }
    }
}
