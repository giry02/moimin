package kr.moimin.android;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.content.DialogInterface;
import android.text.InputType;
import android.view.Gravity;
import android.view.Window;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.NumberFormat;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

import static kr.moimin.android.MainActivity.obj;
import static kr.moimin.android.MainActivity.put;
import static kr.moimin.android.MainActivity.rows;
import static kr.moimin.android.NativeUi.*;

/** Device-local settlement records for a single group or appointment. */
final class NativeSettlement {
    private static final String STORE = "nativeSettlements";
    private static final String EXPENSE = "expenses";
    private static final String DEPOSIT = "deposits";
    private static final long MAX_WON = 999_999_999_999L;
    private static final long MAX_BUDGET_WON = 9_999_999_999_999L;
    private static final int MAX_PEOPLE = 500;
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("yyyy년 M월", Locale.KOREAN);
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("M월 d일 (E)", Locale.KOREAN);
    private static final String[] WEEK = {"일", "월", "화", "수", "목", "금", "토"};
    private static final String[] CATEGORIES = {
        "고기·구이", "회·해산물", "일반 식사", "카페·디저트", "주류·음료", "교통·주차", "숙박", "체험·입장", "기타"
    };

    private final MainActivity activity;
    private String scope;
    private String title;
    private int defaultCount;
    private YearMonth month;
    private LocalDate selectedDay;
    private boolean calendar;
    private ScrollView scroll;
    private LinearLayout selectedDetails;
    private boolean revealSelectedDay;

    NativeSettlement(MainActivity activity) { this.activity = activity; }

    void show(String key, String title, int defaultCount) {
        if (!key.equals(scope)) {
            scope = key;
            scroll = null;
            selectedDay = null;
            calendar = false;
            List<Entry> history = history(ledger());
            month = history.isEmpty() || history.get(0).day == null
                ? YearMonth.from(MainActivity.today()) : YearMonth.from(history.get(0).day);
        }
        this.title = title;
        this.defaultCount = Math.max(1, Math.min(MAX_PEOPLE, defaultCount));
        render();
    }

    private JSONObject ledger() { return obj(obj(activity.state, STORE), scope); }

    private void persist(JSONObject ledger) {
        JSONObject settlements = obj(activity.state, STORE);
        put(settlements, scope, ledger);
        put(activity.state, STORE, settlements);
        activity.save();
    }

    private static JSONArray records(JSONObject ledger, String key) {
        JSONArray records = ledger.optJSONArray(key);
        return records == null ? new JSONArray() : records;
    }

    private static LocalDate day(String value) {
        if (!value.matches("\\d{4}-\\d{2}-\\d{2}")) return null;
        try { return LocalDate.parse(value); } catch (DateTimeParseException invalid) { return null; }
    }

    private static String won(long amount) {
        return NumberFormat.getIntegerInstance(Locale.KOREA).format(amount) + "원";
    }

    private static final class Entry {
        final String kind;
        final JSONObject record;
        final LocalDate day;
        Entry(String kind, JSONObject record, LocalDate day) { this.kind = kind; this.record = record; this.day = day; }
    }

    private static List<Entry> history(JSONObject ledger) {
        List<Entry> history = new ArrayList<>();
        for (JSONObject item : rows(records(ledger, EXPENSE))) {
            history.add(new Entry(EXPENSE, item, day(item.optString("date"))));
            LocalDate completion = day(item.optString("paidAt"));
            if (item.optBoolean("paid") && completion != null) {
                history.add(new Entry("completed", item, completion));
            }
        }
        for (JSONObject item : rows(records(ledger, DEPOSIT))) {
            history.add(new Entry(DEPOSIT, item, day(item.optString("date"))));
        }
        history.sort(Comparator.comparing((Entry entry) -> entry.day, Comparator.nullsLast(Comparator.reverseOrder())));
        return history;
    }

