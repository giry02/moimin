package kr.moimin.android;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.graphics.drawable.InsetDrawable;
import android.text.InputType;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.style.ForegroundColorSpan;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Space;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.NumberFormat;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import static kr.moimin.android.NativeUi.*;

final class SharedMeetingLedger {
    interface Change { void submit(JSONObject action, Runnable saved); }
    interface Attach { void select(boolean camera, Consumer<String> callback); }
    interface Editor { AlertDialog open(String title, String submit, LinearLayout fields, Consumer<AlertDialog> save); }
    interface HistoryLoader { void load(String month, Consumer<JSONObject> ready, Runnable failed); }

    static final class HistoryState {
        YearMonth month = YearMonth.from(MainActivity.today());
        LocalDate selected;
        boolean calendar;
        YearMonth cachedMonth;
        JSONObject cachedHistory;
        boolean cachedFailed;
    }

    private static final String POT = "__settlement_pot__";
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("yyyy년 M월", Locale.KOREAN);
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("M월 d일 (E)", Locale.KOREAN);
    private static final String[] WEEK = {"일", "월", "화", "수", "목", "금", "토"};
    private final MainActivity app;
    private final JSONObject ledger;
    private final JSONArray members;
    private final Change change;
    private final Attach attach;
    private final Editor editor;
    private final Consumer<JSONObject> preview;
    private final boolean canEdit;
    private final JSONObject summary;
    private final JSONObject finalBatch;
    private final JSONObject budgetEvidence;
    private final HistoryState historyState;
    private final HistoryLoader historyLoader;
    private final String activityId;
    private final Consumer<String> openActivity;
    private LinearLayout historyPanel;
    private JSONObject monthHistory;
    private YearMonth loadedMonth;
    private YearMonth requestedMonth;
    private boolean historyFailed;

    SharedMeetingLedger(MainActivity app, JSONObject snapshot, Change change, Attach attach, Editor editor,
                        Consumer<JSONObject> preview, HistoryState historyState, HistoryLoader historyLoader,
                        String activityId, Consumer<String> openActivity) {
        this.app = app;
        this.ledger = MainActivity.obj(snapshot, "ledger");
        this.members = ledger.optJSONArray("members");
        this.summary = MainActivity.obj(snapshot, "summary");
        this.finalBatch = ledger.optJSONObject("final");
        this.budgetEvidence = snapshot.optJSONObject("budgetEvidence");
        this.canEdit = snapshot.optBoolean("canEdit");
        this.change = change;
        this.attach = attach;
        this.editor = editor;
        this.preview = preview;
        this.historyState = historyState;
        this.historyLoader = historyLoader;
        this.activityId = activityId;
        this.openActivity = openActivity;
        if (historyState.month.equals(historyState.cachedMonth)) {
            loadedMonth = historyState.cachedMonth;
            monthHistory = historyState.cachedHistory;
            historyFailed = historyState.cachedFailed;
        }
    }

    void show(LinearLayout page) {
        boolean open = canEdit && finalBatch == null;
        overview(page, open);
        if (open) {
            addPair(page, app.btn("지출 추가", true, () -> expense(null)),
                app.btn("입금 추가", false, () -> deposit(null)), 8);
            app.gap(page, 8);
        }
        TextView estimate = app.btn("AI 예상 예산", false, () -> estimate(open));
        app.withIcon(estimate, "sparkles", INK, 18);
        estimate.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        page.addView(estimate, MATCH, WRAP);
        app.gap(page, 20);
        app.line(page);
        historyPanel = app.col();
        page.addView(historyPanel, MATCH, WRAP);
        renderHistory();
        if (historyState.month.equals(loadedMonth)) loadHistory();
        app.line(page);
        app.gap(page, 16);
        page.addView(app.txt(finalBatch == null ? "예상 정산" : "최종 정산", 18, INK, true), MATCH, WRAP);
        app.gap(page, 8);
        JSONArray transfers = (finalBatch == null ? summary : finalBatch).optJSONArray("transfers");
        if (transfers == null || transfers.length() == 0) label(page, "주고받을 금액이 없어요.");
        for (JSONObject item : MainActivity.rows(transfers)) {
            String instruction = name(item.optString("fromId")) + " → " + name(item.optString("toId"));
            LinearLayout line = app.row();
            app.pad(line, 0, 8);
            TextView amount = amountLabel(item.optLong("amount"), 15, INK);
            boolean inline = textWidth(amount) < pageWidth() / 2;
            line.addView(app.txt(instruction, 14, INK, false), app.fill());
            if (inline) {
                app.gap(line, 8);
                line.addView(amount, WRAP, WRAP);
            }
            page.addView(line, MATCH, WRAP);
            if (!inline) {
                amount.setGravity(Gravity.END);
                page.addView(amount, MATCH, WRAP);
                app.gap(page, 8);
            }
            if (finalBatch != null && canEdit) {
                boolean paid = item.optBoolean("paid");
                page.addView(app.btn(paid ? "완료 표시 취소" : "송금 완료로 표시", false, () -> change.submit(
                    json("type", "transfer-paid", "id", item.optString("id"), "paid", !paid), () -> {})), MATCH, WRAP);
            } else if (item.optBoolean("paid")) label(page, "처리 완료");
        }
        if (canEdit) {
            app.gap(page, 8);
            String title = finalBatch == null ? "최종 정산 확정" : "정산 다시 열기";
            page.addView(app.btn(title, true, () -> NativeDialogs.builder(app).setTitle(title)
                .setNegativeButton("취소", null).setPositiveButton("확인", (dialog, which) -> change.submit(
                    json("type", finalBatch == null ? "finalize" : "reopen"), () -> {})).show()), MATCH, WRAP);
        }
    }

