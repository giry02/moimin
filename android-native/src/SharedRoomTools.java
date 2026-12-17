package kr.moimin.android;

import android.app.AlertDialog;
import android.text.InputType;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
import static kr.moimin.android.MainActivity.*;
import static kr.moimin.android.NativeUi.*;

/** Shared room tools are rendered from the same authenticated feed as their chat cards. */
final class SharedRoomTools {
    interface Command {
        void run(String action, JSONObject data, Runnable saved, Runnable failed);
    }
    private final MainActivity app;
    private final String actor, groupId, activityId;
    private final Command command;
    private JSONObject club, event, feed;
    private AlertDialog sheet;
    private LinearLayout list;
    private String focus = "";
    private boolean writable, saving;

    SharedRoomTools(MainActivity app, String actor, String groupId, String activityId, Command command) {
        this.app = app;
        this.actor = actor;
        this.groupId = groupId;
        this.activityId = activityId;
        this.command = command;
    }

    void update(JSONObject club, JSONObject event, JSONObject feed, boolean writable) {
        this.club = club;
        this.event = event;
        this.feed = feed;
        this.writable = writable;
        if (sheet != null && sheet.isShowing()) render();
    }

    String title(JSONObject reference) {
        JSONObject row = item(reference);
        if (row == null) return "";
        return "POLL".equals(reference.optString("type"))
            ? "투표 · " + row.optString("question")
            : "준비 · " + row.optString("title") + (row.optBoolean("completed") ? " · 완료" : "");
    }

    void open(JSONObject reference) {
        if (club == null || (sheet != null && sheet.isShowing())) return;
        focus = reference == null ? "" : reference.optString("id");
        ScrollView scroll = new ScrollView(app);
        list = app.col();
        app.pad(list, 18, 8);
        scroll.addView(list, MATCH, WRAP);
        sheet = new AlertDialog.Builder(app).setTitle("투표와 준비").setView(scroll)
            .setPositiveButton("닫기", null).create();
        sheet.setOnDismissListener(dialog -> { sheet = null; list = null; });
        render();
        sheet.show();
    }

    private JSONObject item(JSONObject reference) {
        if (reference == null || feed == null) return null;
        String type = reference.optString("type"), id = reference.optString("id");
        if (!"POLL".equals(type) && !"TASK".equals(type)) return null;
        for (JSONObject row : rows(feed.optJSONArray("POLL".equals(type) ? "polls" : "tasks"))) {
            if (id.equals(row.optString("id")) && groupId.equals(row.optString("groupId"))
                && activityId.equals(row.optString("activityId", ""))) return row;
        }
        return null;
    }

    private void note(LinearLayout parent, String value) {
        TextView label = app.txt(value, 13, GRAY, false);
        app.pad(label, 0, 6);
        parent.addView(label, MATCH, WRAP);
    }

    private void render() {
        if (list == null || feed == null) return;
        list.removeAllViews();
        if (!focus.isEmpty()) {
            list.addView(app.link("이 방의 투표와 준비 모두 보기", INK, () -> { focus = ""; render(); }), MATCH, WRAP);
        } else if (writable) {
            LinearLayout controls = app.row();
            controls.addView(app.btn("투표 만들기", true, () -> pollForm(null)), app.fill());
            app.gap(controls, 8);
            controls.addView(app.btn("할 일 추가", false, this::taskForm), app.fill());
            list.addView(controls, MATCH, WRAP);
        }
        if (!writable) note(list, "끝난 약속의 투표와 준비 기록을 확인할 수 있어요.");
        int displayed = 0;
        for (JSONObject poll : rows(feed.optJSONArray("polls"))) {
            if (focus.isEmpty() || focus.equals(poll.optString("id"))) { poll(poll); displayed++; }
        }
        for (JSONObject task : rows(feed.optJSONArray("tasks"))) {
            if (focus.isEmpty() || focus.equals(task.optString("id"))) { task(task); displayed++; }
        }
        if (displayed == 0) note(list, focus.isEmpty() ? "등록한 투표나 할 일이 없어요." : "이 항목의 현재 기록을 찾지 못했어요.");
    }