    private void render() {
        int scrollPosition = scroll == null ? 0 : scroll.getScrollY();
        JSONObject ledger = ledger();
        LinearLayout page = activity.scroll(activity.screen("비용 정산", true));
        scroll = (ScrollView) page.getParent();
        selectedDetails = null;
        activity.gap(page, 6);
        overview(page, ledger);
        LinearLayout actions = activity.row();
        actions.addView(activity.btn("지출 추가", true, () -> editRecord(EXPENSE, null)), activity.fill());
        activity.gap(actions, 8);
        actions.addView(activity.btn("예치금 기록", false, () -> editRecord(DEPOSIT, null)), activity.fill());
        page.addView(actions, MATCH, WRAP);
        activity.gap(page, 8);
        page.addView(activity.btn("AI 예상 비용 계산", false, () -> estimate(ledger)), MATCH, WRAP);
        activity.gap(page, 12);
        activity.line(page);
        LinearLayout header = activity.section(page, "정산 내역", null, null);
        header.addView(activity.chip("목록", !calendar, () -> setCalendar(false)));
        activity.gap(header, 5);
        header.addView(activity.chip("달력", calendar, () -> setCalendar(true)));

        List<Entry> entries = history(ledger);
        if (calendar) calendar(page, entries);
        else dateRows(page, entries, "아직 정산 기록이 없어요. 지출이나 예치금을 추가해 보세요.", true);
        activity.gap(page, 12);
        page.addView(activity.txt("기록은 현재 기기에 저장돼요.", 12, GRAY, false), MATCH, WRAP);
        ScrollView currentScroll = scroll;
        LinearLayout reveal = revealSelectedDay ? selectedDetails : null;
        revealSelectedDay = false;
        currentScroll.post(() -> currentScroll.scrollTo(0, reveal == null ? scrollPosition : reveal.getTop()));
    }

    private void overview(LinearLayout page, JSONObject ledger) {
        long spent = 0, deposits = 0;
        for (JSONObject expense : rows(records(ledger, EXPENSE))) spent += expense.optLong("amount");
        for (JSONObject deposit : rows(records(ledger, DEPOSIT))) deposits += deposit.optLong("amount");
        long budget = ledger.optLong("budget");
        LinearLayout card = activity.col();
        activity.pad(card, 14, 12);
        card.setBackground(activity.border(WHITE, 14));
        if (!title.isEmpty()) card.addView(activity.txt(title, 13, GRAY, true));
        activity.gap(card, 7);
        LinearLayout figures = activity.row();
        addFigure(figures, "총 지출", won(spent));
        activity.gap(figures, 8);
        addFigure(figures, "예치금", won(deposits));
        card.addView(figures, MATCH, WRAP);
        activity.gap(card, 7);
        activity.line(card);
        LinearLayout budgetLine = activity.row();
        String status = budget > 0 ? "예산 " + won(budget) + "\n" + (budget >= spent ? "남은 예산 " : "예산 초과 ")
            + won(Math.abs(budget - spent)) : "등록한 예산 없음";
        budgetLine.addView(activity.txt(status, 13, budget > 0 && spent > budget ? RED : GRAY, false), activity.fill());
        budgetLine.addView(activity.link("예산 설정", INK, () -> editBudget(budget)));
        card.addView(budgetLine, MATCH, WRAP);
        page.addView(card, MATCH, WRAP);
        activity.gap(page, 9);
    }

    private void addFigure(LinearLayout parent, String label, String amount) {
        LinearLayout figure = activity.col();
        figure.addView(activity.txt(label, 12, GRAY, false));
        activity.gap(figure, 3);
        figure.addView(activity.txt(amount, 17, INK, true));
        parent.addView(figure, activity.fill());
    }

    private void estimate(JSONObject ledger) {
        String selectedScope = scope;
        new NativeBudget(activity).show(defaultCount, records(ledger, EXPENSE), amount -> {
            if (!selectedScope.equals(scope)) return;
            if (amount > 0 && amount <= MAX_BUDGET_WON) saveBudget(amount);
            else activity.toast("예산 금액을 확인해 주세요.");
        });
    }

