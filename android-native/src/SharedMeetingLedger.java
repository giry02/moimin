package kr.moimin.android;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.text.InputType;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.NumberFormat;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Consumer;
import static kr.moimin.android.NativeUi.*;

final class SharedMeetingLedger {
    interface Change { void submit(JSONObject action, Runnable saved); }
    interface Attach { void select(Consumer<String> callback); }
    interface Editor { AlertDialog open(String title, String submit, LinearLayout fields, Consumer<AlertDialog> save); }

    private static final String POT = "__settlement_pot__";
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

    SharedMeetingLedger(MainActivity app, JSONObject snapshot, Change change, Attach attach, Editor editor, Consumer<JSONObject> preview) {
        this.app = app;
        this.ledger = MainActivity.obj(snapshot, "ledger");
        this.members = ledger.optJSONArray("members");
        this.summary = MainActivity.obj(snapshot, "summary");
        this.finalBatch = ledger.optJSONObject("final");
        this.canEdit = snapshot.optBoolean("canEdit");
        this.change = change;
        this.attach = attach;
        this.editor = editor;
        this.preview = preview;
    }

    void show(LinearLayout page) {
        label(page, "전체 예산  " + won(ledger.optLong("budget")));
        label(page, "지출 합계  " + won(summary.optLong("spent")));
        label(page, "예산 잔액  " + won(summary.optLong("budgetRemaining")));
        label(page, "공동금 잔액  " + won(summary.optLong("potBalance")));
        boolean open = canEdit && finalBatch == null;
        if (open) page.addView(app.btn("예산 설정", false, this::settings), MATCH, WRAP);
        app.line(page);
        app.section(page, "지출", open ? "지출 추가" : null, open ? () -> expense(null) : null);
        for (JSONObject item : MainActivity.rows(ledger.optJSONArray("expenses"))) {
            String detail = item.optString("date") + " · " + name(item.optString("payerId"));
            JSONObject receipt = item.optJSONObject("receipt");
            app.option(page, "wallet", item.optString("title") + " · " + won(item.optLong("amount")), detail,
                () -> recordActions("지출", item, receipt, open, () -> expense(item)));
        }
        app.line(page);
        app.section(page, "예치금", open ? "입금 추가" : null, open ? () -> deposit(null) : null);
        for (JSONObject item : MainActivity.rows(ledger.optJSONArray("deposits"))) {
            app.option(page, "wallet", name(item.optString("memberId")) + " · " + won(item.optLong("amount")), item.optString("date"),
                () -> recordActions("입금", item, null, open, () -> deposit(item)));
        }
        app.line(page);
        app.section(page, finalBatch == null ? "예상 정산" : "최종 정산", null, null);
        JSONArray transfers = (finalBatch == null ? summary : finalBatch).optJSONArray("transfers");
        if (transfers == null || transfers.length() == 0) label(page, "주고받을 금액이 없어요.");
        for (JSONObject item : MainActivity.rows(transfers)) {
            String instruction = name(item.optString("fromId")) + " → " + name(item.optString("toId"));
            label(page, instruction + " · " + won(item.optLong("amount")));
            if (finalBatch != null && canEdit) {
                boolean paid = item.optBoolean("paid");
                page.addView(app.btn(paid ? "완료 표시 취소" : "송금 완료로 표시", false, () -> change.submit(
                    json("type", "transfer-paid", "id", item.optString("id"), "paid", !paid), () -> {})), MATCH, WRAP);
            } else if (item.optBoolean("paid")) label(page, "처리 완료");
        }
        int history = ledger.optJSONArray("history") == null ? 0 : ledger.optJSONArray("history").length();
        if (history > 0) label(page, "지나간 정산 " + history + "건");
        if (canEdit) {
            String title = finalBatch == null ? "최종 정산 확정" : "정산 다시 열기";
            page.addView(app.btn(title, true, () -> new AlertDialog.Builder(app).setTitle(title)
                .setNegativeButton("취소", null).setPositiveButton("확인", (dialog, which) -> change.submit(
                    json("type", finalBatch == null ? "finalize" : "reopen"), () -> {})).show()), MATCH, WRAP);
        }
    }

    private void recordActions(String label, JSONObject item, JSONObject receipt, boolean open, Runnable edit) {
        List<String> labels = new ArrayList<>();
        List<Runnable> actions = new ArrayList<>();
        if (receipt != null) {
            labels.add("영수증 보기");
            actions.add(() -> preview.accept(receipt));
        }
        if (open) {
            labels.add("수정");
            actions.add(edit);
            labels.add("삭제");
            actions.add(() -> new AlertDialog.Builder(app).setTitle(label + " 내역 삭제").setNegativeButton("취소", null)
                .setPositiveButton("삭제", (dialog, which) -> change.submit(json("type",
                    "지출".equals(label) ? "delete-expense" : "delete-deposit", "id", item.optString("id")), () -> {})).show());
        }
        if (!labels.isEmpty()) new AlertDialog.Builder(app).setTitle(label + " 상세")
            .setItems(labels.toArray(new String[0]), (dialog, which) -> actions.get(which).run()).show();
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
            new AlertDialog.Builder(app).setTitle("나눌 사람을 선택해 주세요").setMultiChoiceItems(names, pending,
                (dialog, which, checked) -> pending[which] = checked).setNegativeButton("취소", null)
                .setPositiveButton("적용", (dialog, which) -> System.arraycopy(pending, 0, split, 0, split.length)).show();
        }), MATCH, WRAP);
        TextView attachment = label(fields, receipt[0] == null ? "첨부된 영수증 없음" : "영수증 첨부됨");
        fields.addView(app.btn("영수증 사진 첨부", false, () -> attach.select(image -> {
            receipt[0] = json("url", image, "name", "영수증.jpg");
            attachment.setText("영수증 첨부됨");
        })), MATCH, WRAP);
        fields.addView(app.btn("영수증 제거", false, () -> {
            receipt[0] = null; attachment.setText("첨부된 영수증 없음");
        }), MATCH, WRAP);
        editor.open("지출 기록", "저장", fields, dialog -> {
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
            change.submit(json("type", "expense", "expense", expense), dialog::dismiss);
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
                "date", date.getText().toString())), dialog::dismiss);
        });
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
        app.pad(fields, 20, 8);
        return fields;
    }

    private TextView label(LinearLayout host, String text) {
        TextView label = app.txt(text, 14, INK, false);
        app.pad(label, 0, 6); host.addView(label, MATCH, WRAP);
        return label;
    }

    private EditText field(LinearLayout fields, String name, String value, int max) {
        label(fields, name);
        EditText input = app.input(name, value, max);
        input.setContentDescription(name);
        fields.addView(input, MATCH, WRAP);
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