    private void overview(LinearLayout page, boolean open) {
        app.gap(page, 12);
        LinearLayout card = app.col();
        card.setBackground(app.border(WHITE, 14));
        app.pad(card, 16, 12);
        LinearLayout head = app.row();
        LinearLayout budget = app.col();
        budget.addView(app.txt(activityId.isEmpty() ? "모임 단위 정산" : "약속 단위 정산", 12, GRAY, true), MATCH, WRAP);
        app.gap(budget, 4);
        budget.addView(app.txt("전체 예산", 13, GRAY, true), MATCH, WRAP);
        head.addView(budget, app.fill());
        if (open) head.addView(app.link("예산 설정", INK, this::settings), WRAP, WRAP);
        card.addView(head, MATCH, WRAP);
        app.gap(card, 4);
        card.addView(amountLabel(ledger.optLong("budget"), 24, INK), MATCH, WRAP);
        app.gap(card, 12);
        figureRow(card, "지출 합계", summary.optLong("spent"), "예산 잔액", summary.optLong("budgetRemaining"));
        app.gap(card, 8);
        app.line(card);
        app.gap(card, 8);
        figureRow(card, "예치금 합계", summary.optLong("depositTotal"), "공동금 잔액", summary.optLong("potBalance"));
        page.addView(card, MATCH, WRAP);
        app.gap(page, 12);
    }

    private int pageWidth() {
        return app.dp(Math.min(460, app.getResources().getConfiguration().screenWidthDp) - 32);
    }

    private float textWidth(TextView text) {
        return text.getPaint().measureText(text.getText().toString());
    }

    private TextView amountLabel(long amount, int size, int color) {
        TextView text = app.txt(won(amount), size, color, true);
        text.setFontFeatureSettings("tnum");
        text.setMaxLines(1);
        text.setAutoSizeTextTypeUniformWithConfiguration(12, size, 1, TypedValue.COMPLEX_UNIT_SP);
        return text;
    }