    private void editBudget(long budget) {
        EditText value = number("전체 예산 (원)", budget == 0 ? "" : String.valueOf(budget), 13);
        LinearLayout body = dialogBody();
        field(body, "전체 예산 (원)", value);
        AlertDialog dialog = editor("예산 설정", body);
        dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(view -> {
            long parsed = readAmount(value, MAX_BUDGET_WON);
            if (parsed < 0) return;
            dialog.dismiss();
            saveBudget(parsed);
        });
    }

    private void saveBudget(long budget) {
        JSONObject ledger = ledger();
        put(ledger, "budget", budget);
        persist(ledger);
        render();
        activity.toast(budget > 0 ? "정산 예산을 저장했어요." : "설정한 예산을 해제했어요.");
    }

    private void setCalendar(boolean enabled) {
        if (calendar == enabled) return;
        calendar = enabled;
        selectedDay = null;
        render();
    }

    private void calendar(LinearLayout parent, List<Entry> entries) {
        LinearLayout navigation = activity.row();
        navigation.addView(monthButton("‹", "이전 달", -1));
        TextView caption = activity.txt(month.format(MONTH), 16, INK, true);
        caption.setGravity(Gravity.CENTER);
        navigation.addView(caption, activity.fill());
        navigation.addView(monthButton("›", "다음 달", 1));
        parent.addView(navigation, MATCH, WRAP);

        List<Entry> thisMonth = new ArrayList<>();
        Map<LocalDate, Integer> counts = new LinkedHashMap<>();
        long moneySpent = 0, deposits = 0;
        int completed = 0;
        for (Entry entry : entries) {
            if (entry.day == null || !YearMonth.from(entry.day).equals(month)) continue;
            thisMonth.add(entry);
            counts.merge(entry.day, 1, Integer::sum);
            if (entry.kind.equals(EXPENSE)) moneySpent += entry.record.optLong("amount");
            else if (entry.kind.equals(DEPOSIT)) deposits += entry.record.optLong("amount");
            else completed++;
        }

        LinearLayout weekdayLabels = activity.row();
        for (String weekday : WEEK) {
            TextView label = activity.txt(weekday, 11, GRAY, true);
            label.setGravity(Gravity.CENTER);
            label.setMinHeight(activity.dp(24));
            weekdayLabels.addView(label, activity.fill());
        }
        parent.addView(weekdayLabels, MATCH, WRAP);
        int firstColumn = month.atDay(1).getDayOfWeek().getValue() % WEEK.length;
        int finalCell = firstColumn + month.lengthOfMonth();
        for (int cell = 0; cell < finalCell; cell += WEEK.length) {
            LinearLayout row = activity.row();
            for (int col = 0; col < WEEK.length; col++) {
                int dayOfMonth = cell + col - firstColumn + 1;
                if (dayOfMonth < 1 || dayOfMonth > month.lengthOfMonth()) {
                    row.addView(new android.widget.Space(activity), activity.fill());
                    continue;
                }
                LocalDate date = month.atDay(dayOfMonth);
                row.addView(dayCell(date, counts.getOrDefault(date, 0)), activity.fill());
            }
            parent.addView(row, MATCH, WRAP);
        }
        activity.gap(parent, 10);
        LinearLayout totals = activity.row();
        totals.setBackground(activity.bg(LIGHT, 10));
        activity.pad(totals, 8, 9);
        addFigure(totals, "이달 지출", won(moneySpent));
        activity.gap(totals, 4);
        addFigure(totals, "이달 예치금", won(deposits));
        activity.gap(totals, 4);
        addFigure(totals, "정산 완료", completed + "건");
        parent.addView(totals, MATCH, WRAP);

        activity.gap(parent, 6);
        if (selectedDay != null) {
            selectedDetails = activity.section(parent, selectedDay.format(DAY) + " 내역", "월 전체", () -> { selectedDay = null; render(); });
            thisMonth.removeIf(entry -> !selectedDay.equals(entry.day));
        }
        dateRows(parent, thisMonth, selectedDay == null ? "이달의 정산 기록이 없어요." : "선택한 날의 정산 기록이 없어요.", selectedDay == null);
        if (entries.stream().anyMatch(entry -> entry.day == null)) {
            activity.gap(parent, 8);
            parent.addView(activity.txt("날짜를 확인할 수 없는 기록은 목록에서 볼 수 있어요.", 12, GRAY, false));
        }
    }