    private boolean editor() {
        return club.optString("ownerId").equals(actor) || has(club.optJSONArray("managerIds"), actor)
            || event != null && (event.optString("leadId").equals(actor) || has(event.optJSONArray("editorIds"), actor));
    }

    private static boolean closed(JSONObject poll) {
        if (poll.optBoolean("closed") || !poll.optString("confirmedOptionId").isEmpty()) return true;
        String end = poll.optString("closesAt");
        if (end.isEmpty()) return false;
        try { return !Instant.now().isBefore(Instant.parse(end)); }
        catch (Exception wrongDate) { return true; }
    }

    private void poll(JSONObject poll) {
        app.gap(list, 10);
        String id = poll.optString("id");
        String winner = poll.optString("confirmedOptionId");
        boolean ended = closed(poll), multiple = poll.optBoolean("multiple");
        list.addView(app.txt(poll.optString("question"), 16, INK, true), MATCH, WRAP);
        note(list, (ended ? "마감" : multiple ? "복수 선택" : "하나 선택") + (poll.optBoolean("anonymous") ? " · 이름 비공개" : ""));
        List<JSONObject> options = rows(poll.optJSONArray("options"));
        boolean ownVote = false, anyVotes = false;
        for (JSONObject option : options) {
            String optionId = option.optString("id");
            JSONArray voters = option.optJSONArray("voterIds");
            int count = option.optInt("voteCount", voters == null ? 0 : voters.length());
            boolean selected = has(voters, actor);
            ownVote |= selected;
            anyVotes |= count != 0;
            String label = option.optString("label") + " · " + count + "표" + (optionId.equals(winner) ? " · 확정" : selected ? " · 내 선택" : "");
            TextView button = app.btn(label, selected, () -> change("vote-poll",
                request(id, "optionId", optionId, "selected", !selected || !multiple), null));
            button.setEnabled(writable && !ended && !saving);
            list.addView(button, MATCH, WRAP);
            app.gap(list, 6);
        }
        if (writable && !ended && ownVote) list.addView(app.link("내 투표 취소", INK,
            () -> change("vote-poll", request(id, "optionId", JSONObject.NULL), null)), MATCH, WRAP);
        if (writable && (editor() || poll.optString("creatorId").equals(actor))) {
            if (!ended && !anyVotes) list.addView(app.link("투표 수정", INK, () -> pollForm(poll)), MATCH, WRAP);
            if (!ended) list.addView(app.link("투표 마감", INK, () -> new AlertDialog.Builder(app)
                .setTitle("투표를 마감할까요?").setNegativeButton("취소", null)
                .setPositiveButton("마감하기", (dialog, which) -> change("close-poll", request(id), null)).show()), MATCH, WRAP);
            if (winner.isEmpty() && !options.isEmpty()) {
                String[] labels = new String[options.size()];
                for (int i = 0; i < options.size(); i++) labels[i] = options.get(i).optString("label");
                list.addView(app.link("후보 확정", INK, () -> new AlertDialog.Builder(app).setTitle("확정할 후보를 선택해 주세요")
                    .setItems(labels, (dialog, index) -> new AlertDialog.Builder(app).setTitle(labels[index] + " 후보를 확정할까요?")
                        .setMessage("참석과 일정은 그대로 유지돼요.").setNegativeButton("취소", null)
                        .setPositiveButton("확정", (confirm, which) -> change("confirm-poll",
                            request(id, "optionId", options.get(index).optString("id")), null)).show())
                    .setNegativeButton("취소", null).show()), MATCH, WRAP);
            }
        }
        app.line(list);
    }