    // Keep equal columns when they fit, including inside a narrower receipt dialog.
    private void addPair(LinearLayout host, View first, View second, int gap) {
        int spacing = app.dp(gap);
        first.measure(0, 0);
        second.measure(0, 0);
        int required = Math.max(first.getMeasuredWidth(), second.getMeasuredWidth()) * 2 + spacing;
        LinearLayout pair = new LinearLayout(app) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                boolean stack = required > MeasureSpec.getSize(widthSpec);
                setOrientation(stack ? VERTICAL : HORIZONTAL);
                for (int i = 0; i < 2; i++) {
                    LayoutParams params = (LayoutParams) getChildAt(i).getLayoutParams();
                    params.width = stack ? MATCH : 0;
                    params.weight = stack ? 0 : 1;
                    params.setMarginStart(i == 1 && !stack ? spacing : 0);
                    params.topMargin = i == 1 && stack ? spacing : 0;
                }
                super.onMeasure(widthSpec, heightSpec);
            }
        };
        pair.setBaselineAligned(false);
        pair.addView(first, WRAP, WRAP);
        pair.addView(second, WRAP, WRAP);
        host.addView(pair, MATCH, WRAP);
    }

    private void figureRow(LinearLayout host, String first, long firstValue, String second, long secondValue) {
        addPair(host, figure(first, firstValue), figure(second, secondValue), 12);
    }

    private LinearLayout figure(String title, long amount) {
        LinearLayout col = app.col();
        col.addView(app.txt(title, 12, GRAY, false), MATCH, WRAP);
        app.gap(col, 4);
        col.addView(amountLabel(amount, 15, amount < 0 ? RED : INK), MATCH, WRAP);
        return col;
    }

    private void estimate(boolean open) {
        new NativeBudget(app).show(Math.max(1, activeMembers().size()), ledger.optJSONArray("expenses"), budgetEvidence,
            open ? amount -> NativeDialogs.builder(app).setTitle("예상 예산 적용")
                .setMessage("전체 예산 " + won(amount) + "을 이 정산에 적용할까요? 1인 예치금 기준은 예산 설정에서 따로 조정할 수 있어요.")
                .setNegativeButton("취소", null)
                .setPositiveButton("적용", (dialog, which) -> change.submit(json("type", "settings", "budget", amount,
                    "depositTarget", ledger.optLong("depositTarget")), () -> app.toast("예상 예산을 저장했어요."))).show() : null);
    }

    private void renderHistory() {
        historyPanel.removeAllViews();
        app.gap(historyPanel, 16);
        historyPanel.addView(app.txt("정산 기록", 18, INK, true), MATCH, WRAP);
        app.gap(historyPanel, 8);
        LinearLayout modes = app.row();
        modes.addView(historyMode("목록", !historyState.calendar, () -> setCalendar(false)), app.fill());
        app.gap(modes, 8);
        modes.addView(historyMode("달력", historyState.calendar, () -> setCalendar(true)), app.fill());
        historyPanel.addView(modes, MATCH, WRAP);
        app.gap(historyPanel, 8);
        LinearLayout navigation = app.row();
        navigation.addView(app.action("arrowleft", "이전 달", () -> changeMonth(-1)));
        TextView monthLabel = app.txt(historyState.month.format(MONTH), 16, INK, true);
        monthLabel.setGravity(Gravity.CENTER);
        navigation.addView(monthLabel, app.fill());
        navigation.addView(app.action("arrowright", "다음 달", () -> changeMonth(1)));
        historyPanel.addView(navigation, MATCH, WRAP);
        app.gap(historyPanel, 8);

        if (!historyState.month.equals(loadedMonth)) {
            historyPanel.addView(loadingRow(app, "월별 정산을 불러오는 중…"), MATCH, WRAP);
            loadHistory();
            return;
        }

        if (historyFailed) {
            label(historyPanel, "월별 조회를 다시 시도해 주세요. 현재 정산에서 확인한 기록을 표시하고 있어요.");
            historyPanel.addView(app.link("다시 조회", INK, () -> {
                loadedMonth = null;
                requestedMonth = null;
                renderHistory();
            }), MATCH, WRAP);
        }

        List<JSONObject> entries = MainActivity.rows(monthHistory.optJSONArray("entries"));
        entries.sort(Comparator.comparing((JSONObject item) -> item.optString("date")).reversed()
            .thenComparing(item -> item.optString("title")));
        renderMonthSummary(entries);
        if (historyState.calendar) renderCalendar(entries);
        List<JSONObject> visibleEntries = new ArrayList<>(entries);
        if (historyState.selected != null) {
            app.section(historyPanel, historyState.selected.format(DATE) + " 내역", "월 전체", () -> {
                historyState.selected = null;
                renderHistory();
            });
            visibleEntries.removeIf(item -> !historyState.selected.toString().equals(item.optString("date")));
        }
        renderHistoryEntries(visibleEntries);
        app.gap(historyPanel, 16);
    }

    private TextView historyMode(String title, boolean selected, Runnable action) {
        TextView button=app.chip(title,selected,action);
        button.setMinHeight(app.dp(44));
        app.pad(button,8,8);
        button.setBackground(app.bg(selected ? INK : LIGHT,10));
        return button;
    }

    private void setCalendar(boolean calendar) {
        historyState.calendar = calendar;
        historyState.selected = null;
        renderHistory();
    }

    private void changeMonth(int offset) {
        YearMonth next = historyState.month.plusMonths(offset);
        if (next.getYear() < 1900 || next.getYear() > 2100) return;
        historyState.month = next;
        historyState.selected = null;
        renderHistory();
    }

    private void loadHistory() {
        YearMonth month = historyState.month;
        if (month.equals(requestedMonth)) return;
        requestedMonth = month;
        historyLoader.load(month.toString(), data -> {
            if (!month.equals(historyState.month) || !month.equals(requestedMonth) || !historyPanel.isAttachedToWindow()) return;
            boolean failed = data == null || data.optJSONArray("entries") == null;
            acceptHistory(month, failed ? localHistory(month) : data, failed);
        }, () -> {
            if (!month.equals(historyState.month) || !month.equals(requestedMonth) || !historyPanel.isAttachedToWindow()) return;
            acceptHistory(month, localHistory(month), true);
        });
    }

    void refreshHistory() {
        if (historyPanel != null && historyPanel.isAttachedToWindow()) loadHistory();
    }

    private void acceptHistory(YearMonth month, JSONObject data, boolean failed) {
        boolean unchanged = month.equals(loadedMonth) && historyFailed == failed
            && monthHistory != null && monthHistory.toString().equals(data.toString());
        requestedMonth = null;
        loadedMonth = historyState.cachedMonth = month;
        monthHistory = historyState.cachedHistory = data;
        historyFailed = historyState.cachedFailed = failed;
        if (!unchanged) renderHistory();
    }

    private void renderMonthSummary(List<JSONObject> entries) {
        long spent = 0, deposit = 0, paidAmount = 0;
        int batches = 0, paidCount = 0;
        for (JSONObject item : entries) {
            spent += item.optLong("spent");
            deposit += item.optLong("depositTotal");
            for (JSONObject batch : MainActivity.rows(item.optJSONArray("batches"))) {
                batches++;
                paidCount += batch.optInt("paidCount");
                paidAmount += batch.optLong("paidAmount");
            }
        }
        LinearLayout card = app.col();
        card.setBackground(app.bg(LIGHT, 10));
        app.pad(card, 12, 12);
        card.addView(app.txt(activityId.isEmpty() ? "이달 모임·약속 기록 합산" : "이 약속의 월별 기록", 12, GRAY, true), MATCH, WRAP);
        app.gap(card, 8);
        figureRow(card, "이달 지출", spent, "이달 예치금", deposit);
        app.gap(card, 8);
        card.addView(app.txt("정산 확정 " + batches + "건 · 송금 완료 " + paidCount + "건", 12, GRAY, false), MATCH, WRAP);
        app.gap(card, 4);
        card.addView(app.txt("완료 금액 " + won(paidAmount), 13, INK, true), MATCH, WRAP);
        historyPanel.addView(card, MATCH, WRAP);
        app.gap(historyPanel, 8);
    }

    private void renderCalendar(List<JSONObject> entries) {
        Map<LocalDate, int[]> days = new LinkedHashMap<>();
        for (JSONObject entry : entries) {
            LocalDate day = dateValue(entry.optString("date"));
            if (day == null) continue;
            int[] counts = days.computeIfAbsent(day, unused -> new int[3]);
            counts[0] += MainActivity.rows(entry.optJSONArray("expenses")).size();
            counts[1] += MainActivity.rows(entry.optJSONArray("deposits")).size();
            counts[2] += MainActivity.rows(entry.optJSONArray("batches")).size();
        }
        LinearLayout weekdays = app.row();
        for (String day : WEEK) {
            TextView text = app.txt(day, 11, GRAY, true);
            text.setGravity(Gravity.CENTER);
            text.setMinHeight(app.dp(24));
            weekdays.addView(text, app.fill());
        }
        historyPanel.addView(weekdays, MATCH, WRAP);
        int first = historyState.month.atDay(1).getDayOfWeek().getValue() % 7;
        int last = first + historyState.month.lengthOfMonth();
        for (int index = 0; index < last; index += 7) {
            LinearLayout week = app.row();
            for (int column = 0; column < 7; column++) {
                int number = index + column - first + 1;
                if (number < 1 || number > historyState.month.lengthOfMonth()) {
                    week.addView(new Space(app), app.fill());
                    continue;
                }
                LocalDate day = historyState.month.atDay(number);
                week.addView(dayCell(day, days.getOrDefault(day, new int[3])), app.fill());
            }
            historyPanel.addView(week, MATCH, WRAP);
        }
        TextView legend = app.txt("● 지출   ● 예치금   ● 확정", 12, GRAY, false);
        SpannableString style = new SpannableString(legend.getText());
        int from = 0;
        for (int color : new int[]{RED, TEAL, INK}) {
            int start = style.toString().indexOf("●", from);
            style.setSpan(new ForegroundColorSpan(color), start, start + 1, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
            from = start + 1;
        }
        legend.setText(style);
        app.pad(legend, 0, 8);
        historyPanel.addView(legend, MATCH, WRAP);
    }

    private TextView dayCell(LocalDate day, int[] counts) {
        boolean chosen = day.equals(historyState.selected);
        int total = counts[0] + counts[1] + counts[2];
        String text = day.getDayOfMonth() + "\n";
        for (int value : counts) if (value > 0) text += "●";
        TextView cell = app.txt(text, 12, chosen ? WHITE : INK, true);
        cell.setGravity(Gravity.CENTER);
        cell.setMinHeight(app.dp(44));
        cell.setSelected(chosen);
        if (chosen) cell.setBackground(new InsetDrawable(app.bg(INK,8),app.dp(2)));
        else if (total > 0) cell.setBackground(new InsetDrawable(app.bg(LIGHT,8),app.dp(2)));
        if (!chosen && total > 0) {
            SpannableString colored = new SpannableString(text);
            int start = text.indexOf('\n') + 1;
            int[] colors = {RED, TEAL, INK};
            for (int i = 0; i < counts.length; i++) {
                if (counts[i] > 0) {
                    colored.setSpan(new ForegroundColorSpan(colors[i]), start, start + 1, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                    start++;
                }
            }
            cell.setText(colored);
        }
        cell.setContentDescription(day + " 지출 " + counts[0] + "건 예치금 " + counts[1] + "건 정산 확정 " + counts[2] + "건");
        app.tappable(cell, () -> {
            historyState.selected = chosen ? null : day;
            renderHistory();
        });
        return cell;
    }

    private void renderHistoryEntries(List<JSONObject> entries) {
        if (entries.isEmpty()) {
            label(historyPanel, historyState.selected == null ? "이달의 정산 기록이 없어요." : "이날의 정산 기록이 없어요.");
            return;
        }
        String previousDate = "";
        for (JSONObject entry : entries) {
            String date = entry.optString("date"), event = entry.optString("activityId");
            if (historyState.selected == null && !previousDate.equals(date)) {
                LocalDate day = dateValue(date);
                TextView heading = app.txt(day == null ? date : day.format(DATE), 13, GRAY, true);
                app.pad(heading, 0, 8);
                historyPanel.addView(heading, MATCH, WRAP);
                previousDate = date;
            }
            boolean current = activityId.equals(event);
            LinearLayout entryHeader = app.row();
            entryHeader.addView(app.txt(entry.optString("title", "현재 정산"), 14, INK, true), app.fill());
            if (!current) entryHeader.addView(app.link("정산 열기", INK, () -> openActivity.accept(event)), WRAP, WRAP);
            historyPanel.addView(entryHeader, MATCH, WRAP);
            for (JSONObject item : MainActivity.rows(entry.optJSONArray("expenses"))) {
                JSONObject record = current ? findRecord("expenses", item.optString("id")) : null;
                Runnable details = record == null
                    ? () -> historyRecordDetails("지출 상세", item.optString("title"), item, "결제자 " + item.optString("payerName", "참여자")
                        + " · " + item.optInt("participantCount") + "명", current ? null : () -> openActivity.accept(event))
                    : () -> recordActions("지출", record, record.optJSONObject("receipt"), canEdit && finalBatch == null, () -> expense(record));
                historyRow("지출", item.optString("title"), item.optLong("amount"),
                    item.optString("payerName", "참여자") + " 결제 · " + item.optInt("participantCount") + "명", RED, details);
            }
            for (JSONObject item : MainActivity.rows(entry.optJSONArray("deposits"))) {
                JSONObject record = current ? findRecord("deposits", item.optString("id")) : null;
                String payer = item.optString("memberName", "참여자");
                Runnable details = record == null
                    ? () -> historyRecordDetails("입금 상세", "예치금 입금", item, payer, current ? null : () -> openActivity.accept(event))
                    : () -> recordActions("입금", record, null, canEdit && finalBatch == null, () -> deposit(record));
                historyRow("예치금", payer, item.optLong("amount"), "예치금 입금", TEAL, details);
            }
            for (JSONObject batch : MainActivity.rows(entry.optJSONArray("batches"))) {
                historyRow("정산", "정산 확정", batch.optLong("total"),
                    "송금 완료 " + batch.optInt("paidCount") + "/" + batch.optInt("transferCount") + "건",
                    INK, () -> batchDetails(batch));
            }
            app.gap(historyPanel, 8);
        }
    }

    private JSONObject findRecord(String key, String id) {
        for (JSONObject item : MainActivity.rows(ledger.optJSONArray(key))) if (id.equals(item.optString("id"))) return item;
        return null;
    }

    private void historyRow(String kind, String title, long amount, String detail, int color, Runnable action) {
        LinearLayout row = app.row();
        app.pad(row, 0, 12);
        TextView badge=app.badge(kind,color,LIGHT);
        app.pad(badge,4,4);
        row.addView(badge,app.dp(52),WRAP);
        app.gap(row, 8);
        LinearLayout text = app.col();
        text.addView(app.txt(title, 14, INK, true), MATCH, WRAP);
        app.gap(text, 4);
        text.addView(app.txt(detail, 12, GRAY, false), MATCH, WRAP);
        TextView money = amountLabel(amount, 15, INK);
        // Reserve space for the type, chevron, gutters and a readable title.
        boolean inline = textWidth(money) + app.dp(92 + 124) <= pageWidth();
        if(!inline){
            app.gap(text,4);
            text.addView(money,MATCH,WRAP);
        }
        row.addView(text, app.fill());
        if(inline){
            app.gap(row,8);
            row.addView(money,WRAP,WRAP);
        }
        app.gap(row,8);
        row.addView(app.icon("chevronright", 16, GRAY));
        app.tappable(row, action);
        historyPanel.addView(row, MATCH, WRAP);
        app.line(historyPanel);
    }

    private void historyRecordDetails(String heading, String title, JSONObject item, String detail, Runnable open) {
        AlertDialog.Builder builder = NativeDialogs.builder(app).setTitle(heading)
            .setMessage(title + "\n" + won(item.optLong("amount")) + "\n" + detail)
            .setNegativeButton("닫기", null);
        if (open != null) builder.setPositiveButton("정산 열기", (dialog, which) -> open.run());
        builder.show();
    }

    private void batchDetails(JSONObject batch) {
        LinearLayout fields = fields();
        LocalDate day = closedDate(batch.optString("closedAt"));
        label(fields, "확정일 " + (day == null ? "" : day.format(DATE)));
        label(fields, "송금 합계 " + won(batch.optLong("total")));
        label(fields, "완료 금액 " + won(batch.optLong("paidAmount")));
        for (JSONObject transfer : MainActivity.rows(batch.optJSONArray("transfers"))) {
            label(fields, transfer.optString("fromName", "참여자") + " → " + transfer.optString("toName", "참여자"));
            label(fields, won(transfer.optLong("amount")) + (transfer.optBoolean("paid") ? " · 송금 완료" : " · 확인 대기"));
            app.line(fields);
        }
        ScrollView scroll = new ScrollView(app);
        scroll.addView(fields, MATCH, WRAP);
        NativeDialogs.builder(app).setTitle("확정한 정산 상세").setView(scroll).setPositiveButton("닫기", null).show();
    }

    private JSONObject localHistory(YearMonth month) {
        Map<LocalDate, JSONObject> dates = new LinkedHashMap<>();
        for (JSONObject expense : MainActivity.rows(ledger.optJSONArray("expenses"))) {
            JSONObject entry = localDay(dates, month, dateValue(expense.optString("date")));
            if (entry == null) continue;
            JSONArray people = expense.optJSONArray("participantIds");
            entry.optJSONArray("expenses").put(json("id", expense.optString("id"), "title", expense.optString("title"),
                "amount", expense.optLong("amount"), "payerName", name(expense.optString("payerId")),
                "participantCount", people == null ? 0 : people.length()));
            MainActivity.put(entry, "spent", entry.optLong("spent") + expense.optLong("amount"));
        }
        for (JSONObject deposit : MainActivity.rows(ledger.optJSONArray("deposits"))) {
            JSONObject entry = localDay(dates, month, dateValue(deposit.optString("date")));
            if (entry == null) continue;
            entry.optJSONArray("deposits").put(json("id", deposit.optString("id"), "amount", deposit.optLong("amount"),
                "memberName", name(deposit.optString("memberId"))));
            MainActivity.put(entry, "depositTotal", entry.optLong("depositTotal") + deposit.optLong("amount"));
        }
        List<JSONObject> batches = MainActivity.rows(ledger.optJSONArray("history"));
        if (finalBatch != null) batches.add(finalBatch);
        for (JSONObject batch : batches) {
            JSONObject entry = localDay(dates, month, closedDate(batch.optString("closedAt")));
            if (entry == null) continue;
            long total = 0, paidAmount = 0;
            int paidCount = 0;
            JSONArray transfers = new JSONArray();
            for (JSONObject transfer : MainActivity.rows(batch.optJSONArray("transfers"))) {
                long amount = transfer.optLong("amount");
                boolean paid = transfer.optBoolean("paid");
                total += amount;
                if (paid) { paidCount++; paidAmount += amount; }
                transfers.put(json("fromName", name(transfer.optString("fromId")), "toName", name(transfer.optString("toId")),
                    "amount", amount, "paid", paid));
            }
            entry.optJSONArray("batches").put(json("closedAt", batch.optString("closedAt"), "total", total,
                "paidAmount", paidAmount, "paidCount", paidCount, "transferCount", transfers.length(), "transfers", transfers));
        }
        JSONArray entries = new JSONArray();
        dates.values().forEach(entries::put);
        return json("month", month.toString(), "entries", entries);
    }

    private JSONObject localDay(Map<LocalDate, JSONObject> days, YearMonth month, LocalDate day) {
        if (day == null || !YearMonth.from(day).equals(month)) return null;
        return days.computeIfAbsent(day, date -> json("date", date.toString(), "activityId", activityId,
            "title", "현재 정산", "spent", 0, "depositTotal", 0, "expenses", new JSONArray(),
            "deposits", new JSONArray(), "batches", new JSONArray()));
    }

    private static LocalDate dateValue(String value) {
        try { return LocalDate.parse(value); }
        catch (DateTimeException invalid) { return null; }
    }

    private static LocalDate closedDate(String value) {
        try { return Instant.parse(value).atZone(ZoneId.of("Asia/Seoul")).toLocalDate(); }
        catch (DateTimeException invalid) { return null; }
    }

    private void recordActions(String label, JSONObject item, JSONObject receipt, boolean open, Runnable edit) {
        LinearLayout detail = fields();
        boolean expense = "지출".equals(label);
        detail.addView(app.txt(expense ? item.optString("title") : "예치금 입금", 18, INK, true), MATCH, WRAP);
        app.gap(detail, 8);
        detail.addView(amountLabel(item.optLong("amount"), 23, INK), MATCH, WRAP);
        label(detail, "날짜 " + item.optString("date"));
        label(detail, (expense ? "결제자 " : "입금자 ") + name(item.optString(expense ? "payerId" : "memberId")));
        if (expense) {
            List<String> participants = new ArrayList<>();
            JSONArray ids = item.optJSONArray("participantIds");
            if (ids != null) for (int i = 0; i < ids.length(); i++) participants.add(name(ids.optString(i)));
            label(detail, "함께 나눈 사람 " + participants.size() + "명");
            if (!participants.isEmpty()) label(detail, String.join(", ", participants));
        }
        ScrollView scroll = new ScrollView(app);
        scroll.addView(detail, MATCH, WRAP);
        AlertDialog dialog = NativeDialogs.builder(app).setTitle(label + " 상세").setView(scroll).setPositiveButton("닫기", null).create();
        if (receipt != null) {
            detail.addView(app.btn("영수증 보기", false, () -> { dialog.dismiss(); preview.accept(receipt); }), MATCH, WRAP);
            app.gap(detail, 8);
        }
        if (open) {
            LinearLayout actions = app.row();
            actions.addView(app.btn("수정", false, () -> { dialog.dismiss(); edit.run(); }), app.fill());
            app.gap(actions, 8);
            actions.addView(app.btn("삭제", false, () -> {
                dialog.dismiss();
                NativeDialogs.builder(app).setTitle(label + " 내역 삭제").setNegativeButton("취소", null)
                .setPositiveButton("삭제", (confirmation, which) -> change.submit(json("type",
                    expense ? "delete-expense" : "delete-deposit", "id", item.optString("id")), () -> {})).show();
            }), app.fill());
            detail.addView(actions, MATCH, WRAP);
        }
        dialog.show();
    }

    private void settings() {
        LinearLayout fields = fields();
        EditText budget = money(fields, "전체 예산", ledger.optLong("budget"));
        EditText target = money(fields, "1인 예치금 기준", ledger.optLong("depositTarget"));
        editor.open("예산 설정", "저장", fields, dialog -> {
            Long total = amount(budget, true), each = amount(target, true);
            if (total != null && each != null) change.submit(json("type", "settings", "budget", total, "depositTarget", each), dialog::dismiss);
        });
    }

    private void expense(JSONObject previous) {
        List<JSONObject> people = activeMembers();
        if (people.isEmpty()) { app.toast("약속 참가자가 필요해요."); return; }
        JSONObject existing = previous == null ? new JSONObject() : previous;
        String id = existing.optString("id", UUID.randomUUID().toString());
        LinearLayout fields = fields();
        EditText title = field(fields, "지출 항목", existing.optString("title"), 120);
        EditText value = money(fields, "금액", existing.optLong("amount"));
        EditText date = date(fields, existing.optString("date", MainActivity.today().toString()));
        List<JSONObject> payers = new ArrayList<>(people);
        payers.add(json("id", POT, "name", "공동금"));
        String firstPayer = NativeAccount.current == null ? "" : NativeAccount.current.id;
        Spinner payer = person(fields, "결제자", payers, existing.optString("payerId", firstPayer));
        JSONObject[] receipt = {existing.optJSONObject("receipt")};
        JSONArray membersBefore = existing.optJSONArray("participantIds");
        boolean[] split = new boolean[people.size()];
        for (int i = 0; i < people.size(); i++) {
            split[i] = membersBefore == null;
            if (membersBefore != null) for (int j = 0; j < membersBefore.length(); j++)
                if (people.get(i).optString("id").equals(membersBefore.optString(j))) split[i] = true;
        }
        fields.addView(app.btn("나눌 사람 선택", false, () -> {
            String[] names = people.stream().map(item -> item.optString("name")).toArray(String[]::new);
            boolean[] pending = split.clone();
            NativeDialogs.builder(app).setTitle("나눌 사람을 선택해 주세요").setMultiChoiceItems(names, pending,
                (dialog, which, checked) -> pending[which] = checked).setNegativeButton("취소", null)
                .setPositiveButton("적용", (dialog, which) -> System.arraycopy(pending, 0, split, 0, split.length)).show();
        }), MATCH, WRAP);
        app.gap(fields, 8);
        TextView attachment = label(fields, receipt[0] == null ? "첨부된 영수증 없음" : "영수증 첨부됨");
        app.gap(fields, 4);
        int[] attachmentVersion = {0}, selectionVersion = {0};
        Long[] detectedAmount = {null};
        AlertDialog[] expenseDialog = {null};
        TextView applyAmount = app.btn("영수증 인식 금액 적용", false, () -> {});
        applyAmount.setVisibility(android.view.View.GONE);
        Consumer<Boolean> attachReceipt = camera -> {
            final int selection = ++selectionVersion[0];
            attach.select(camera, image -> {
                if (selection != selectionVersion[0] || expenseDialog[0] == null || !expenseDialog[0].isShowing()) return;
                final int version = ++attachmentVersion[0];
                receipt[0] = json("url", image, "name", "영수증.jpg");
                detectedAmount[0] = null;
                applyAmount.setVisibility(android.view.View.GONE);
                attachment.setText("영수증 첨부됨 · 금액 읽는 중…");
                NativeReceiptOcr.recognize(app, image, result -> {
                    if (version != attachmentVersion[0] || !expenseDialog[0].isShowing()) return;
                    switch(result.status){
                        case FOUND:
                            detectedAmount[0] = result.amount;
                            attachment.setText("영수증 첨부됨 · 합계 금액을 확인해 주세요.");
                            applyAmount.setText(won(result.amount)+" 적용");
                            applyAmount.setVisibility(android.view.View.VISIBLE);
                            break;
                        case UNCERTAIN:
                            attachment.setText("영수증 첨부됨 · 합계를 확실히 읽지 못했어요. 금액을 직접 입력해 주세요.");
                            break;
                        case UNAVAILABLE:
                            attachment.setText("영수증 첨부됨 · 이 버전에서는 금액을 직접 입력해 주세요.");
                            break;
                        default:
                            attachment.setText("영수증 첨부됨 · 금액 인식에 실패했어요. 금액을 직접 입력해 주세요.");
                    }
                });
            });
        };
        addPair(fields, app.btn("영수증 사진 첨부",false,()->attachReceipt.accept(false)),
            app.btn("영수증 촬영",false,()->attachReceipt.accept(true)), 8);
        LinearLayout.LayoutParams applyParams = app.lp(MATCH, WRAP);
        applyParams.topMargin = app.dp(8);
        fields.addView(applyAmount, applyParams);
        app.gap(fields, 8);
        // Applying a recognised value is explicitly chosen by the user and does not save a record.
        applyAmount.setOnClickListener(view -> {
            if(detectedAmount[0]==null)return;
            value.setText(Long.toString(detectedAmount[0]));
            attachment.setText("영수증 첨부됨 · 인식 금액 적용됨. 실제 영수증과 확인해 주세요.");
            detectedAmount[0]=null;
            applyAmount.setVisibility(android.view.View.GONE);
        });
        fields.addView(app.btn("영수증 제거", false, () -> {
            attachmentVersion[0]++;selectionVersion[0]++;
            receipt[0] = null;detectedAmount[0]=null;
            applyAmount.setVisibility(android.view.View.GONE);attachment.setText("첨부된 영수증 없음");
        }), MATCH, WRAP);
        expenseDialog[0] = editor.open("지출 기록", "저장", fields, dialog -> {
            Long total = amount(value, false);
            String what = title.getText().toString().trim();
            if (what.isEmpty()) { title.setError("지출 항목을 입력해 주세요."); return; }
            if (total == null) return;
            JSONArray party = new JSONArray();
            for (int i = 0; i < people.size(); i++) if (split[i]) party.put(people.get(i).optString("id"));
            if (party.length() == 0) { app.toast("함께 나눌 사람을 한 명 이상 선택해 주세요."); return; }
            JSONObject expense = json("id", id, "title", what, "amount", total, "date", date.getText().toString(),
                "payerId", payers.get(payer.getSelectedItemPosition()).optString("id"), "participantIds", party);
            if (receipt[0] != null) MainActivity.put(expense, "receipt", receipt[0]);
            change.submit(json("type", "expense", "expense", expense), () -> {
                revealDate(date.getText().toString());
                dialog.dismiss();
            });
        });
    }

    private void deposit(JSONObject previous) {
        List<JSONObject> people = activeMembers();
        if (people.isEmpty()) { app.toast("약속 참가자가 필요해요."); return; }
        JSONObject existing = previous == null ? new JSONObject() : previous;
        String id = existing.optString("id", UUID.randomUUID().toString());
        LinearLayout fields = fields();
        Spinner member = person(fields, "입금한 사람", people, existing.optString("memberId"));
        EditText value = money(fields, "입금액", existing.optLong("amount"));
        EditText date = date(fields, existing.optString("date", MainActivity.today().toString()));
        editor.open("예치금 기록", "저장", fields, dialog -> {
            Long total = amount(value, false);
            if (total != null) change.submit(json("type", "deposit", "deposit", json("id", id,
                "memberId", people.get(member.getSelectedItemPosition()).optString("id"), "amount", total,
                "date", date.getText().toString())), () -> {
                    revealDate(date.getText().toString());
                    dialog.dismiss();
                });
        });
    }

    private void revealDate(String value) {
        LocalDate day = dateValue(value);
        if (day == null) return;
        historyState.month = YearMonth.from(day);
        if (historyState.calendar && historyState.selected != null) historyState.selected = day;
    }

    private List<JSONObject> activeMembers() {
        List<JSONObject> people = new ArrayList<>();
        for (JSONObject person : MainActivity.rows(members)) if (person.optBoolean("active", true)) people.add(person);
        return people;
    }

    private String name(String id) {
        if (POT.equals(id)) return "공동금";
        for (JSONObject item : MainActivity.rows(members)) if (id.equals(item.optString("id"))) return item.optString("name");
        return "이전 참여자";
    }

    private LinearLayout fields() {
        LinearLayout fields = app.col();
        app.pad(fields, 16, 12);
        return fields;
    }

    private TextView label(LinearLayout host, String text) {
        TextView label = app.txt(text, 14, INK, false);
        app.pad(label, 0, 4); host.addView(label, MATCH, WRAP);
        return label;
    }

    private EditText field(LinearLayout fields, String name, String value, int max) {
        label(fields, name);
        EditText input = app.input(name, value, max);
        input.setContentDescription(name);
        fields.addView(input, MATCH, WRAP);
        app.gap(fields, 8);
        return input;
    }

    private EditText money(LinearLayout fields, String title, long value) {
        EditText input = field(fields, title, value == 0 ? "" : Long.toString(value), 13);
        input.setInputType(InputType.TYPE_CLASS_NUMBER);
        return input;
    }

    private EditText date(LinearLayout fields, String value) {
        EditText input = field(fields, "날짜", value, 10);
        input.setFocusable(false);
        input.setOnClickListener(view -> {
            LocalDate day = LocalDate.parse(input.getText().toString());
            new DatePickerDialog(app, (picker, y, m, d) -> input.setText(LocalDate.of(y,m+1,d).toString()),
                day.getYear(), day.getMonthValue()-1, day.getDayOfMonth()).show();
        });
        return input;
    }

    private Spinner person(LinearLayout fields, String title, List<JSONObject> people, String selected) {
        label(fields, title);
        Spinner input = new Spinner(app);
        input.setContentDescription(title);
        List<String> names = new ArrayList<>();
        int initial = 0;
        for (JSONObject member : people) {
            if (selected.equals(member.optString("id"))) initial = names.size();
            names.add(member.optString("name"));
        }
        input.setAdapter(new ArrayAdapter<>(app, android.R.layout.simple_spinner_dropdown_item, names));
        fields.addView(input, MATCH, app.dp(48));
        app.gap(fields, 8);
        input.setSelection(initial);
        return input;
    }

    private static Long amount(EditText field, boolean allowZero) {
        String value = field.getText().toString();
        if (allowZero && value.isEmpty()) return 0L;
        try {
            long money = Long.parseLong(value);
            if (money >= (allowZero ? 0 : 1)) return money;
        } catch (NumberFormatException ignored) { }
        field.setError("원 단위 금액을 입력해 주세요.");
        return null;
    }

    private static String won(long amount) { return NumberFormat.getIntegerInstance(Locale.KOREA).format(amount) + "원"; }
    private static JSONObject json(Object... values) {
        JSONObject result = new JSONObject();
        for (int i = 0; i < values.length; i += 2) MainActivity.put(result, (String)values[i], values[i+1]);
        return result;
    }
}