    private TextView monthButton(String arrow, String description, int offset) {
        TextView button = activity.link(arrow, INK, () -> {
            month = month.plusMonths(offset);
            selectedDay = null;
            render();
        });
        button.setTextSize(22);
        button.setMinWidth(activity.dp(44));
        button.setContentDescription(description);
        return button;
    }

    private TextView dayCell(LocalDate date, int count) {
        boolean selected = date.equals(selectedDay);
        String text = Integer.toString(date.getDayOfMonth());
        TextView button = activity.txt(count > 0 ? text + "\n•" : text, 13, selected ? WHITE : count > 0 ? RED : INK, true);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(activity.dp(44));
        button.setSelected(selected);
        if (selected || count > 0) button.setBackground(activity.bg(selected ? INK : BLUSH, 9));
        button.setContentDescription(date + (count > 0 ? " 기록 " + count + "건" : " 기록 없음"));
        activity.tappable(button, () -> {
            selectedDay = selected ? null : date;
            revealSelectedDay = !selected;
            render();
        });
        return button;
    }

    private void dateRows(LinearLayout parent, List<Entry> entries, String emptyMessage, boolean showDates) {
        if (entries.isEmpty()) {
            TextView text = activity.txt(emptyMessage, 13, GRAY, false);
            text.setBackground(activity.bg(LIGHT, 10));
            activity.pad(text, 12, 12);
            parent.addView(text, MATCH, WRAP);
            return;
        }
        String previousDate = "";
        for (Entry entry : entries) {
            String dateKey = entry.day == null ? "undated" : entry.day.toString();
            if (showDates && !dateKey.equals(previousDate)) {
                TextView date = activity.txt(entry.day == null ? "날짜 미기록" : entry.day.format(DAY), 13, GRAY, true);
                activity.pad(date, 0, 9);
                parent.addView(date, MATCH, WRAP);
                previousDate = dateKey;
            }
            renderEntry(parent, entry);
            activity.line(parent);
        }
    }

    private void renderEntry(LinearLayout parent, Entry entry) {
        JSONObject record = entry.record;
        boolean deposit = entry.kind.equals(DEPOSIT);
        boolean completed = entry.kind.equals("completed");
        LinearLayout row = activity.row();
        activity.pad(row, 0, 9);
        row.setMinimumHeight(activity.dp(52));
        LinearLayout details = activity.col();
        details.addView(activity.limit(activity.txt(deposit ? "예치금 입금" : record.optString("title"), 15, INK, true), 2));
        activity.gap(details, 4);
        String payer = record.optString("payerName", "참여자");
        String note = deposit ? payer + " 입금" : completed ? "정산 완료 · " + payer + " 결제"
            : record.optString("category", "기타") + " · " + payer + " 결제 · " + record.optInt("people", 1) + "명"
                + (record.optBoolean("paid") ? " · 완료" : " · 미완료");
        details.addView(activity.txt(note, 12, completed ? TEAL : GRAY, false));
        row.addView(details, activity.fill());
        activity.gap(row, 8);
        long amount = record.optLong("amount");
        if (completed) row.addView(activity.badge("완료", TEAL, LIGHT));
        else row.addView(activity.txt(won(amount), 14, INK, true));
        activity.tappable(row, () -> recordDetails(deposit ? DEPOSIT : EXPENSE, record));
        parent.addView(row, MATCH, WRAP);
    }

