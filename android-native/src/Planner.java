package kr.moimin.android;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.content.DialogInterface;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.DateTimeException;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static kr.moimin.android.NativeUi.*;

/** Drafts live in the current form. Only an explicit Save mutates the local workspace. */
final class Planner {
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("M월 d일 (E)", Locale.KOREAN);
    private static final String[] KINDS = {"HOBBY", "FAMILY", "FRIENDS", "GUIDE"};
    private static final String[] LABELS = {"취미", "가족", "친구", "가이드"};
    private static final Pattern AREA = Pattern.compile("(서울|부산|인천|경기|광주|대전|대구|강원|세종|제주|울산|전남|전북|충남|충북|경남|경북)(?:특별시|광역시|도)?(?:\\s+([가-힣]{1,7}[구시군]))?(?:\\s+([가-힣0-9]{1,8}[동읍면]))?");
    private static final Pattern NUMERIC_DAY = Pattern.compile("(?<![0-9])(?:(20[0-9]{2})[-./년]\\s*)?([0-9]{1,2})[-./월]\\s*([0-9]{1,2})(?:일|\\b|$)");
    private static final Pattern WEEKDAY = Pattern.compile("(?:(다음|이번)\\s*주\\s*)?([월화수목금토일])요일");
    private static final Pattern HOUR = Pattern.compile("(?<![0-9])(오전|오후|저녁|아침|밤)?\\s*([0-9]{1,2})(?:시(?!간)(?:\\s*(?:([0-9]{1,2})분|(반)))?|:([0-9]{2})(?![0-9]))");
    private final MainActivity a;
    Planner(MainActivity activity) { a = activity; }

