package kr.moimin.android;

import android.app.AlertDialog;
import android.text.InputType;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Spinner;
import android.widget.ArrayAdapter;
import android.widget.AdapterView;
import android.view.View;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.time.DayOfWeek;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;
import static kr.moimin.android.MainActivity.*;
import static kr.moimin.android.NativeUi.*;

/** Shared room tools are rendered from the same authenticated feed as their chat cards. */
final class SharedRoomTools {
    interface Command {
        void run(String action, JSONObject data, Runnable saved, Runnable failed);
    }
    interface PhotoAccess {
        void choose(Runnable preparing, Consumer<String> selected, Runnable failed);
        void display(ImageView view,String path,BooleanSupplier open);
    }
    private final MainActivity app;
    private final String actor, groupId, activityId;
    private final Command command;
    private final PhotoAccess photos;
    private JSONObject club, event, feed;
    private AlertDialog sheet;
    private LinearLayout list;
    private String focus = "";
    private boolean writable, saving;

    SharedRoomTools(MainActivity app, String actor, String groupId, String activityId, Command command,PhotoAccess photos) {
        this.app = app;
        this.actor = actor;
        this.groupId = groupId;
        this.activityId = activityId;
        this.command = command;
        this.photos = photos;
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
        switch(reference.optString("type")){
            case "POLL": return "투표 · " + row.optString("question");
            case "GAME": return gameType(row.optString("type"))+" · "+row.optString("title");
            case "CHALLENGE": return "챌린지 · "+row.optString("title")+(row.optBoolean("closed")?" · 종료":"");
            default: return "준비 · " + row.optString("title") + (row.optBoolean("completed") ? " · 완료" : "");
        }
    }

    void open(JSONObject reference) {
        if (club == null || (sheet != null && sheet.isShowing())) return;
        focus = reference == null ? "" : reference.optString("id");
        ScrollView scroll = new ScrollView(app);
        list = app.col();
        app.pad(list, 18, 8);
        scroll.addView(list, MATCH, WRAP);
        sheet = NativeDialogs.builder(app).setTitle("투표와 준비").setView(scroll)
            .setPositiveButton("닫기", null).create();
        sheet.setOnDismissListener(dialog -> { sheet = null; list = null; });
        render();
        sheet.show();
    }

    void addChatControls(LinearLayout target,JSONObject reference){
        JSONObject row=item(reference);
        if(row==null)return;
        if("POLL".equals(reference.optString("type"))){
            boolean ended=closed(row),multiple=row.optBoolean("multiple");
            for(JSONObject option:rows(row.optJSONArray("options"))){
                String id=option.optString("id");
                boolean selected=has(option.optJSONArray("voterIds"),actor);
                TextView control=app.btn(option.optString("label")+" · "+option.optInt("voteCount",option.optJSONArray("voterIds")==null?0:option.optJSONArray("voterIds").length())+"표",selected,
                    ()->change("vote-poll",request(row.optString("id"),"optionId",id,"selected",!selected||!multiple),null));
                control.setEnabled(writable&&!ended&&!saving);
                target.addView(control,MATCH,WRAP);
            }
        }else if("TASK".equals(reference.optString("type"))){
            boolean complete=row.optBoolean("completed");
            TextView control=app.btn(complete?"완료했어요":"완료로 표시",complete,()->change("task-completion",request(row.optString("id"),"completed",!complete),null));
            control.setEnabled(writable&&!saving&&(editor()||actor.equals(row.optString("assigneeId"))));
            target.addView(control,MATCH,WRAP);
        }
    }

    void addTaskDraft(String title){taskForm(title==null?"":title);}