    private void recordDetails(String kind, JSONObject record) {
        boolean deposit = kind.equals(DEPOSIT);
        String rawDate = record.optString("date");
        String message = "날짜 " + (day(rawDate) == null ? "미기록" : rawDate) + "\n"
            + (deposit ? "납부자 " : "결제자 ") + record.optString("payerName", "참여자") + "\n"
            + "금액 " + won(record.optLong("amount"));
        if (!deposit) {
            int people = Math.max(1, record.optInt("people", 1));
            long amount = record.optLong("amount"), share = amount / people, remainder = amount % people;
            message += "\n분류 " + record.optString("category", "기타") + "\n" + people + "명 기준 "
                + (remainder == 0 ? "1인당 " + won(share)
                    : (people - remainder) + "명 " + won(share) + " · " + remainder + "명 " + won(share + 1));
            String paidAt = record.optString("paidAt");
            if (record.optBoolean("paid")) message += "\n정산 완료" + (day(paidAt) != null ? " · " + paidAt : " · 날짜 미기록");
        }
        String recordTitle = deposit ? "예치금 입금" : record.optString("title");
        LinearLayout body = dialogBody();
        TextView summary = activity.txt(message, 15, INK, false);
        activity.pad(summary, 0, 6);
        body.addView(summary, MATCH, WRAP);
        activity.gap(body, 7);
        ScrollView content = new ScrollView(activity);
        content.addView(body, MATCH, WRAP);
        AlertDialog details = new AlertDialog.Builder(activity).setTitle(recordTitle).setView(content)
            .setNegativeButton("닫기", null).create();
        boolean paid = record.optBoolean("paid");
        if (!deposit) {
            body.addView(activity.btn(paid ? "완료 취소" : "정산 완료 표시", !paid, () -> {
                details.dismiss();
                changeCompletion(record);
            }), MATCH, WRAP);
            activity.gap(body, 7);
        }
        LinearLayout actions = activity.row();
        if (!paid) {
            actions.addView(activity.btn("수정", false, () -> {
                details.dismiss();
                editRecord(kind, record);
            }), activity.fill());
            activity.gap(actions, 7);
        }
        actions.addView(activity.btn("삭제", false, () -> {
            details.dismiss();
            deleteRecord(kind, record);
        }), activity.fill());
        body.addView(actions, MATCH, WRAP);
        details.show();
    }

    private void changeCompletion(JSONObject record) {
        boolean paid = record.optBoolean("paid");
        new AlertDialog.Builder(activity)
            .setTitle(paid ? "정산 완료를 취소할까요?" : "정산을 완료할까요?")
            .setMessage(paid ? "내역은 유지되고 정산 상태가 미완료로 표시돼요." : "참여자 간 정산이 끝났다면 완료일을 기록할 수 있어요.")
            .setNegativeButton("닫기", null)
            .setPositiveButton(paid ? "완료 취소" : "완료일 선택", (dialog, which) -> {
                if (paid) saveCompletion(record, null);
                else pickDay(MainActivity.today(), date -> saveCompletion(record, date));
            }).show();
    }

    private void saveCompletion(JSONObject record, LocalDate date) {
        LocalDate recordedDay = day(record.optString("date"));
        if (date != null && (date.isAfter(MainActivity.today()) || recordedDay != null && date.isBefore(recordedDay))) {
            activity.toast("완료일은 지출일과 오늘 사이로 선택해 주세요.");
            return;
        }
        put(record, "paid", date != null);
        if (date == null) record.remove("paidAt");
        else put(record, "paidAt", date.toString());
        persist(ledger());
        if (date != null) {
            month = YearMonth.from(date);
            if (calendar) selectedDay = date;
        }
        render();
    }

    private void deleteRecord(String kind, JSONObject record) {
        new AlertDialog.Builder(activity).setTitle(kind.equals(DEPOSIT) ? "예치금 기록을 삭제할까요?" : "지출 기록을 삭제할까요?")
            .setNegativeButton("취소", null).setPositiveButton("삭제", (dialog, position) -> {
                JSONObject ledger = ledger();
                JSONArray original = records(ledger, kind);
                for (int i = 0; i < original.length(); i++) {
                    JSONObject candidate = original.optJSONObject(i);
                    if (candidate != null && record.optString("id").equals(candidate.optString("id"))) {
                        original.remove(i);
                        break;
                    }
                }
                persist(ledger);
                render();
            }).show();
    }