    private void task(JSONObject task) {
        app.gap(list, 10);
        String assignee = task.optString("assigneeId");
        boolean complete = task.optBoolean("completed");
        list.addView(app.txt(task.optString("title"), 16, INK, true), MATCH, WRAP);
        String name = assignee.isEmpty() ? "공동 준비" : "담당자";
        for (JSONObject member : rows(club.optJSONArray("members"))) {
            if (assignee.equals(member.optString("id"))) { name = member.optString("name"); break; }
        }
        String due = task.optString("dueDate");
        note(list, name + (due.isEmpty() ? "" : " · " + due + "까지"));
        TextView button = app.btn(complete ? "완료했어요" : "완료로 표시", complete, () -> change("task-completion",
            request(task.optString("id"), "completed", !complete), null));
        button.setEnabled(writable && (editor() || assignee.equals(actor)) && !saving);
        list.addView(button, MATCH, WRAP);
        app.line(list);
    }

    private void pollForm(JSONObject poll) {
        if (!writable || saving) return;
        boolean editing = poll != null, dates = editing && "DATE".equals(poll.optString("kind"));
        String id = editing ? poll.optString("id") : UUID.randomUUID().toString();
        LinearLayout form = app.col();
        app.pad(form, 18, 8);
        EditText question = field(form, "투표 제목", editing ? poll.optString("question") : "", 160);
        LinearLayout choices = app.col();
        form.addView(choices, MATCH, WRAP);
        List<EditText> candidates = new ArrayList<>();
        List<JSONObject> original = editing ? rows(poll.optJSONArray("options")) : new ArrayList<>();
        Runnable add = () -> {
            if (candidates.size() >= 12) return;
            int at = candidates.size();
            JSONObject source = at < original.size() ? original.get(at) : null;
            String value = source == null ? "" : dates
                ? String.join(" ", source.optString("date"), source.optString("time")).trim() : source.optString("label");
            candidates.add(field(choices, "후보 " + (at + 1), value, dates ? 16 : 160));
        };
        for (int i = 0; i < Math.max(2, original.size()); i++) add.run();
        form.addView(app.link("후보 추가", INK, add), MATCH, WRAP);
        CheckBox multiple = checkBox(form, "복수 선택", editing && poll.optBoolean("multiple"));
        CheckBox anonymous = checkBox(form, "투표자 이름 숨기기", editing && poll.optBoolean("anonymous"));
        if (dates) note(form, "날짜 후보는 YYYY-MM-DD 또는 YYYY-MM-DD HH:mm으로 적어 주세요.");
        AlertDialog dialog = formDialog(form, editing ? "투표 수정" : "투표 만들기");
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (question.getText().toString().trim().isEmpty()) { question.setError("투표 제목을 적어 주세요."); return; }
            JSONArray options = new JSONArray();
            for (int i = 0; i < candidates.size(); i++) {
                EditText candidate = candidates.get(i);
                String label = candidate.getText().toString().trim();
                if (label.isEmpty()) { if (i < 2) { candidate.setError("후보를 두 개 이상 적어 주세요."); return; } continue; }
                JSONObject option = new JSONObject();
                if (dates) {
                    if (!label.matches("\\d{4}-\\d{2}-\\d{2}( \\d{2}:\\d{2})?")) { candidate.setError("날짜 형식을 확인해 주세요."); return; }
                    put(option, "date", label.substring(0, 10));
                    if (label.length() > 10) put(option, "time", label.substring(11));
                } else {
                    put(option, "label", label);
                    if (i < original.size() && label.equals(original.get(i).optString("label")) && original.get(i).has("placeId"))
                        put(option, "placeId", original.get(i).optString("placeId"));
                }
                options.put(option);
            }
            JSONObject data = request(id, "input", request(null, "question", question.getText().toString().trim(),
                "kind", dates ? "DATE" : "TEXT", "options", options, "multiple", multiple.isChecked(), "anonymous", anonymous.isChecked()));
            JSONObject input = data.optJSONObject("input");
            if (editing) {
                if (poll.has("closesAt")) put(input, "closesAt", poll.optString("closesAt"));
                put(data, "revision", poll.optInt("revision"));
            } else put(data, "messageId", id);
            change(editing ? "edit-poll" : "create-poll", data, dialog);
        });
    }

    private void taskForm() {
        if (!writable || saving) return;
        String id = UUID.randomUUID().toString();
        LinearLayout form = app.col();
        app.pad(form, 18, 8);
        EditText title = field(form, "준비할 일", "", 200);
        EditText date = field(form, "기한 · YYYY-MM-DD", "", 10);
        ArrayList<String> people = new ArrayList<>(), names = new ArrayList<>();
        people.add(""); names.add("공동 준비");
        for (JSONObject member : rows(club.optJSONArray("members"))) {
            if (editor() || actor.equals(member.optString("id"))) {
                people.add(member.optString("id"));
                names.add(member.optString("name"));
            }
        }
        final int[] selected = {0};
        TextView assignee = app.link("담당자 · 공동 준비", INK, () -> {});
        assignee.setOnClickListener(view -> new AlertDialog.Builder(app).setTitle("담당자")
            .setSingleChoiceItems(names.toArray(new String[0]), selected[0], (dialog, position) -> {
                selected[0] = position; assignee.setText("담당자 · " + names.get(position)); dialog.dismiss();
            }).setNegativeButton("취소", null).show());
        form.addView(assignee, MATCH, WRAP);
        AlertDialog dialog = formDialog(form, "준비할 일 추가");
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String value = title.getText().toString().trim(), due = date.getText().toString().trim();
            if (value.isEmpty()) { title.setError("준비할 일을 적어 주세요."); return; }
            if (!due.isEmpty() && !due.matches("\\d{4}-\\d{2}-\\d{2}")) { date.setError("날짜 형식을 확인해 주세요."); return; }
            change("create-task", request(id, "messageId", id, "title", value, "assigneeId", people.get(selected[0]), "dueDate", due), dialog);
        });
    }

    private EditText field(LinearLayout form, String label, String value, int maximum) {
        note(form, label);
        EditText input = app.input(label, value, maximum);
        input.setInputType(InputType.TYPE_CLASS_TEXT);
        form.addView(input, MATCH, WRAP);
        return input;
    }

    private CheckBox checkBox(LinearLayout form, String label, boolean checked) {
        CheckBox box = new CheckBox(app);
        box.setText(label);
        box.setChecked(checked);
        form.addView(box, MATCH, WRAP);
        return box;
    }

    private AlertDialog formDialog(LinearLayout form, String title) {
        ScrollView scroll = new ScrollView(app);
        scroll.addView(form, MATCH, WRAP);
        AlertDialog dialog = new AlertDialog.Builder(app).setTitle(title).setView(scroll)
            .setNegativeButton("취소", null).setPositiveButton("저장", null).create();
        dialog.show();
        return dialog;
    }

    private JSONObject request(String id, Object... pairs) {
        JSONObject data = new JSONObject();
        if (id != null) {
            put(data, "id", id);
            if (!activityId.isEmpty()) put(data, "activityId", activityId);
        }
        for (int i = 0; i < pairs.length; i += 2) put(data, (String)pairs[i], pairs[i + 1]);
        return data;
    }

    private void change(String action, JSONObject data, AlertDialog editorDialog) {
        if (!writable || saving) return;
        saving = true;
        if (editorDialog != null) editorDialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        command.run(action, data, () -> {
            saving = false;
            if (editorDialog != null && editorDialog.isShowing()) editorDialog.dismiss();
        }, () -> {
            saving = false;
            if (editorDialog != null && editorDialog.isShowing()) editorDialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
        });
    }

    private static boolean has(JSONArray values, String expected) {
        if (values != null) for (int i = 0; i < values.length(); i++) if (expected.equals(values.optString(i))) return true;
        return false;
    }
}