    private JSONObject item(JSONObject reference) {
        if (reference == null || feed == null) return null;
        String type = reference.optString("type"), id = reference.optString("id");
        String collection;
        switch(type){
            case "POLL":collection="polls";break;
            case "TASK":collection="tasks";break;
            case "GAME":collection="games";break;
            case "CHALLENGE":collection="challenges";break;
            default:return null;
        }
        for (JSONObject row : rows(feed.optJSONArray(collection))) {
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
            list.addView(app.link("이 방의 참여 기능 모두 보기", INK, () -> { focus = ""; render(); }), MATCH, WRAP);
        } else if (writable) {
            LinearLayout controls = app.row();
            controls.addView(app.btn("투표 만들기", true, () -> pollForm(null)), app.fill());
            app.gap(controls, 8);
            controls.addView(app.btn("할 일 추가", false, this::taskForm), app.fill());
            list.addView(controls, MATCH, WRAP);
            app.gap(list,8);
            LinearLayout activities=app.row();
            activities.addView(app.btn("함께 놀기",false,this::gamePicker),app.fill());
            app.gap(activities,8);
            activities.addView(app.btn("챌린지 만들기",false,this::challengePicker),app.fill());
            list.addView(activities,MATCH,WRAP);
        }
        if (!writable) note(list, "끝난 약속의 투표, 준비, 놀이와 챌린지 기록을 확인할 수 있어요.");
        int displayed = 0;
        for (JSONObject poll : rows(feed.optJSONArray("polls"))) {
            if (focus.isEmpty() || focus.equals(poll.optString("id"))) { poll(poll); displayed++; }
        }
        for (JSONObject task : rows(feed.optJSONArray("tasks"))) {
            if (focus.isEmpty() || focus.equals(task.optString("id"))) { task(task); displayed++; }
        }
        for(JSONObject game:rows(feed.optJSONArray("games"))){
            if(focus.isEmpty()||focus.equals(game.optString("id"))){game(game);displayed++;}
        }
        for(JSONObject challenge:rows(feed.optJSONArray("challenges"))){
            if(focus.isEmpty()||focus.equals(challenge.optString("id"))){challenge(challenge);displayed++;}
        }
        if (displayed == 0) note(list, focus.isEmpty() ? "등록한 투표, 준비, 놀이 또는 챌린지가 없어요." : "이 항목의 현재 기록을 찾지 못했어요.");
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
            if(!option.optString("placeId").isEmpty()){
                JSONObject place=app.find("places",option.optString("placeId"));
                if(place!=null)list.addView(app.link("장소 상세",INK,()->app.go("place:"+place.optString("id"))),MATCH,WRAP);
            }
            app.gap(list, 6);
        }
        if (writable && !ended && ownVote) list.addView(app.link("내 투표 취소", INK,
            () -> change("vote-poll", request(id, "optionId", JSONObject.NULL), null)), MATCH, WRAP);
        if (writable && (editor() || poll.optString("creatorId").equals(actor))) {
            if (!ended && !anyVotes) list.addView(app.link("투표 수정", INK, () -> pollForm(poll)), MATCH, WRAP);
            if (!ended) list.addView(app.link("투표 마감", INK, () -> NativeDialogs.builder(app)
                .setTitle("투표를 마감할까요?").setNegativeButton("취소", null)
                .setPositiveButton("마감하기", (dialog, which) -> change("close-poll", request(id), null)).show()), MATCH, WRAP);
            if (winner.isEmpty() && !options.isEmpty()) {
                String[] labels = new String[options.size()];
                for (int i = 0; i < options.size(); i++) labels[i] = options.get(i).optString("label");
                list.addView(app.link("후보 확정", INK, () -> NativeDialogs.builder(app).setTitle("확정할 후보를 선택해 주세요")
                    .setItems(labels, (dialog, index) -> NativeDialogs.builder(app).setTitle(labels[index] + " 후보를 확정할까요?")
                        .setMessage("참석과 일정은 그대로 유지돼요.").setNegativeButton("취소", null)
                        .setPositiveButton("확정", (confirm, which) -> change("confirm-poll",
                            request(id, "optionId", options.get(index).optString("id")), null)).show())
                    .setNegativeButton("취소", null).show()), MATCH, WRAP);
            }
        }
        if(writable&&editor()&&event!=null&&!winner.isEmpty()){
            for(JSONObject option:options)if(winner.equals(option.optString("id"))&&("DATE".equals(poll.optString("kind"))||!option.optString("placeId").isEmpty()))
                list.addView(app.link("확정 결과를 약속 일정에 반영",TEAL,()->applyPoll(poll,option)),MATCH,WRAP);
        }
        app.line(list);
    }

    private void applyPoll(JSONObject poll,JSONObject option){
        if(event==null)return;
        String date=event.optString("date"),end=event.optString("endDate"),time=event.optString("startTime"),meeting=event.optString("meetingPoint"),venue=event.optString("venuePlaceId");
        String before=date+" "+time+" · "+meeting;
        if("DATE".equals(poll.optString("kind"))){
            try{
                LocalDate chosen=LocalDate.parse(option.optString("date"));
                if(chosen.isBefore(MainActivity.today()))throw new IllegalArgumentException();
                JSONArray days=MainActivity.obj(event,"journey").optJSONArray("days");
                if(days!=null&&!date.equals(chosen.toString())){
                    for(JSONObject day:rows(days))for(JSONObject stop:rows(day.optJSONArray("places")))if(stop.has("bookingFixed")&&!stop.isNull("bookingFixed")&&!Boolean.FALSE.equals(stop.opt("bookingFixed"))){
                        app.toast("예약 고정된 방문이 있어요. 고정 상태를 먼저 확인해 주세요.");return;
                    }
                }
                if(days!=null)end=chosen.plusDays(days.length()-1).toString();
                else if(!date.isEmpty()&&!end.isEmpty())end=chosen.plusDays(java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(date),LocalDate.parse(end))).toString();
                date=chosen.toString();time=option.optString("time",time);
                String finish=event.optString("endTime");
                if(!finish.isEmpty()&&(time.isEmpty()||((end.isEmpty()||end.equals(date))&&time.compareTo(finish)>=0))){
                    app.toast("기존 종료 시간을 먼저 수정해 주세요.");return;
                }
            }catch(Exception invalid){app.toast("확정 날짜를 다시 확인해 주세요.");return;}
        }else{
            JSONObject place=app.find("places",option.optString("placeId"));
            if(place==null){app.toast("현재 장소 정보를 찾지 못했어요.");return;}
            venue=place.optString("id");
            String address=place.optString("address");if(address.isEmpty())address=place.optString("area");
            meeting=address.isEmpty()?place.optString("name"):place.optString("name")+" · "+address;
        }
        JSONObject after=request(null,"date",date,"endDate",end,"startTime",time,"meetingPoint",meeting);
        if(!venue.isEmpty())put(after,"venuePlaceId",venue);
        if(date.equals(event.optString("date"))&&(end.isEmpty()?date:end).equals(event.optString("endDate").isEmpty()?event.optString("date"):event.optString("endDate"))
            &&time.equals(event.optString("startTime"))&&meeting.equals(event.optString("meetingPoint"))&&venue.equals(event.optString("venuePlaceId"))){
            app.toast("이 확정안은 이미 일정에 반영되어 있어요.");return;
        }
        NativeDialogs.builder(app).setTitle("확정한 후보를 일정에 반영할까요?")
            .setMessage("현재: "+before+"\n변경: "+date+" "+time+" · "+meeting+"\n참석 선택과 기존 방문 순서는 그대로 유지돼요.")
            .setNegativeButton("취소",null).setPositiveButton("반영",(dialog,which)->change("apply-poll",
                request(poll.optString("id"),"optionId",option.optString("id"),"activityRevision",event.optInt("revision"),"pollRevision",poll.optInt("revision"),"after",after),null)).show();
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
        boolean editing = poll != null;
        String id = editing ? poll.optString("id") : UUID.randomUUID().toString();
        LinearLayout form = app.col();
        app.pad(form, 18, 8);
        EditText question = field(form, "투표 제목", editing ? poll.optString("question") : "", 160);
        Spinner kind=new Spinner(app);
        kind.setAdapter(new ArrayAdapter<>(app,android.R.layout.simple_spinner_dropdown_item,new String[]{"텍스트 후보","날짜·시간 후보","장소 후보"}));
        List<JSONObject> original = editing ? rows(poll.optJSONArray("options")) : new ArrayList<>();
        int initialKind=editing&&"DATE".equals(poll.optString("kind"))?1:!original.isEmpty()&&original.stream().allMatch(option->!option.optString("placeId").isEmpty())?2:0;
        kind.setSelection(initialKind);kind.setEnabled(!editing);
        form.addView(kind,MATCH,app.dp(48));
        LinearLayout choices = app.col();
        form.addView(choices, MATCH, WRAP);
        List<EditText> candidates = new ArrayList<>();
        List<String> placeIds=new ArrayList<>();
        List<TextView> placeButtons=new ArrayList<>(),dateButtons=new ArrayList<>();
        Runnable typeChanged=()->{
            int selected=kind.getSelectedItemPosition();
            for(int i=0;i<candidates.size();i++){
                placeButtons.get(i).setVisibility(selected==2?View.VISIBLE:View.GONE);
                dateButtons.get(i).setVisibility(selected==1?View.VISIBLE:View.GONE);
                candidates.get(i).setFocusableInTouchMode(selected!=2);
                candidates.get(i).setFocusable(selected!=2);
            }
        };
        Runnable add = () -> {
            if (candidates.size() >= 12) return;
            int at = candidates.size();
            JSONObject source = at < original.size() ? original.get(at) : null;
            String value = source == null ? "" : initialKind==1
                ? String.join(" ", source.optString("date"), source.optString("time")).trim() : source.optString("label");
            EditText entry=field(choices,"후보 "+(at+1),value,160);
            candidates.add(entry);placeIds.add(source==null?"":source.optString("placeId"));
            TextView choosePlace=app.link("장소 검색 · 후보 "+(at+1),TEAL,()->{
                NativeSharedPlacePicker.pick(app,"",groupId,"투표 후보로 선택",place->{
                    String name=place.optString("name"),address=place.optString("address");
                    entry.setText(address.isEmpty()?name:name+" · "+address);placeIds.set(at,place.optString("id"));
                });
            });
            placeButtons.add(choosePlace);choices.addView(choosePlace,MATCH,WRAP);
            TextView chooseDate=app.link("달력에서 후보 날짜 선택",TEAL,()->dateAndTime(entry,false));
            dateButtons.add(chooseDate);choices.addView(chooseDate,MATCH,WRAP);typeChanged.run();
        };
        for (int i = 0; i < Math.max(2, original.size()); i++) add.run();
        kind.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener(){
            public void onItemSelected(AdapterView<?> parent,View selected,int index,long rowId){typeChanged.run();}
            public void onNothingSelected(AdapterView<?> parent){}
        });
        form.addView(app.link("후보 추가", INK, add), MATCH, WRAP);
        CheckBox multiple = checkBox(form, "복수 선택", editing && poll.optBoolean("multiple"));
        CheckBox anonymous = checkBox(form, "투표자 이름 숨기기", editing && poll.optBoolean("anonymous"));
        String originalClose="";
        if(editing&&!poll.optString("closesAt").isEmpty())try{originalClose=LocalDateTime.ofInstant(Instant.parse(poll.optString("closesAt")),ZoneId.of("Asia/Seoul")).format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"));}catch(Exception ignored){}
        EditText closes=field(form,"마감 · YYYY-MM-DD HH:mm (선택)",originalClose,16);
        form.addView(app.link("마감 날짜·시간 선택",TEAL,()->dateAndTime(closes,true)),MATCH,WRAP);
        note(form,"날짜 후보는 YYYY-MM-DD 또는 YYYY-MM-DD HH:mm. 장소 후보는 각 장소 검색으로 연결해 주세요.");
        AlertDialog dialog = formDialog(form, editing ? "투표 수정" : "투표 만들기");
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (question.getText().toString().trim().isEmpty()) { question.setError("투표 제목을 적어 주세요."); return; }
            JSONArray options = new JSONArray();
            int type=kind.getSelectedItemPosition();boolean dates=type==1;
            for (int i = 0; i < candidates.size(); i++) {
                EditText candidate = candidates.get(i);
                String label = candidate.getText().toString().trim();
                if (label.isEmpty()) { if (i < 2) { candidate.setError("후보를 두 개 이상 적어 주세요."); return; } continue; }
                JSONObject option = new JSONObject();
                if (dates) {
                    if (!label.matches("\\d{4}-\\d{2}-\\d{2}( \\d{2}:\\d{2})?")) { candidate.setError("날짜 형식을 확인해 주세요."); return; }
                    try{LocalDate.parse(label.substring(0,10));if(label.length()>10)LocalTime.parse(label.substring(11));}
                    catch(Exception invalid){candidate.setError("날짜와 시간을 확인해 주세요.");return;}
                    put(option, "date", label.substring(0, 10));
                    if (label.length() > 10) put(option, "time", label.substring(11));
                } else {
                    put(option, "label", label);
                    if(type==2){
                        if(placeIds.get(i).isEmpty()){candidate.setError("장소 검색으로 후보를 선택해 주세요.");return;}
                        put(option,"placeId",placeIds.get(i));
                    }else if(editing&&i<original.size()&&label.equals(original.get(i).optString("label"))&&!original.get(i).optString("placeId").isEmpty()){
                        put(option,"placeId",original.get(i).optString("placeId"));
                    }
                }
                options.put(option);
            }
            JSONObject data = request(id, "input", request(null, "question", question.getText().toString().trim(),
                "kind", dates ? "DATE" : "TEXT", "options", options, "multiple", multiple.isChecked(), "anonymous", anonymous.isChecked()));
            JSONObject input = data.optJSONObject("input");
            String deadline=closes.getText().toString().trim();
            if(!deadline.isEmpty())try{put(input,"closesAt",LocalDateTime.parse(deadline.replace(' ','T')).atZone(ZoneId.of("Asia/Seoul")).toInstant().toString());}
            catch(Exception invalid){closes.setError("마감 날짜와 시간을 확인해 주세요.");return;}
            if (editing) {
                put(data, "revision", poll.optInt("revision"));
            } else put(data, "messageId", id);
            change(editing ? "edit-poll" : "create-poll", data, dialog);
        });
    }
    private void dateAndTime(EditText target,boolean requireTime){
        LocalDate current=MainActivity.today();
        new android.app.DatePickerDialog(app,(dialog,year,month,day)->{
            String date=LocalDate.of(year,month+1,day).toString();
            if(!requireTime)target.setText(date);
            android.app.TimePickerDialog time=new android.app.TimePickerDialog(app,(p,h,m)->target.setText(date+" "+String.format(Locale.ROOT,"%02d:%02d",h,m)),18,0,true);
            time.show();
        },current.getYear(),current.getMonthValue()-1,current.getDayOfMonth()).show();
    }

    private void taskForm() {
        taskForm("");
    }
    private void taskForm(String initialTitle) {
        if (!writable || saving) return;
        String id = UUID.randomUUID().toString();
        LinearLayout form = app.col();
        app.pad(form, 18, 8);
        EditText title = field(form, "준비할 일", initialTitle, 200);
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
        assignee.setOnClickListener(view -> NativeDialogs.builder(app).setTitle("담당자")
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

    private static String gameType(String type){
        return "LADDER".equals(type)?"사다리타기":"DRAW".equals(type)?"한 명 뽑기":"돌림판";
    }
    private static String snapshotName(JSONArray rows,String key,String field,String id){
        for(JSONObject row:MainActivity.rows(rows))if(id.equals(row.optString(key)))return row.optString(field);
        return "확인할 수 없는 항목";
    }
    private void game(JSONObject game){
        app.gap(list,10);
        String type=game.optString("type"),id=game.optString("id");
        list.addView(app.txt(game.optString("title"),16,INK,true),MATCH,WRAP);
        note(list,gameType(type)+" · "+game.optInt("round",1)+"회차 · 결과 확정");
        JSONObject result=game.optJSONObject("result");
        if(result==null)return;
        JSONArray participants=game.optJSONArray("members"),options=game.optJSONArray("options");
        LinearLayout outcome=app.col();app.pad(outcome,12,8);outcome.setBackground(app.bg(0xffeaf2ef,12));
        if("LADDER".equals(type)){
            for(JSONObject assignment:rows(result.optJSONArray("assignments"))){
                String person=snapshotName(participants,"id","name",assignment.optString("memberId"));
                String role=snapshotName(options,"id","label",assignment.optString("optionId"));
                outcome.addView(app.txt(person+"  →  "+role,15,TEAL,true),MATCH,WRAP);app.gap(outcome,8);
            }
        } else {
            String winner="DRAW".equals(type)
                ?snapshotName(participants,"id","name",result.optString("memberId"))
                :snapshotName(options,"id","label",result.optString("optionId"));
            outcome.addView(app.txt("당첨 결과",12,TEAL,false));app.gap(outcome,5);
            outcome.addView(app.txt(winner,20,TEAL,true),MATCH,WRAP);
        }
        list.addView(outcome,MATCH,WRAP);
        if(writable)list.addView(app.link("같은 조건으로 다시 하기",TEAL,()->{
            if(!saving)NativeDialogs.builder(app).setTitle("새 회차를 진행할까요?")
                .setMessage("기존 결과는 기록에 남겨요.").setNegativeButton("취소",null)
                .setPositiveButton("다시 하기",(dialog,which)->{
                    String nextId=UUID.randomUUID().toString();
                    change("rerun-game",request(nextId,"previousId",id,"messageId",nextId),null);
                }).show();
        }),MATCH,WRAP);
        app.line(list);
    }
    private void gamePicker(){
        if(!writable||saving)return;
        String[] labels={"돌림판 · 직접 항목","돌림판 · 모임원","한 명 뽑기","사다리타기 · 역할 정하기"};
        NativeDialogs.builder(app).setTitle("함께 놀기").setItems(labels,(dialog,index)->{
            String type=index==3?"LADDER":index==2?"DRAW":"WHEEL";
            gameForm(type,index!=0);
        }).setNegativeButton("취소",null).show();
    }
    private void gameForm(String type,boolean useMembers){
        List<JSONObject> members=rows(club.optJSONArray("members"));
        if(useMembers&&members.size()<2){app.toast("모임원 두 명 이상이 필요해요. 직접 항목 돌림판은 사용할 수 있어요.");return;}
        LinearLayout form=app.col();app.pad(form,18,8);
        EditText title=field(form,"놀이 제목",gameType(type),100);
        boolean[] selected=new boolean[members.size()];
        if(useMembers){
            String[] names=new String[members.size()];
            for(int i=0;i<members.size();i++){
                names[i]=members.get(i).optString("name");selected[i]=members.size()<=12||i<2;
            }
            TextView choice=app.link("참여자 선택 · "+selectedCount(selected)+"명",INK,()->{});
            choice.setOnClickListener(view->{
                boolean[] pending=selected.clone();
                NativeDialogs.builder(app).setTitle("함께할 멤버 선택 · 2~12명")
                    .setMultiChoiceItems(names,pending,(dialog,index,checked)->pending[index]=checked)
                    .setNegativeButton("취소",null).setPositiveButton("적용",(dialog,which)->{
                        System.arraycopy(pending,0,selected,0,selected.length);
                        choice.setText("참여자 선택 · "+selectedCount(selected)+"명");
                    }).show();
            });form.addView(choice,MATCH,WRAP);
        }
        boolean needsOptions=!useMembers||"LADDER".equals(type);
        EditText options=needsOptions?multiField(form,"LADDER".equals(type)?"역할 (참여자마다 하나)":"돌림판 항목 (한 줄에 하나)","",1200):null;
        if(needsOptions)note(form,"항목을 2~12개, 각각 80자 안으로 서로 다르게 적어 주세요.");
        note(form,"서버에서 결과를 확정해 이 대화방에 공유해요.");
        AlertDialog dialog=formDialog(form,gameType(type)+" 만들기");
        String id=UUID.randomUUID().toString();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String name=title.getText().toString().trim();
            if(name.isEmpty()){title.setError("이름을 입력해 주세요.");return;}
            JSONArray ids=new JSONArray(),labels=new JSONArray();
            if(useMembers){
                for(int i=0;i<members.size();i++)if(selected[i])ids.put(members.get(i).optString("id"));
                if(ids.length()<2||ids.length()>12){app.toast("참여자를 2~12명 골라 주세요.");return;}
            }
            if(options!=null){
                Set<String> values=new HashSet<>();
                for(String raw:options.getText().toString().split("\\r?\\n")){
                    String label=raw.trim().replaceAll("\\s+"," ");if(label.isEmpty())continue;
                    String normalized=java.text.Normalizer.normalize(label,java.text.Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);
                    if(label.length()>80||!values.add(normalized)){options.setError("항목을 80자 안으로 중복 없이 적어 주세요.");return;}
                    labels.put(label);
                }
                if(labels.length()<2||labels.length()>12||"LADDER".equals(type)&&labels.length()!=ids.length()){
                    options.setError("LADDER".equals(type)?"참여자 수와 역할 수를 맞춰 주세요.":"항목을 2~12개 입력해 주세요.");return;
                }
            }
            JSONObject input=request(null,"id",id,"type",type,"title",name);
            if(useMembers)put(input,"memberIds",ids);
            if(needsOptions)put(input,"options",labels);
            change("create-game",request(id,"input",input,"messageId",id),dialog);
        });
    }
    private static int selectedCount(boolean[] selected){int count=0;for(boolean value:selected)if(value)count++;return count;}

    private final String[] challengeTypes={"WALK","READING","FOOD","TRAVEL_PHOTO","CUSTOM"};
    private final String[] challengeLabels={"산책","독서","카페·맛집 기록","여행 사진","직접 만들기"};
    private final String[] challengeTitles={"함께 걷는 산책","조금씩 함께 읽기","오늘의 한 곳 기록","여행의 한 장면",""};
    private final String[] challengeDescriptions={"걸으며 발견한 풍경과 오늘의 한마디를 남겨요.","읽은 책과 기억에 남는 생각을 나눠요.",
        "직접 다녀온 카페나 음식점 이야기를 남겨요.","함께 기억하고 싶은 여행 사진과 이야기를 남겨요.",""};
    private void challengePicker(){
        if(!writable||saving)return;
        NativeDialogs.builder(app).setTitle("함께할 챌린지").setItems(challengeLabels,(dialog,index)->challengeForm(index))
            .setNegativeButton("취소",null).show();
    }
    private void challengeForm(int template){
        LinearLayout form=app.col();app.pad(form,18,8);
        EditText title=field(form,"챌린지 이름",challengeTitles[template],100);
        EditText description=multiField(form,"소개",challengeDescriptions[template],1000);
        LocalDate today=MainActivity.today(),start=today,end=today.plusDays(6);
        if(event!=null){
            try{LocalDate from=LocalDate.parse(event.optString("date"));if(from.isAfter(start))start=from;}catch(Exception ignored){}
            LocalDate finalDay=activityEndDay();if(finalDay!=null)end=finalDay;
            else end=start.plusDays(6);
        }
        EditText from=field(form,"시작일 · YYYY-MM-DD",start.toString(),10);
        EditText until=field(form,"종료일 · YYYY-MM-DD",end.toString(),10);
        EditText count=field(form,"주간 목표 횟수",template==2||template==3?"1":"3",1);
        count.setInputType(InputType.TYPE_CLASS_NUMBER);
        note(form,"멤버는 진행 기간 중 하루 한 번 글과 사진으로 인증할 수 있어요.");
        AlertDialog dialog=formDialog(form,"챌린지 만들기");String id=UUID.randomUUID().toString();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String name=title.getText().toString().trim();
            if(name.isEmpty()){title.setError("이름을 입력해 주세요.");return;}
            LocalDate begin,last;int goal;
            try{begin=LocalDate.parse(from.getText().toString());last=LocalDate.parse(until.getText().toString());
                goal=Integer.parseInt(count.getText().toString());}
            catch(Exception invalid){app.toast("날짜 형식과 주간 목표 횟수를 확인해 주세요.");return;}
            if(begin.isBefore(MainActivity.today())||last.isBefore(begin)||last.isAfter(begin.plusDays(365))||goal<1||goal>7){
                app.toast("시작일은 오늘 이후, 기간은 1년 이내, 주간 목표는 1~7회로 선택해 주세요.");return;
            }
            if(event!=null){
                LocalDate first=calendarDay(event.optString("date")),finalDay=activityEndDay();
                if(first!=null&&begin.isBefore(first)||finalDay!=null&&last.isAfter(finalDay)){
                    app.toast("약속 기간 안에서 챌린지를 만들어 주세요.");return;
                }
            }
            JSONObject input=request(null,"id",id,"template",challengeTypes[template],"title",name,
                "description",description.getText().toString().trim(),"startDate",begin.toString(),"endDate",last.toString(),
                "frequency","WEEKLY","weeklyTarget",goal);
            change("create-challenge",request(id,"input",input,"messageId",id),dialog);
        });
    }
    private static LocalDate calendarDay(String value){try{return LocalDate.parse(value);}catch(Exception invalid){return null;}}
    private LocalDate activityEndDay(){
        if(event==null)return null;
        String value=event.optString("endDate");
        return calendarDay(value.isEmpty()?event.optString("date"):value);
    }
    private void challenge(JSONObject challenge){
        app.gap(list,10);
        String id=challenge.optString("id"),today=MainActivity.today().toString();
        String begin=challenge.optString("startDate"),end=challenge.optString("endDate");
        boolean ended=challenge.optBoolean("closed")||end.compareTo(today)<0;
        JSONArray participants=challenge.optJSONArray("participantIds");
        boolean joined=has(participants,actor),certified=false;
        app.gap(list,4);list.addView(app.txt(challenge.optString("title"),16,INK,true),MATCH,WRAP);
        note(list,begin+" ~ "+end+" · "+(ended?"종료":begin.compareTo(today)>0?"준비 중":"진행 중"));
        String description=challenge.optString("description");if(!description.isEmpty())note(list,description);
        int ownWeek=0,total=0;
        LocalDate monday=MainActivity.today().with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        List<JSONObject> certifications=rows(challenge.optJSONArray("certifications"));
        for(JSONObject cert:certifications)if(actor.equals(cert.optString("userId"))){
            total++;if(today.equals(cert.optString("date")))certified=true;
            try{LocalDate day=LocalDate.parse(cert.optString("date"));if(!day.isBefore(monday)&&!day.isAfter(MainActivity.today()))ownWeek++;}catch(Exception ignored){}
        }
        LinearLayout progress=app.col();app.pad(progress,12,9);progress.setBackground(app.bg(0xffeaf2ef,12));
        progress.addView(app.txt("참여 "+(participants==null?0:participants.length())+"명 · 전체 인증 "+certifications.size()+"회",14,TEAL,true),MATCH,WRAP);
        app.gap(progress,5);progress.addView(app.txt("내 이번 주 "+ownWeek+" / "+challenge.optInt("weeklyTarget",1)+"회 · 누적 "+total+"회",13,INK,false));
        list.addView(progress,MATCH,WRAP);app.gap(list,8);
        if(writable&&!ended){
            if(!joined)list.addView(app.btn("챌린지 참가",true,()->change("join-challenge",request(id),null)),MATCH,WRAP);
            else{
                if(!certified&&begin.compareTo(today)<=0)list.addView(app.btn("오늘 인증하기",true,()->certificationForm(challenge)),MATCH,WRAP);
                else note(list,certified?"오늘 인증을 완료했어요.":"시작일부터 인증할 수 있어요.");
                list.addView(app.link("참가 취소",GRAY,()->NativeDialogs.builder(app).setTitle("챌린지 참가를 취소할까요?")
                    .setNegativeButton("유지",null).setPositiveButton("참가 취소",(dialog,which)->change("leave-challenge",request(id),null)).show()),MATCH,WRAP);
            }
            if(editor()||actor.equals(challenge.optString("createdBy")))list.addView(app.link("챌린지 종료",RED,()->NativeDialogs.builder(app)
                .setTitle("챌린지를 종료할까요?").setNegativeButton("취소",null).setPositiveButton("종료",(dialog,which)->change("close-challenge",request(id),null)).show()),MATCH,WRAP);
        }
        if(!certifications.isEmpty()){
            list.addView(app.link("인증 기록 "+certifications.size()+"개",TEAL,()->challengeRecords(challenge)),MATCH,WRAP);
        }
        app.line(list);
    }
    private void challengeRecords(JSONObject challenge){
        LinearLayout records=app.col();app.pad(records,18,8);
        ScrollView scroll=new ScrollView(app);scroll.addView(records,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("챌린지 인증 기록").setView(scroll).setPositiveButton("닫기",null).create();
        List<JSONObject> certifications=rows(challenge.optJSONArray("certifications"));
        for(int i=certifications.size()-1;i>=0;i--){
            JSONObject cert=certifications.get(i);String author=memberName(cert.optString("userId"));
            records.addView(app.txt(author+" · "+cert.optString("date"),14,INK,true),MATCH,WRAP);app.gap(records,4);
            records.addView(app.txt(cert.optString("text"),14,INK,false),MATCH,WRAP);
            JSONObject photo=cert.optJSONObject("photo");
            if(photo!=null&&photos!=null){
                String path=photo.optString("dataUrl");
                if(path.matches("/api/media/[a-f0-9-]{36}")){
                    app.gap(records,8);ImageView image=new ImageView(app);image.setContentDescription("챌린지 인증 사진");
                    image.setBackground(app.bg(LIGHT,10));image.setClipToOutline(true);records.addView(image,MATCH,app.dp(160));
                    photos.display(image,path,dialog::isShowing);
                }
            }
            app.gap(records,10);app.line(records);app.gap(records,10);
        }
        dialog.show();
    }
    private String memberName(String id){return snapshotName(club.optJSONArray("members"),"id","name",id);}
    private void certificationForm(JSONObject challenge){
        LinearLayout form=app.col();app.pad(form,18,8);
        EditText text=multiField(form,"오늘 인증 내용","",1000);
        TextView status=app.txt("사진 없음",13,GRAY,false);form.addView(status,MATCH,WRAP);
        JSONObject[] attachment={null};boolean[] loading={false};AlertDialog[] editor={null};
        if(photos!=null){
            form.addView(app.btn("인증 사진 첨부",false,()->{
                if(loading[0])return;
                photos.choose(()->{loading[0]=true;status.setText("사진을 준비하는 중…");},url->{
                    loading[0]=false;if(editor[0]==null||!editor[0].isShowing())return;
                    try{
                        if(!url.startsWith("data:image/jpeg;base64,"))throw new IllegalArgumentException();
                        byte[] bytes=android.util.Base64.decode(url.substring(url.indexOf(',')+1),android.util.Base64.DEFAULT);
                        attachment[0]=request(null,"name","인증사진.jpg","mime","image/jpeg","size",bytes.length,"dataUrl",url);
                        status.setText("인증 사진 선택됨");
                    }catch(Exception invalid){status.setText("사진을 준비하지 못했어요.");}
                },()->{loading[0]=false;status.setText("사진을 준비하지 못했어요.");});
            }),MATCH,WRAP);
            form.addView(app.link("사진 제거",GRAY,()->{if(!loading[0]){attachment[0]=null;status.setText("사진 없음");}}),MATCH,WRAP);
        }
        editor[0]=formDialog(form,"오늘 챌린지 인증");
        editor[0].getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            if(loading[0]){app.toast("사진을 준비하고 있어요.");return;}
            String body=text.getText().toString().trim();if(body.isEmpty()){text.setError("인증 내용을 입력해 주세요.");return;}
            JSONObject input=request(null,"text",body);if(attachment[0]!=null)put(input,"photo",attachment[0]);
            change("certify-challenge",request(challenge.optString("id"),"input",input),editor[0]);
        });
    }

    private EditText field(LinearLayout form, String label, String value, int maximum) {
        note(form, label);
        EditText input = app.input(label, value, maximum);
        input.setInputType(InputType.TYPE_CLASS_TEXT);
        form.addView(input, MATCH, WRAP);
        return input;
    }
    private EditText multiField(LinearLayout form,String label,String value,int maximum){
        EditText input=field(form,label,value,maximum);
        input.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setSingleLine(false);input.setMinLines(3);input.setMaxLines(6);
        input.setGravity(android.view.Gravity.TOP|android.view.Gravity.START);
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
        AlertDialog dialog = NativeDialogs.builder(app).setTitle(title).setView(scroll)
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
            if("create-game".equals(action)||"rerun-game".equals(action)||"create-challenge".equals(action)){
                focus=data.optString("id");
                if(list!=null&&list.getParent() instanceof ScrollView)((ScrollView)list.getParent()).scrollTo(0,0);
            }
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