    private void editRecord(String kind, JSONObject current) {
        boolean deposit = kind.equals(DEPOSIT);
        JSONObject item = current == null ? new JSONObject() : current;
        LinearLayout body = dialogBody();
        EditText name = activity.input("예: 저녁 식사", item.optString("title"), 80);
        EditText amount = number("금액 (원)", item.has("amount") ? String.valueOf(item.optLong("amount")) : "", 12);
        EditText people = number("나눌 인원", String.valueOf(item.optInt("people", defaultCount)), 3);
        String[] category = {item.optString("category", "일반 식사")};
        LocalDate existingDate = day(item.optString("date"));
        LocalDate[] date = {existingDate != null ? existingDate : selectedDay != null ? selectedDay : MainActivity.today()};
        Map<String, String> payers = payerNames();
        String initialPayer = item.optString("payerId", payers.containsKey(activity.uid) ? activity.uid : payers.keySet().iterator().next());
        payers.putIfAbsent(initialPayer, item.optString("payerName", "기존 참여자"));
        String[] payer = {initialPayer};

        if (!deposit) {
            field(body, "지출 이름", name);
            LinearLayout categoryChoice = activity.row();
            TextView select = activity.btn(category[0], false, () -> new AlertDialog.Builder(activity).setTitle("지출 분류")
                .setItems(CATEGORIES, (dialog, index) -> {
                    category[0] = CATEGORIES[index];
                    ((TextView) categoryChoice.getChildAt(0)).setText(category[0]);
                }).show());
            categoryChoice.addView(select, MATCH, WRAP);
            field(body, "분류", categoryChoice);
        }
        field(body, deposit ? "입금액 (원)" : "지출액 (원)", amount);
        if (!deposit) field(body, "나눌 인원", people);
        LinearLayout dateChoice = activity.row();
        TextView dateButton = activity.btn(date[0].toString(), false, () -> pickDay(date[0], picked -> {
            date[0] = picked;
            ((TextView) dateChoice.getChildAt(0)).setText(picked.toString());
        }));
        dateChoice.addView(dateButton, MATCH, WRAP);
        field(body, deposit ? "입금일" : "지출일", dateChoice);
        LinearLayout payerChoice = activity.row();
        TextView payerButton = activity.btn(payers.get(payer[0]), false, () -> {
            List<String> ids = new ArrayList<>(payers.keySet());
            new AlertDialog.Builder(activity).setTitle(deposit ? "납부자" : "결제자").setItems(payers.values().toArray(new String[0]), (dialog, index) -> {
                payer[0] = ids.get(index);
                ((TextView) payerChoice.getChildAt(0)).setText(payers.get(payer[0]));
            }).show();
        });
        payerChoice.addView(payerButton, MATCH, WRAP);
        field(body, deposit ? "납부자" : "결제자", payerChoice);
        AlertDialog edit = editor(deposit ? "예치금 기록" : current == null ? "지출 추가" : "지출 수정", body);
        edit.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(view -> {
            String enteredTitle = name.getText().toString().trim();
            if (!deposit && enteredTitle.isEmpty()) { name.setError("지출 이름을 입력해 주세요."); return; }
            long enteredAmount = readAmount(amount, MAX_WON);
            if (enteredAmount <= 0) { amount.setError("1원 이상 입력해 주세요."); return; }
            int count = deposit ? 1 : parseCount(people);
            if (count == 0) return;
            if (date[0].isAfter(MainActivity.today())) { activity.toast("오늘까지의 지출이나 입금일을 선택해 주세요."); return; }
            LocalDate paidAt = day(item.optString("paidAt"));
            if (item.optBoolean("paid") && (paidAt == null || date[0].isAfter(paidAt))) {
                activity.toast("정산 완료를 취소한 다음 지출일을 바꿔 주세요.");
                return;
            }
            JSONObject ledger = ledger();
            put(item, "date", date[0].toString());
            put(item, "amount", enteredAmount);
            put(item, "payerId", payer[0]);
            put(item, "payerName", payers.get(payer[0]));
            if (!deposit) {
                put(item, "title", enteredTitle);
                put(item, "category", category[0]);
                put(item, "people", count);
            }
            if (current == null) {
                put(item, "id", UUID.randomUUID().toString());
                JSONArray items = records(ledger, kind);
                items.put(item);
                put(ledger, kind, items);
            }
            persist(ledger);
            edit.dismiss();
            month = YearMonth.from(date[0]);
            if (calendar) selectedDay = date[0];
            render();
        });
    }