    private static void set(JSONObject row, String key, Object value) {
        try { row.put(key, value); } catch (JSONException invalid) { throw new IllegalArgumentException(invalid); }
    }
    private static boolean includes(JSONObject obj, String key, String value) {
        JSONArray ids = obj.optJSONArray(key);
        if (ids != null) for (int i=0; i<ids.length(); i++) if (value.equals(ids.optString(i))) return true;
        return false;
    }
    private boolean signedIn() { return a.signedIn() && a.uid != null && !a.uid.isEmpty() && a.find("members", a.uid) != null; }
    private boolean member(JSONObject group) {
        if (group == null || !signedIn() || group.optBoolean("archived") || includes(group, "blockedMemberIds", a.uid)
                || !includes(group, "memberIds", a.uid)) return false;
        JSONObject temp = group.optJSONObject("temporaryRoom");
        if (temp == null) return true;
        if (temp.has("closedAt") || "TRASH".equals(temp.optString("disposition"))) return false;
        try { return !temp.has("expiresAt") || Instant.parse(temp.optString("expiresAt")).isAfter(Instant.now()); }
        catch (DateTimeException ignored) { return false; }
    }
    private boolean editor(JSONObject group, JSONObject event) {
        return member(group) && event != null && group.optString("id").equals(event.optString("groupId"))
                && "PLANNED".equals(event.optString("status"))
                && (a.uid.equals(group.optString("ownerId")) || includes(group, "managerIds", a.uid)
                || a.uid.equals(event.optString("leadId")) || includes(event, "editorIds", a.uid));
    }
    private void unavailable(String message) {
        LinearLayout page = a.scroll(a.screen("일정 확인", true));
        a.gap(page, 26);
        page.addView(a.txt(message, 16, INK, true));
        a.gap(page, 18);
        page.addView(a.btn("돌아가기", true, a::back));
    }
    private static String value(EditText field) { return field.getText().toString().trim(); }
    private void watch(EditText input, Runnable changed) {
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence text, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence text, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable text) { changed.run(); }
        });
    }
    private void label(LinearLayout page, String text) {
        a.gap(page, 20);
        page.addView(a.txt(text, 14, INK, true));
        a.gap(page, 8);
    }
    private void sample(LinearLayout page, String label, EditText field, String value) {
        LinearLayout line = a.row(); a.gap(page, 5);
        line.addView(a.txt(label, 14, INK, true), a.fill());
        TextView link = a.link("예시 넣기", RED, () -> { field.setText(value); field.setSelection(field.length()); });
        line.addView(link); page.addView(line, MATCH, WRAP);
        watch(field, () -> link.setVisibility(value(field).isEmpty() ? View.VISIBLE : View.INVISIBLE));
    }
    private EditText notes(LinearLayout page, String title, String hint, String body) {
        label(page, title);
        EditText field = a.input(hint, body, 2000);
        field.setSingleLine(false);
        field.setMinLines(2);
        field.setMaxLines(7);
        field.setGravity(Gravity.START | Gravity.TOP);
        page.addView(field, MATCH, WRAP);
        return field;
    }
    private void footer(LinearLayout body, String text, Runnable save) {
        a.line(body);
        LinearLayout bar = a.col();
        a.pad(bar, 18, 10);
        bar.addView(a.btn(text, true, save), MATCH, WRAP);
        body.addView(bar, MATCH, WRAP);
    }
    private static String region(String text) {
        Matcher match = AREA.matcher(text);
        if (!match.find()) return "";
        return match.group(1) + (match.group(2)==null ? "" : " " + match.group(2))
                + (match.group(3)==null ? "" : " " + match.group(3));
    }
    private String cover(String title) {
        String id = title.matches(".*(책|독서|서점|읽기).*") ? "discovery-busan-books"
                : title.matches(".*(달리기|마라톤|러닝).*") ? "discovery-busan-running"
                : title.matches(".*(게임|보드).*") ? "discovery-busan-boardgame"
                : title.matches(".*(식사|회식|맛집|음식|저녁|한 끼|점심).*") ? "public-busan-food"
                : title.matches(".*(커피|카페|차 한잔|디저트).*") ? "discovery-gwangan-cafe"
                : title.contains("배드민턴") ? "discovery-busan-badminton"
                : title.matches(".*(댕댕|강아지|반려|산책견).*") ? "discovery-busan-pets"
                : title.matches(".*(음악|노래|콘서트).*") ? "discovery-busan-music" : "discovery-seoul-forest";
        JSONObject fixture = a.find("groups", id);
        return fixture == null ? "" : fixture.optString("cover");
    }
    private JSONObject newGroup(String name, String type, String area, String intro, String image) {
        JSONObject group = new JSONObject();
        set(group, "id", "group-" + UUID.randomUUID()); set(group, "name", name); set(group, "region", area);
        set(group, "kind", type); set(group, "introduction", intro); set(group, "cover", image);
        set(group, "visibility", "PRIVATE"); set(group, "ownerId", a.uid);
        set(group, "memberIds", new JSONArray().put(a.uid)); set(group, "managerIds", new JSONArray());
        set(group, "interestPlaceIds", new JSONArray()); set(group, "createdAt", Instant.now().toString());
        set(group, "sourceKind", "LOCAL"); set(group, "archived", false); set(group, "promotionPublished", false);
        return group;
    }
    private boolean editableGroup(JSONObject item) {
        return member(item) && a.uid.equals(item.optString("ownerId"))
                && "PRIVATE".equals(item.optString("visibility")) && !"ACTIVITY".equals(item.optString("spaceType"));
    }
    void group() { group(""); }
    void group(String groupId) {
        if (!signedIn()) { unavailable("로그인한 다음 모임을 만들 수 있어요."); return; }
        boolean editing = groupId != null && !groupId.isEmpty();
        JSONObject original = editing ? a.find("groups", groupId) : new JSONObject();
        if (editing && !editableGroup(original)) { unavailable("모임장만 내 비공개 모임을 수정할 수 있어요."); return; }
        LinearLayout body = a.screen(editing ? "모임 수정" : "모임 만들기", true), page = a.scroll(body);
        EditText title = a.input("예) 서울 마포구 주말 독서 모임", original.optString("name"), 60);
        if (editing) label(page, "모임 이름");
        else sample(page, "모임 이름", title, "서울 마포구 주말 독서 모임");
        page.addView(title, MATCH, WRAP);
        if (!editing) {
            a.gap(page, 8);
            page.addView(a.txt("이름을 적으면 종류와 지역을 찾아 채워요. 직접 바꿔도 돼요.", 13, GRAY, false));
        }
        label(page, "모임 종류");
        LinearLayout types = a.row();
        page.addView(types, MATCH, WRAP);
        int[] selected = {0};
        for (int i=0; i<KINDS.length; i++) if (KINDS[i].equals(original.optString("kind"))) selected[0] = i;
        boolean[] edited = {editing, editing};
        TextView[] choices = new TextView[KINDS.length];
        Runnable refresh = () -> {
            for (int i=0; i<choices.length; i++) {
                boolean on = selected[0] == i;
                choices[i].setSelected(on); choices[i].setTextColor(on ? WHITE : GRAY);
                choices[i].setBackground(a.bg(on ? INK : LIGHT, 14));
            }
        };
        for (int i=0; i<choices.length; i++) {
            final int idx = i;
            if (i>0) a.gap(types, 6);
            TextView option = a.chip(LABELS[i], i==selected[0], () -> { edited[0] = true; selected[0] = idx; refresh.run(); });
            a.pad(option, 3, 10); option.setMinHeight(a.dp(44));
            choices[i] = option; types.addView(option, a.fill());
        }
        label(page, "활동 지역  ·  선택");
        EditText area = a.input("시·도, 구나 동까지 적어 주세요", original.optString("region"), 100);
        page.addView(area, MATCH, WRAP);
        watch(area, () -> { if (area.hasFocus()) edited[1] = true; });
        watch(title, () -> {
            String line = value(title);
            if (!edited[0]) {
                selected[0] = line.matches(".*(가족|부모님|형제|자매|친척).*") ? 1
                        : line.matches(".*(친구|동창|동기|동료).*") ? 2 : line.contains("가이드") ? 3 : 0;
                refresh.run();
            }
            if (!edited[1]) area.setText(region(line));
        });
        EditText intro = notes(page, "모임 소개  ·  선택", "함께 하고 싶은 일을 간단히 적어 보세요.", original.optString("introduction"));
        label(page, "대표 사진  ·  기본 이미지");
        String[] pick = {original.optString("cover")};
        LinearLayout photos = a.strip(page);
        ArrayList<String> images = new ArrayList<>();
        if (!pick[0].isEmpty()) images.add(pick[0]);
        for (String id : new String[]{"discovery-seoul-forest","public-busan-food","discovery-gwangan-cafe","discovery-busan-books",
                "discovery-busan-boardgame","discovery-busan-badminton","discovery-busan-running","discovery-busan-pets",
                "discovery-busan-craft","discovery-busan-music"}) {
            JSONObject fixture = a.find("groups", id);
            String path = fixture == null ? "" : fixture.optString("cover");
            if (!path.isEmpty() && !images.contains(path)) images.add(path);
        }
        Runnable updatePhoto = () -> {
            String now = pick[0].isEmpty() ? cover(value(title)) : pick[0];
            for (int i=0; i<images.size(); i++) {
                View tile = photos.getChildAt(i);
                boolean selectedPhoto = images.get(i).equals(now);
                tile.setBackground(a.bg(selectedPhoto ? CORAL : WHITE, 13));
                tile.setSelected(selectedPhoto);
            }
        };
        for (String image : images) {
            LinearLayout tile = a.col(); a.pad(tile, 3, 3); tile.addView(a.photo(image, 56, 10));
            tile.setContentDescription("대표 사진 " + (photos.getChildCount()+1));
            a.tappable(tile, () -> { pick[0] = image; updatePhoto.run(); });
            LinearLayout.LayoutParams params = a.lp(WRAP, WRAP); params.setMarginEnd(a.dp(6));
            photos.addView(tile, params);
        }
        updatePhoto.run();
        watch(title, updatePhoto);
        a.gap(page, 16);
        page.addView(a.txt("비공개 모임으로 이 기기에만 저장돼요.", 13, GRAY, false));
        footer(body, editing ? "수정 완료" : "모임 만들기", () -> {
            if (!signedIn()) { a.toast("다시 로그인해 주세요."); return; }
            String name = value(title);
            if (name.isEmpty()) { title.setError("모임 이름을 적어 주세요."); title.requestFocus(); return; }
            String photo = pick[0].isEmpty() ? cover(name) : pick[0];
            JSONObject group;
            if (editing) {
                group = a.find("groups", groupId);
                if (!editableGroup(group)) { a.toast("모임을 다시 확인해 주세요."); return; }
                set(group, "name", name); set(group, "kind", KINDS[selected[0]]); set(group, "region", value(area));
                set(group, "introduction", value(intro)); set(group, "cover", photo);
            } else {
                group = newGroup(name, KINDS[selected[0]], value(area), value(intro), photo);
                a.state.optJSONArray("groups").put(group);
            }
            a.save(); a.finishForm("group:" + group.optString("id"));
        });
    }

    static LocalDate dateIn(String title, LocalDate today) {
        Matcher m = NUMERIC_DAY.matcher(title);
        if (m.find()) {
            try {
                LocalDate d = LocalDate.of(m.group(1)==null ? today.getYear() : Integer.parseInt(m.group(1)),
                        Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
                return m.group(1)==null && d.isBefore(today) ? d.plusYears(1) : d;
            } catch (DateTimeException invalid) { return null; }
        }
        if (title.contains("모레")) return today.plusDays(2);
        if (title.contains("내일")) return today.plusDays(1);
        if (title.contains("오늘")) return today;
        m = WEEKDAY.matcher(title);
        if (m.find()) {
            DayOfWeek day = DayOfWeek.of("월화수목금토일".indexOf(m.group(2)) + 1);
            if ("다음".equals(m.group(1))) return today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)).with(day);
            if ("이번".equals(m.group(1))) return today.with(day);
            return today.with(TemporalAdjusters.nextOrSame(day));
        }
        if (title.matches(".*다음\\s*주말.*")) return today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)).with(DayOfWeek.SATURDAY);
        if (title.contains("주말")) return today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SATURDAY));
        return null;
    }
    static String timeIn(String title) {
        Matcher m = HOUR.matcher(title);
        if (!m.find()) return "";
        int hour = Integer.parseInt(m.group(2));
        int minute = m.group(3) != null ? Integer.parseInt(m.group(3)) : m.group(4) != null ? 30
                : m.group(5) != null ? Integer.parseInt(m.group(5)) : 0;
        if (m.group(1) != null) {
            if (hour == 0 || hour > 12) return "";
            hour %= 12;
            if (m.group(1).matches("오후|저녁|밤")) hour += 12;
        }
        return hour > 23 || minute > 59 ? "" : LocalTime.of(hour, minute).toString();
    }

    void appointment(String groupId, String activityId, String placeId) {
        if (!signedIn()) { unavailable("로그인한 다음 약속을 만들 수 있어요."); return; }
        new Draft().show(groupId == null ? "" : groupId, activityId == null ? "" : activityId,
                placeId == null ? "" : placeId);
    }

    private final class Draft {
        JSONObject event, group, place;
        boolean editing, placeChanged, dateChosen, timeChosen;
        int revision;
        String start = "", end = "", time = "";
        EditText title, description;
        TextView dateButton, timeButton, groupButton, placeName, placeHint;
        LinearLayout placeImage;
        View clearPlace;
        final String self = a.uid;

        void show(String groupId, String activityId, String placeId) {
            editing = !activityId.isEmpty();
            event = editing ? a.find("activities", activityId) : new JSONObject();
            if (editing && event == null) { unavailable("약속을 찾지 못했어요."); return; }
            if (editing && groupId.isEmpty()) groupId = event.optString("groupId");
            group = groupId.isEmpty() ? null : a.find("groups", groupId);
            if (editing ? !editor(group, event) : !groupId.isEmpty() && (!member(group) || "ACTIVITY".equals(group.optString("spaceType")))) {
                unavailable("이 모임에서 약속을 관리할 권한이 없어요."); return;
            }
            revision = event.optInt("revision");
            start = event.optString("date"); end = event.optString("endDate", start); time = event.optString("startTime");
            String oldVenue = event.optString("venuePlaceId");
            String venue = placeId.isEmpty() ? oldVenue : placeId;
            place = venue.isEmpty() ? null : a.find("places", venue);
            if (!placeId.isEmpty() && place == null) { unavailable("장소를 다시 선택해 주세요."); return; }
            placeChanged = !placeId.isEmpty() && !placeId.equals(oldVenue);
            LinearLayout body = a.screen(editing ? "약속 수정" : "약속 만들기", true);
            LinearLayout page = a.scroll(body);
            if (group == null) {
                groupButton = a.btn("일회성 약속  ·  모임 선택", false, this::chooseGroup);
                a.gap(page, 10); page.addView(groupButton, MATCH, WRAP);
            } else {
                a.gap(page, 12); page.addView(a.badge(group.optString("name"), RED, BLUSH));
            }
            title = a.input("예) 내일 오후 2시 서울숲 산책", event.optString("title"), 80);
            if (editing) label(page, "약속 이름");
            else {
                String destination = place != null ? place.optString("name")
                        : group != null && group.optString("region").startsWith("부산") ? "해운대해수욕장" : "서울숲";
                sample(page, "약속 이름", title, "내일 오후 2시 " + destination + "에서 만나요");
            }
            page.addView(title, MATCH, WRAP);
            if (!editing) {
                a.gap(page, 8); page.addView(a.txt("한 줄로 적으면 날짜와 시간을 채워요. 등록된 장소 이름도 찾아요.", 13, GRAY, false));
            }
            LinearLayout header = a.row();
            a.gap(page, 10);
            header.addView(a.txt("날짜와 시간", 14, INK, true), a.fill());
            header.addView(a.link("나중에 정하기", GRAY, () -> {
                start = end = time = ""; dateChosen = timeChosen = true; updateSchedule();
            }));
            page.addView(header, MATCH, WRAP);
            LinearLayout when = a.row();
            dateButton = a.btn("", false, this::pickDate);
            timeButton = a.btn("", false, this::pickTime);
            a.withIcon(dateButton, "calendardays", GRAY, 17); a.withIcon(timeButton, "clock", GRAY, 17);
            when.addView(dateButton, a.fill()); a.gap(when, 8); when.addView(timeButton, a.fill());
            page.addView(when, MATCH, WRAP);
            updateSchedule();
            label(page, "만날 장소");
            LinearLayout venueBox = a.row();
            a.pad(venueBox, 12, 12); venueBox.setBackground(a.border(WHITE, 14));
            placeImage = a.col(); venueBox.addView(placeImage); a.gap(venueBox, 11);
            LinearLayout text = a.col();
            placeName = a.txt("", 15, INK, true); placeHint = a.txt("", 13, GRAY, false);
            text.addView(placeName); a.gap(text, 4); text.addView(placeHint);
            venueBox.addView(text, a.fill()); a.gap(venueBox, 6); venueBox.addView(a.icon("chevronright", 18, GRAY));
            a.tappable(venueBox, this::pickPlace);
            page.addView(venueBox, MATCH, WRAP);
            clearPlace = a.link("장소 선택 해제", GRAY, () -> choosePlace(null));
            page.addView(clearPlace);
            describePlace();
            description = notes(page, "안내  ·  선택", "출구, 준비물, 비용 등 필요한 안내를 적어 주세요.", event.optString("description"));
            if (!editing) watch(title, this::draftFromLine);
            a.gap(page, 14);
            page.addView(a.txt("이 기기에만 저장되며 초대가 자동으로 발송되지 않아요.", 13, GRAY, false));
            footer(body, editing ? "수정 완료" : "약속 만들기", this::save);
        }

        void chooseGroup() {
            ArrayList<JSONObject> groups = new ArrayList<>();
            ArrayList<String> names = new ArrayList<>();
            groups.add(null); names.add("일회성 약속");
            JSONArray list = a.state.optJSONArray("groups");
            for (int i=0; i<list.length(); i++) {
                JSONObject candidate = list.optJSONObject(i);
                if (member(candidate) && !"ACTIVITY".equals(candidate.optString("spaceType"))) {
                    groups.add(candidate); names.add(candidate.optString("name"));
                }
            }
            new AlertDialog.Builder(a).setTitle("어디에서 만날까요?").setItems(names.toArray(new String[0]), (d,i) -> {
                group = groups.get(i);
                groupButton.setText(names.get(i) + "  ·  모임 변경");
            }).show();
        }

        void draftFromLine() {
            String line = value(title);
            if (!dateChosen) {
                LocalDate date = dateIn(line, MainActivity.today());
                start = end = date == null ? "" : date.toString();
            }
            if (!timeChosen) time = timeIn(line);
            updateSchedule();
            if (placeChanged) return;
            JSONObject exact = null;
            JSONArray places = a.state.optJSONArray("places");
            for (int i=0; i<places.length(); i++) {
                JSONObject candidate = places.optJSONObject(i);
                String name = candidate.optString("name");
                if (name.length() >= 2 && line.contains(name) && (exact == null || name.length() > exact.optString("name").length())) {
                    exact = candidate;
                }
            }
            if (exact != place) { place = exact; describePlace(); }
        }

        void updateSchedule() {
            String dates = start.isEmpty() ? "날짜 선택" : DAY.format(LocalDate.parse(start));
            if (!end.isEmpty() && !start.equals(end)) dates += "\n~ " + DAY.format(LocalDate.parse(end));
            dateButton.setText(dates); timeButton.setText(time.isEmpty() ? "시간 선택" : time);
        }
        void pickDate() {
            LocalDate initial = start.isEmpty() ? MainActivity.today() : LocalDate.parse(start);
            DatePickerDialog picker = new DatePickerDialog(a, (v, y, m, d) -> {
                LocalDate date = LocalDate.of(y, m+1, d);
                long span = start.isEmpty() || end.isEmpty() ? 0 : ChronoUnit.DAYS.between(LocalDate.parse(start), LocalDate.parse(end));
                JSONArray days = MainActivity.obj(event, "journey").optJSONArray("days");
                if (days != null) span = Math.max(span, days.length() - 1);
                start = date.toString(); end = date.plusDays(Math.max(0, span)).toString();
                dateChosen = true; updateSchedule();
            }, initial.getYear(), initial.getMonthValue()-1, initial.getDayOfMonth());
            picker.show();
        }
        void pickTime() {
            LocalTime initial = time.isEmpty() ? LocalTime.of(18,0) : LocalTime.parse(time);
            TimePickerDialog picker = new TimePickerDialog(a, (v,h,m) -> {
                time = LocalTime.of(h,m).toString(); timeChosen = true; updateSchedule();
                if (start.isEmpty()) pickDate();
            }, initial.getHour(), initial.getMinute(), true);
            picker.setButton(DialogInterface.BUTTON_NEUTRAL, "시간 미정", (d,i) -> {
                time = ""; timeChosen = true; updateSchedule();
            });
            picker.show();
        }
        void choosePlace(JSONObject selected) {
            placeChanged = true; place = selected; describePlace();
        }
        void describePlace() {
            String name = place != null ? place.optString("name") : placeChanged ? "" : event.optString("meetingPoint");
            placeName.setText(name.isEmpty() ? "장소 검색" : name);
            String subtitle = place != null ? place.optString("address") : name.isEmpty()
                    ? "추천 후보에서 고르거나 나중에 정해요" : event.optString("address", "장소 변경");
            placeHint.setText(subtitle); clearPlace.setVisibility(name.isEmpty() ? View.GONE : View.VISIBLE);
            placeImage.removeAllViews();
            if (place != null && !place.optString("image").isEmpty()) placeImage.addView(a.photo(place.optString("image"), 46, 11));
            else placeImage.addView(a.icon("mappin", 22, CORAL));
        }
        void pickPlace() {
            a.dismissKeys();
            LinearLayout content = a.col(); a.pad(content, 17, 8);
            EditText query = a.input("지역, 이름, 원하는 분위기 검색", "", 100);
            content.addView(query, MATCH, WRAP); a.gap(content, 8);
            ListView list = new ListView(a);
            list.setDividerHeight(0);
            TextView empty = a.txt("찾는 장소가 없어요. 다른 검색어를 입력해 보세요.", 14, GRAY, false);
            content.addView(empty); list.setEmptyView(empty);
            content.addView(list, MATCH, Math.min(a.dp(380), a.getResources().getDisplayMetrics().heightPixels/2));
            String initial = value(title);
            if (initial.isEmpty() && group != null) initial = group.optString("region");
            final String suggestion = initial;
            List<JSONObject> rows = new ArrayList<>(a.ranked(suggestion, true));
            if (rows.isEmpty()) rows.addAll(a.ranked("", true));
            BaseAdapter adapter = new BaseAdapter() {
                public int getCount() { return rows.size(); }
                public JSONObject getItem(int index) { return rows.get(index); }
                public long getItemId(int i) { return i; }
                public View getView(int i, View view, ViewGroup parent) {
                    JSONObject row = rows.get(i);
                    LinearLayout result = a.row(); a.pad(result, 0, 9);
                    result.addView(a.photo(row.optString("image"), 46, 10)); a.gap(result, 10);
                    LinearLayout text = a.col(); text.addView(a.txt(row.optString("name"), 15, INK, true));
                    a.gap(text, 4); text.addView(a.txt(row.optString("area") + " · " + kind(row.optString("kind")), 13, GRAY, false));
                    result.addView(text, a.fill());
                    if (place != null && place.optString("id").equals(row.optString("id"))) result.addView(a.icon("check", 18, CORAL));
                    return result;
                }
            };
            list.setAdapter(adapter);
            Runnable search = () -> {
                String text = value(query);
                rows.clear(); rows.addAll(a.ranked(text.isEmpty() ? suggestion : text, true));
                if (text.isEmpty() && rows.isEmpty()) rows.addAll(a.ranked("", true));
                adapter.notifyDataSetChanged(); list.setSelection(0);
            };
            watch(query, () -> { query.removeCallbacks(search); query.postDelayed(search, 170); });
            AlertDialog dialog = new AlertDialog.Builder(a).setTitle("만날 장소 고르기").setView(content)
                    .setNegativeButton("닫기", null).create();
            list.setOnItemClickListener((parent, v, index, id) -> {
                if (index < rows.size()) { choosePlace(rows.get(index)); dialog.dismiss(); }
            });
            dialog.setOnDismissListener(d -> query.removeCallbacks(search)); dialog.show();
        }

        void save() {
            if (!self.equals(a.uid) || !signedIn()) { a.toast("다시 로그인해 주세요."); return; }
            String name = value(title), intro = value(description);
            if (name.isEmpty()) { title.setError("약속 이름을 적어 주세요."); title.requestFocus(); return; }
            if (start.isEmpty() && !time.isEmpty()) { a.toast("시간에 맞는 날짜를 정해 주세요."); pickDate(); return; }
            if (!start.isEmpty() && !start.equals(event.optString("date")) && LocalDate.parse(start).isBefore(MainActivity.today())) {
                a.toast("오늘 이후 날짜를 선택해 주세요."); pickDate(); return;
            }
            String endTime = event.optString("endTime");
            if (!time.isEmpty() && !endTime.isEmpty() && start.equals(end) && time.compareTo(endTime)>=0) {
                a.toast("기존 종료 시간 " + endTime + " 전에 시작하도록 정해 주세요."); pickTime(); return;
            }
            JSONObject current = group == null ? null : a.find("groups", group.optString("id"));
            if (editing) {
                JSONObject latest = a.find("activities", event.optString("id"));
                if (!editor(current, latest) || latest.optInt("revision") != revision) {
                    a.toast("약속이 변경됐어요. 다시 열어 확인해 주세요."); return;
                }
                event = latest;
            } else if (group != null && (!member(current) || "ACTIVITY".equals(current.optString("spaceType")))) {
                a.toast("모임을 다시 선택해 주세요."); return;
            }
            String image = place != null && !place.optString("image").isEmpty() ? place.optString("image") : cover(name);
            if (current == null) {
                current = newGroup(name, "FRIENDS", place == null ? region(name) : place.optString("area"), intro, image);
                JSONObject temp = new JSONObject();
                set(temp, "purpose", name.contains("회식") ? "DINNER" : name.matches(".*(영업|고객|접대).*") ? "BUSINESS" : "GATHERING");
                set(current, "spaceType", "ACTIVITY"); set(current, "temporaryRoom", temp);
                a.state.optJSONArray("groups").put(current);
            }
            if (!editing) {
                set(event, "id", "appointment-" + UUID.randomUUID()); set(event, "groupId", current.optString("id"));
                set(event, "cover", image); set(event, "referenceImage", true); set(event, "kind", "MEETUP");
                set(event, "leadId", a.uid); set(event, "status", "PLANNED"); set(event, "editorIds", new JSONArray());
                JSONObject participants = new JSONObject(); set(participants, self, "JOINED");
                set(event, "participants", participants); set(event, "arrivedIds", new JSONArray()); set(event, "meetingPoint", "");
                a.state.optJSONArray("activities").put(event);
            } else if (!start.equals(event.optString("date"))) {
                shiftJourney(event.optJSONObject("journey"), start);
            }
            if (editing && placeChanged && event.optBoolean("referenceImage") && !event.has("journey")) {
                set(event, "cover", image);
                if ("ACTIVITY".equals(current.optString("spaceType"))) set(current, "cover", image);
            }
            if (editing && "ACTIVITY".equals(current.optString("spaceType"))) {
                set(current, "name", name); set(current, "introduction", intro);
            }
            set(event, "title", name); set(event, "description", intro);
            set(event, "date", start); set(event, "endDate", end); set(event, "startTime", time.isEmpty() ? null : time);
            if (time.isEmpty()) event.remove("endTime");
            if (placeChanged || (!editing && place != null)) {
                set(event, "meetingPoint", place == null ? "" : place.optString("name"));
                set(event, "venuePlaceId", place == null ? null : place.optString("id"));
                set(event, "address", place == null ? null : place.optString("address"));
                for (String key : new String[]{"lat", "lng"}) set(event, key, place == null ? null : place.opt(key));
            }
            set(event, "revision", revision + 1);
            a.save(); a.finishForm("activity:" + event.optString("id"));
        }
    }

    private static void shiftJourney(JSONObject trip, String start) {
        if (trip == null) return;
        JSONArray days = trip.optJSONArray("days");
        if (days == null) return;
        if (trip.has("startDate")) set(trip, "startDate", start.isEmpty() ? null : start);
        for (int i=0; i<days.length(); i++) {
            JSONObject day = days.optJSONObject(i);
            if (day != null) set(day, "date", start.isEmpty() ? "" : LocalDate.parse(start).plusDays(i).toString());
        }
    }
    private static String kind(String code) {
        switch (code) {
            case "CAFE": return "카페"; case "FOOD": return "음식점"; case "STAY": return "숙소";
            case "SHOP": return "쇼핑"; case "LEISURE": return "레저"; default: return "명소";
        }
    }
}