    private Map<String, String> payerNames() {
        Map<String, String> result = new LinkedHashMap<>();
        JSONObject appointment = scope.startsWith("activity:") ? activity.find("activities", scope.substring("activity:".length())) : null;
        String groupId = appointment != null ? appointment.optString("groupId")
            : scope.startsWith("group:") ? scope.substring("group:".length()) : "";
        JSONObject group = activity.find("groups", groupId);
        if (appointment != null) {
            JSONObject attendees = obj(appointment, "participants");
            for (Iterator<String> keys = attendees.keys(); keys.hasNext();) {
                String id = keys.next();
                if ("JOINED".equals(attendees.optString(id))) addPayer(result, id);
            }
        }
        if (result.isEmpty() && group != null) {
            JSONArray members = group.optJSONArray("memberIds");
            if (members != null) for (int i = 0; i < members.length(); i++) addPayer(result, members.optString(i));
        }
        if (result.isEmpty()) addPayer(result, activity.uid);
        if (result.isEmpty()) result.put("other", "참여자");
        return result;
    }

    private void addPayer(Map<String, String> result, String id) {
        if (id == null || id.isEmpty()) return;
        JSONObject member = activity.find("members", id);
        String label = member == null ? "참여자" : member.optString("name", "참여자");
        if (id.equals(activity.uid)) label = activity.state.optString("viewerName", label) + " (나)";
        result.put(id, label);
    }

    private LinearLayout dialogBody() {
        LinearLayout body = activity.col();
        activity.pad(body, 18, 8);
        body.setFocusableInTouchMode(true);
        return body;
    }

    private void field(LinearLayout body, String label, android.view.View field) {
        body.addView(activity.txt(label, 13, INK, true));
        if (field instanceof EditText) field.setContentDescription(label);
        activity.gap(body, 5);
        body.addView(field, MATCH, WRAP);
        activity.gap(body, 10);
    }

    private AlertDialog editor(String title, LinearLayout body) {
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body, MATCH, WRAP);
        body.requestFocus();
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle(title).setView(scroll)
            .setNegativeButton("취소", null).setPositiveButton("저장", null).create();
        Window window = dialog.getWindow();
        if (window != null) window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
            | WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        dialog.show();
        return dialog;
    }

    private EditText number(String hint, String value, int length) {
        EditText input = activity.input(hint, value, length);
        input.setInputType(InputType.TYPE_CLASS_NUMBER);
        return input;
    }

    private static long readAmount(EditText value, long maximum) {
        try {
            long amount = Long.parseLong(value.getText().toString().trim());
            if (amount >= 0 && amount <= maximum) return amount;
        } catch (NumberFormatException invalid) { /* show field error below */ }
        value.setError("원 단위 금액을 확인해 주세요.");
        return -1;
    }

    private static int parseCount(EditText value) {
        try {
            int count = Integer.parseInt(value.getText().toString().trim());
            if (count >= 1 && count <= MAX_PEOPLE) return count;
        } catch (NumberFormatException invalid) { /* show field error below */ }
        value.setError("1~" + MAX_PEOPLE + "명 사이로 입력해 주세요.");
        return 0;
    }

    private void pickDay(LocalDate initial, java.util.function.Consumer<LocalDate> onPick) {
        new DatePickerDialog(activity, (view, y, m, d) -> onPick.accept(LocalDate.of(y, m + 1, d)),
            initial.getYear(), initial.getMonthValue() - 1, initial.getDayOfMonth()).show();
    }
}
