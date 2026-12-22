package kr.moimin.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Rect;

import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.text.Editable;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import org.json.JSONArray;
import static kr.moimin.android.MainActivity.has;
import static kr.moimin.android.MainActivity.put;
import org.json.JSONObject;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.IntFunction;

/** Android Views for the local review workspace. Room access always follows membership. */
final class Community {
    private static final int FULL = -1, WRAP = -2, PICK_PHOTO = 5261;
    private static final int INK = 0xff202121, MUTED = 0xff696e72, LIGHT = 0xfff3f4f5;
    private static final int ACCENT = 0xffea593e, RUST = 0xffb83926, BLUSH = 0xffffeee9;
    private final MainActivity a;
    final NativeChatStickers stickers;
    private Consumer<Uri> photoSelection;
    private String requestedRoom = "", requestedTerm = "";

    Community(MainActivity activity) { a = activity; stickers=new NativeChatStickers(a); }

    private static JSONObject object(JSONObject obj, String key) {
        return MainActivity.obj(obj,key);
    }
    private static JSONArray array(JSONObject obj, String key) {
        JSONArray value = obj == null ? null : obj.optJSONArray(key);
        return value == null ? new JSONArray() : value;
    }

    private static void toggle(JSONArray list, String id) {
        for (int i = 0; i < list.length(); i++) {
            if (id.equals(list.optString(i))) { list.remove(i); return; }
        }
        list.put(id);
    }
    private static List<JSONObject> rows(JSONArray list) { return MainActivity.rows(list); }
    private List<JSONObject> rows(String key) { return a.rows(key); }
    private static long time(String iso) {
        try { return Instant.parse(iso).toEpochMilli(); }
        catch (RuntimeException invalid) { return 0; }
    }
    private static long time(JSONObject row) { return time(row.optString("createdAt")); }
    private static String date(JSONObject row) {
        if (time(row) == 0) return "";
        java.time.ZonedDateTime at = Instant.ofEpochMilli(time(row)).atZone(ZoneId.systemDefault());
        String pattern = at.toLocalDate().equals(LocalDate.now()) ? "a h:mm" : "M월 d일";
        return at.format(DateTimeFormatter.ofPattern(pattern, Locale.KOREAN));
    }
    private static String shortText(String text) { return text.replace('\n', ' ').trim(); }
    private static boolean matches(String value, String query) {
        return value.toLowerCase(Locale.ROOT).contains(query.trim().toLowerCase(Locale.ROOT));
    }
    private JSONObject authored(String prefix, String body) {
        JSONObject item = new JSONObject();
        put(item, "id", prefix + "-" + UUID.randomUUID());
        put(item, "authorId", a.uid);
        put(item, "createdAt", Instant.now().toString());
        put(item, "body", body);
        return item;
    }
    private boolean member(JSONObject group) {
        return a.signedIn() && group != null && !TextUtils.isEmpty(a.uid) && a.find("members", a.uid) != null
                && has(array(group, "memberIds"), a.uid) && !has(array(group, "blockedMemberIds"), a.uid)
                && !"TRASH".equals(object(group, "temporaryRoom").optString("disposition"));
    }
    private boolean writable(JSONObject group, JSONObject activity) {
        JSONObject room = object(group, "temporaryRoom");
        return member(group) && !group.optBoolean("archived") && room.optString("closedAt").isEmpty()
                && (!room.has("expiresAt") || time(room.optString("expiresAt")) > System.currentTimeMillis())
                && (activity == null || !"CANCELLED".equals(activity.optString("status")));
    }
    private String identity(JSONObject group, JSONObject activity, String user, boolean avatar) {
        if ("HOBBY".equals(group.optString("kind")) || "GUIDE".equals(group.optString("kind"))) {
            if (!has(array(group, "memberIds"), user) || has(array(group, "blockedMemberIds"), user)) return avatar ? "" : "모임원";
            JSONObject groupProfile = object(object(group, "memberPresentations"), user);
            JSONObject profile = object(activity, "memberPresentations").optJSONObject(user);
            if (profile == null) profile = groupProfile;
            if (avatar) return profile.optString("avatar");
            String nickname = profile.optString("nickname").trim();
            if (nickname.isEmpty()) nickname = groupProfile.optString("nickname").trim();
            return nickname.isEmpty() ? "모임원" : nickname;
        }
        JSONObject person = a.find("members", user);
        String name = person == null ? "" : person.optString(avatar ? "avatar" : "name");
        return !avatar && name.isEmpty() ? "모임원" : name;
    }
    private String author(JSONObject group, JSONObject activity, JSONObject item) {
        String user = item.optString("authorId");
        return user.equals(a.uid) ? "나" : identity(group, activity, user, false);
    }

    private int dp(int n) { return a.dp(n); }
    private LinearLayout box(boolean horizontal) {
        return horizontal ? a.row() : a.col();
    }
    private LinearLayout.LayoutParams weight(boolean width) {
        return width ? a.fill() : a.rest();
    }
    private void pad(View v, int h, int y) { a.pad(v,h,y); }
    private GradientDrawable rounded(int color, int radius) {
        return a.bg(color,radius);
    }
    private TextView text(String value, int sp, int color, boolean bold) {
        return a.txt(value,sp,color,bold);
    }
    private TextView lines(String value, int sp, int color, boolean bold, int count) {
        return a.limit(text(value,sp,color,bold),count);
    }
    private TextView button(String label, boolean primary, Runnable run) {
        TextView v = text(label, 14, primary ? Color.WHITE : INK, true);
        v.setMinHeight(dp(44)); v.setGravity(Gravity.CENTER); pad(v, 13, 7);
        v.setBackground(rounded(primary ? INK : LIGHT, 13));
        a.tappable(v,run);
        return v;
    }
    private TextView note(String value) {
        TextView v = text(value, 14, MUTED, false);
        v.setGravity(Gravity.CENTER); pad(v, 18, 26); return v;
    }
    private void gap(LinearLayout parent, int n) { a.gap(parent,n); }
    private EditText field(String hint, int max, boolean multi) {
        EditText v = new EditText(a); v.setTextSize(15); v.setTextColor(INK);
        v.setHint(hint); v.setHintTextColor(MUTED);
        v.setFilters(new InputFilter[] { new InputFilter.LengthFilter(max) });
        v.setInputType(InputType.TYPE_CLASS_TEXT | (multi ? InputType.TYPE_TEXT_FLAG_MULTI_LINE : 0));
        v.setSingleLine(!multi); v.setMaxLines(multi ? 5 : 1); v.setMinHeight(dp(46));
        v.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI | (multi ? EditorInfo.IME_ACTION_NONE : EditorInfo.IME_ACTION_DONE));
        v.setBackground(rounded(LIGHT, 14)); pad(v, 13, 10);
        return v;
    }
    private void watch(EditText v, Consumer<String> listener) {
        v.addTextChangedListener(new TextWatcher() {
            final Handler ui = new Handler(Looper.getMainLooper());
            final Runnable changed = () -> { if (v.isAttachedToWindow()) listener.accept(v.getText().toString().trim()); };
            public void beforeTextChanged(CharSequence s,int start,int count,int after) {}
            public void onTextChanged(CharSequence s,int start,int before,int count) {
                ui.removeCallbacks(changed);
                if (s.length() == 0) listener.accept("");
                else ui.postDelayed(changed, 280);
            }
            public void afterTextChanged(Editable s) {}
        });
    }
    private void hideKeyboard(View input) {
        a.getSystemService(InputMethodManager.class).hideSoftInputFromWindow(input.getWindowToken(), 0);
    }
    private void focus(EditText input) {
        input.requestFocus();
        input.post(() -> a.getSystemService(InputMethodManager.class).showSoftInput(input, InputMethodManager.SHOW_IMPLICIT));
    }
    private void denied() {
        LinearLayout body = a.screen("모임", true);
        body.addView(note("이 모임의 멤버만 볼 수 있어요."));
        body.addView(button("모임 찾기", true, () -> a.go("find")));
    }
    private static BaseAdapter adapter(int size, IntFunction<View> create) {
        return new BaseAdapter() {
            public int getCount() { return size; }
            public Object getItem(int i) { return i; }
            public long getItemId(int i) { return i; }
            public View getView(int i, View recycled, ViewGroup parent) { return create.apply(i); }
        };
    }
    private ListView list(boolean dividers) {
        ListView v = new ListView(a);
        if (!dividers) v.setDivider(null);
        else { v.setDivider(new android.graphics.drawable.ColorDrawable(0xffeeeeee)); v.setDividerHeight(1); }
        v.setClipToPadding(false); return v;
    }
    private View avatar(JSONObject group, JSONObject activity, JSONObject item) {
        String path = identity(group, activity, item.optString("authorId"), true);
        if (!path.isEmpty()) return a.photo(path, 34, 17);
        ImageView v = a.icon("userround",18,MUTED);
        v.setBackground(rounded(LIGHT,17)); pad(v,7,7);
        v.setContentDescription("기본 프로필"); return v;
    }
    private static String preview(JSONObject message) {
        if (message == null) return "첫 대화를 시작해 보세요";
        if (message.has("placeProposal")) return "장소 제안 · " + object(message, "placeProposal").optString("name");
        if (!message.optString("body").trim().isEmpty()) return message.optString("body");
        if (message.has("stickerId")) return "이모티콘";
        return "공유한 소식";
    }

    private static final class Room {
        String title, route, cover, context;
        int unread;
        JSONObject last;
        final StringBuilder history = new StringBuilder();
        int indexed;
    }
    private static final long SEARCH_PERIOD_MS = 30L * 24 * 60 * 60 * 1000;
    private static final int SEARCH_LIMIT = 500;
    private Room room(JSONObject group, JSONObject activity) {
        boolean meeting = activity != null;
        String id = (meeting ? activity : group).optString("id");
        Room item = new Room();
        item.route = (meeting ? "talk:" : "chat:") + id;
        item.title = meeting ? activity.optString("title") : group.optString("name");
        item.cover = meeting && !activity.optString("cover").isEmpty() ? activity.optString("cover") : group.optString("cover");
        item.context = meeting ? "약속  ·  " + group.optString("name") : "모임";
        return item;
    }
    // Build the inbox index once, not once for every room and every keystroke.
    private void indexRooms(ArrayList<Room> rooms) {
        HashMap<String,Room> byId = new HashMap<>();
        for (Room room: rooms) byId.put(room.route.replaceFirst("^talk:", "activity:").replaceFirst("^chat:", "group:"),room);
        JSONArray messages = array(a.state,"messages");
        JSONObject cursors = object(a.state, "readCursors");
        long cutoff = System.currentTimeMillis() - SEARCH_PERIOD_MS;
        for (int i = messages.length()-1; i >= 0; i--) {
            JSONObject message = messages.optJSONObject(i);
            if (message == null || message.optBoolean("deleted")) continue;
            String roomId = message.optString("roomId");
            Room item = byId.get(roomId);
            if (item == null) continue;
            long created = time(message);
            if (item.last == null || created > time(item.last)) item.last = message;
            if (created >= cutoff && item.indexed < SEARCH_LIMIT) {
                item.history.append(preview(message)).append('\n'); item.indexed++;
            }
            if (!message.optString("authorId").equals(a.uid) && created > time(cursors.optString(roomId))) item.unread++;
        }

    }
    void inbox() {
        LinearLayout body = a.screen("대화함", false);
        LinearLayout bar = box(false); pad(bar, 16, 10);
        EditText search = field("모임·약속, 최근 30일 대화 검색", 100, false);
        a.withIcon(search,"search",MUTED,18); bar.addView(search); body.addView(bar);
        ArrayList<Room> all = new ArrayList<>();
        for (JSONObject group : rows("groups")) if (member(group)) {
            if (!"ACTIVITY".equals(group.optString("spaceType"))) all.add(room(group, null));
            for (JSONObject item : rows("activities")) if (item.optString("groupId").equals(group.optString("id"))) all.add(room(group, item));
        }
        indexRooms(all);
        all.sort((l,r) -> Long.compare(r.last == null ? 0 : time(r.last), l.last == null ? 0 : time(l.last)));
        if (all.isEmpty()) {
            body.addView(note("모임에 가입하거나 약속을 만들면\n대화방이 여기에 보여요."));
            bar.addView(button("모임 찾기",true, () -> a.go("find"))); return;
        }
        ListView list = list(true); body.addView(list, weight(false));
        Consumer<String> render = query -> {
            ArrayList<Room> visible = new ArrayList<>();
            for (Room r : all) if (matches(r.title + "\n" + r.context + "\n" + r.history, query)) visible.add(r);
            list.setAdapter(adapter(Math.max(visible.size(), 1), i -> {
                if (visible.isEmpty()) return note("일치하는 대화가 없어요.");
                Room item = visible.get(i);
                LinearLayout row = box(true); pad(row, 17, 14);
                row.addView(a.photo(item.cover, 54, 17), dp(54), dp(54)); gap(row, 12);
                LinearLayout copy = box(false); row.addView(copy, weight(true));
                copy.addView(lines(item.context, 12, MUTED, false, 1)); gap(copy, 3);
                copy.addView(lines(item.title, 16, INK, true, 1)); gap(copy, 4);
                copy.addView(lines(shortText(preview(item.last)), 14, MUTED, false, 1)); gap(row, 8);
                LinearLayout meta = box(false); meta.setGravity(Gravity.END);
                if (item.last != null) meta.addView(text(date(item.last), 11, MUTED, false));
                if (item.unread > 0) {
                    gap(meta, 8); TextView badge = text(item.unread > 99 ? "99+" : String.valueOf(item.unread), 12, Color.WHITE, true);
                    badge.setGravity(Gravity.CENTER); pad(badge, 6, 2); badge.setMinWidth(dp(22)); badge.setMinHeight(dp(22));
                    badge.setBackground(rounded(ACCENT, 15)); meta.addView(badge, WRAP, WRAP);
                }
                row.addView(meta, WRAP, WRAP);
                row.setOnClickListener(v -> {
                    hideKeyboard(search);
                    String filter = search.getText().toString().trim();
                    if (!filter.isEmpty() && matches(item.history.toString(),filter)) {
                        requestedRoom = item.route; requestedTerm = filter;
                    }
                    a.go(item.route);
                });
                return row;
            }));
        };
        watch(search, render); render.accept("");
    }

    void chat(String groupId, String activityId) {
        JSONObject group = a.find("groups", groupId);
        boolean direct = TextUtils.isEmpty(activityId);
        JSONObject activity = direct ? null : a.find("activities", activityId);
        if (!member(group) || (direct ? "ACTIVITY".equals(group.optString("spaceType")) :
                activity == null || !groupId.equals(activity.optString("groupId")))) { denied(); return; }
        String roomId = direct ? "group:" + groupId : "activity:" + activityId;
        String title = direct ? group.optString("name") : activity.optString("title");
        LinearLayout body = a.screen(title, true);
        if (direct) a.addGroupTabs(body, groupId, "chat");
        if (!direct) a.header.addView(a.action("calendardays", "약속 보기", () -> a.go("activity:" + activityId)));
        EditText query = field("최근 30일 · 최대 500건에서 검색", 100, false);
        LinearLayout search = box(false); pad(search, 14, 6); search.addView(query); search.setVisibility(View.GONE);
        ImageView summary = a.action("sparkles","대화 정리", () -> {});
        ImageView searchButton = a.action("search", "대화 검색", () -> {});
        a.header.addView(summary); a.header.addView(searchButton);
        searchButton.setOnClickListener(v -> {
            boolean show = search.getVisibility() != View.VISIBLE;
            search.setVisibility(show ? View.VISIBLE : View.GONE);
            searchButton.setContentDescription(show ? "검색 닫기" : "대화 검색");
            if (show) focus(query); else { query.setText(""); hideKeyboard(query); }
        });
        body.addView(search);
        JSONObject notice = null;
        for (JSONObject n : rows("notices")) if (groupId.equals(n.optString("groupId"))
                && (direct ? n.optString("activityId").isEmpty() : activityId.equals(n.optString("activityId")))
                && (notice == null || time(n) > time(notice))) notice = n;
        if (notice != null) {
            final JSONObject entry = notice;
            TextView banner = lines("공지    " + entry.optString("title") + "   ·   " + shortText(entry.optString("body")), 13, RUST, true, 1);
            banner.setBackgroundColor(BLUSH); pad(banner, 17, 13);
            banner.setOnClickListener(v -> NativeDialogs.builder(a).setTitle(entry.optString("title")).setMessage(entry.optString("body")).setPositiveButton("닫기", null).show());
            body.addView(banner);
        }
        ListView history = list(false); pad(history, 13, 8); history.setStackFromBottom(true);
        body.addView(history, weight(false));
        boolean editable = writable(group, activity);
        JSONObject[] replyTo = {null};
        NativeReplyDraft replying = new NativeReplyDraft(a, () -> replyTo[0] = null);
        replying.clearReply(); body.addView(replying,FULL,WRAP);
        EditText input = field("메시지 입력", 4000, true);
        ArrayList<JSONObject> messages = new ArrayList<>();
        HashMap<String,JSONObject> originals = new HashMap<>();
        for (JSONObject m : rows("messages")) {
            if (!roomId.equals(m.optString("roomId")) || m.optBoolean("deleted")) continue;
            messages.add(m); originals.put(m.optString("id"),m);
        }
        messages.sort((l,r) -> Long.compare(time(l), time(r)));
        JSONObject cursors = object(a.state, "readCursors");
        long latest = messages.isEmpty() ? 0 : time(messages.get(messages.size()-1));
        put(cursors,roomId,Instant.ofEpochMilli(Math.max(System.currentTimeMillis(),latest)).toString());
        put(a.state, "readCursors", cursors); a.save();
        Consumer<JSONObject> reply = item -> {
            replyTo[0] = item;
            String original = item.optString("stickerImage").isEmpty() ? preview(item) : "이모티콘";
            replying.showReply(author(group, activity, item),shortText(original));
            a.focusChatReply(input,()->replyTo[0]==item);
        };
        Consumer<String> render = term -> {
            ArrayList<JSONObject> filtered = new ArrayList<>();
            if (term.isEmpty()) filtered.addAll(messages);
            else {
                long cutoff = System.currentTimeMillis() - SEARCH_PERIOD_MS;
                for (int i=Math.max(0, messages.size()-SEARCH_LIMIT); i<messages.size(); i++) {
                    JSONObject m = messages.get(i);
                    if (time(m)>=cutoff && matches(preview(m) + "\n" + author(group,activity,m),term)) filtered.add(m);
                }
            }
            history.setAdapter(adapter(Math.max(1,filtered.size()), i -> {
                if (filtered.isEmpty()) return note(term.isEmpty() ? "첫 대화를 시작해 보세요." : "검색한 메시지가 없어요.");
                return bubble(group, activity, filtered.get(i), originals, editable ? reply : null);
            }));
            if (!filtered.isEmpty()) history.setSelection(filtered.size() - 1);
        };
        watch(query, render); render.accept("");
        if (requestedRoom.equals(direct ? "chat:" + groupId : "talk:" + activityId)) {
            search.setVisibility(View.VISIBLE); searchButton.setContentDescription("검색 닫기"); query.setText(requestedTerm);
        }
        requestedRoom = requestedTerm = "";
        summary.setOnClickListener(v -> showDigest(group,activity,messages,hit -> {
            search.setVisibility(View.VISIBLE); searchButton.setContentDescription("검색 닫기");
            query.setText(hit); hideKeyboard(query);
        }));
        if (!editable) { body.addView(note("이 대화방은 읽기 전용이에요.")); return; }
        LinearLayout composer = box(true); composer.setGravity(Gravity.BOTTOM); composer.setBaselineAligned(false);
        pad(composer, 12, 10);
        input.setMinHeight(dp(60)); input.setBackground(a.border(Color.WHITE,16));
        body.addView(composer);
        Consumer<JSONObject> sendAttachment=attachment->{
            if(!writable(group,activity)||!composer.isAttachedToWindow())return;
            JSONObject msg=authored("message",attachment.optString("body"));put(msg,"roomId",roomId);
            if(attachment.has("stickerId"))put(msg,"stickerId",attachment.optString("stickerId"));
            if(attachment.has("sharedLocation"))put(msg,"sharedLocation",attachment.optJSONObject("sharedLocation"));
            if(replyTo[0]!=null)put(msg,"replyToMessageId",replyTo[0].optString("id"));
            JSONArray stateMessages=array(a.state,"messages");stateMessages.put(msg);put(a.state,"messages",stateMessages);
            if(time(msg)>time(cursors.optString(roomId)))put(cursors,roomId,msg.optString("createdAt"));
            messages.add(msg);originals.put(msg.optString("id"),msg);a.save();replyTo[0]=null;replying.clearReply();render.accept("");
        };
        Runnable emoji=()->stickers.show(value->{
            Editable draft=input.getText();int start=input.getSelectionStart(),end=input.getSelectionEnd();
            if(start<0||end<0)start=end=draft.length();int from=Math.min(start,end),to=Math.max(start,end);
            if(draft.length()-(to-from)+value.length()>4000){input.setError("메시지가 너무 길어요.");return;}
            draft.replace(from,to,value);input.setSelection(from+value.length());focus(input);
        },id->{JSONObject attachment=new JSONObject();put(attachment,"stickerId",id);sendAttachment.accept(attachment);});
        ImageView add=a.action("plus","대화에 추가",()->new NativeChatLocation(a,groupId,
            ()->writable(group,activity)&&composer.isAttachedToWindow(),location->{
                JSONObject attachment=new JSONObject();put(attachment,"sharedLocation",location);
                put(attachment,"body","CURRENT".equals(location.optString("kind"))?"현재 위치 공유":"장소 공유 · "+location.optString("name"));sendAttachment.accept(attachment);
            }).show());
        composer.addView(add,dp(40),dp(48));gap(composer,5);
        LinearLayout messageField=box(true);messageField.setGravity(Gravity.BOTTOM);
        messageField.addView(input,weight(true));messageField.addView(a.action("smile","이모티콘 선택",emoji),dp(40),dp(48));
        composer.addView(messageField,weight(true));gap(composer,8);
        Runnable send = () -> {
            String value = input.getText().toString().trim();
            if (value.isEmpty()) { input.setError("메시지를 입력해 주세요."); return; }
            if (!writable(group, activity)) { a.toast("지금은 대화를 보낼 수 없어요."); return; }
            JSONObject msg = authored("message", value); put(msg, "roomId", roomId);
            if (replyTo[0] != null) put(msg, "replyToMessageId", replyTo[0].optString("id"));
            JSONArray stateMessages = array(a.state, "messages"); stateMessages.put(msg); put(a.state, "messages", stateMessages);
            if (time(msg) > time(cursors.optString(roomId))) put(cursors,roomId,msg.optString("createdAt"));
            messages.add(msg); originals.put(msg.optString("id"), msg); a.save();
            replyTo[0] = null; replying.clearReply(); input.setText("");
            if (search.getVisibility() == View.VISIBLE) { query.setText(""); search.setVisibility(View.GONE); searchButton.setContentDescription("대화 검색"); }
            render.accept("");
        };
        composer.addView(a.chatSendButton(input, send), WRAP, WRAP);
        input.setImeOptions(EditorInfo.IME_ACTION_SEND | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        input.setOnEditorActionListener((v,action,event) -> {
            if (action != EditorInfo.IME_ACTION_SEND) return false;
            send.run(); return true;
        });
        history.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob) -> {
            if (input.hasFocus() && b - t < ob - ot && history.getCount() > 0) history.setSelection(history.getCount()-1);
        });
    }

    private View bubble(JSONObject group, JSONObject activity, JSONObject message, HashMap<String,JSONObject> originals, Consumer<JSONObject> reply) {
        boolean own = a.uid.equals(message.optString("authorId"));
        LinearLayout row = box(true); row.setGravity(Gravity.TOP | (own ? Gravity.END : Gravity.START));
        row.setPadding(dp(own ? 46 : 1), dp(6), dp(own ? 1 : 32), dp(6));
        if (!own) { row.addView(avatar(group,activity,message), dp(34), dp(34)); gap(row, 8); }
        LinearLayout column = box(false); column.setGravity(own ? Gravity.END : Gravity.START);
        row.addView(column, weight(true));
        if (!own) { column.addView(text(author(group,activity,message), 12, INK, true)); gap(column, 4); }
        LinearLayout bubble = box(false); bubble.setBackground(a.chatBubble(own)); pad(bubble, 13, 10);
        String replyId = message.optString("replyToMessageId");
        if (!replyId.isEmpty()) {
            JSONObject origin = originals.get(replyId);
            String original = origin == null ? "원문을 볼 수 없어요." :
                    origin.optString("stickerImage").isEmpty() ? preview(origin) : "이모티콘";
            a.addChatQuote(bubble, origin == null ? "" : author(group, activity, origin),
                    original, own);
        }
        String sticker = message.optString("stickerId");
        JSONObject location = message.optJSONObject("sharedLocation");
        JSONObject proposal = message.optJSONObject("placeProposal");
        JSONObject place = proposal == null ? null : a.find("places", proposal.optString("publicPlaceId"));
        if (NativeChatLocation.valid(location)) {
            bubble.addView(NativeChatLocation.card(a,location),WRAP,WRAP);
            bubble.setContentDescription(location.optString("name")+" 지도·길찾기");
            bubble.setOnClickListener(v->NativeChatLocation.open(a,location));
        } else if (stickers.addMessage(bubble,sticker)) {
            if (replyId.isEmpty()) bubble.setBackground(null);
            String caption=message.optString("body");if(!caption.isEmpty())bubble.addView(text(caption,15,INK,false),WRAP,WRAP);
        } else if (place != null) {
            LinearLayout card = box(true);
            card.addView(a.photo(place.optString("image"),52,9),dp(52),dp(52)); gap(card,9);
            LinearLayout copy = box(false); card.addView(copy, WRAP, WRAP);
            copy.addView(lines(place.optString("name"),15,INK,true,2)); gap(copy,4);
            copy.addView(lines(place.optString("area") + "  ›",12,MUTED,false,1));
            bubble.addView(card);
            bubble.setOnClickListener(v -> a.go("place:" + place.optString("id")));
        } else bubble.addView(text(preview(message),15,INK,false),WRAP,WRAP);
        if (reply != null) {
            String messageText = sticker.isEmpty() && proposal == null && location == null ? message.optString("body") : "";
            bubble.setOnLongClickListener(v -> {
                boolean canCopy = !messageText.trim().isEmpty();
                String[] actions = canCopy ? new String[]{"답장","복사"} : new String[]{"답장"};
                String[] icons = canCopy ? new String[]{"reply","copy"} : new String[]{"reply"};
                NativeMessageMenu.show(a,bubble,new String[0],new String[0],new boolean[0],null,actions,icons,false,index -> {
                    if (canCopy && index == 1) {
                        ClipboardManager clipboard = (ClipboardManager)a.getSystemService(Activity.CLIPBOARD_SERVICE);
                        if (clipboard != null) clipboard.setPrimaryClip(ClipData.newPlainText("메시지",messageText));
                    } else reply.accept(message);
                });
                return true;
            });
            offerSwipeReply(bubble, own, () -> reply.accept(message));
        }
        column.addView(bubble, WRAP, WRAP);
        JSONObject reactions = object(message,"reactions");
        StringBuilder info = new StringBuilder();
        for (java.util.Iterator<String> it = reactions.keys(); it.hasNext();) {
            String emoji = it.next(); info.append(emoji).append(' ').append(array(reactions,emoji).length()).append("    ");
        }
        gap(column, 3); column.addView(text(info + date(message),11,MUTED,false), WRAP, WRAP);
        return row;
    }

    void offerSwipeReply(View bubble, Runnable reply) {
        offerSwipeReply(bubble, false, reply);
    }

    void offerSwipeReply(View bubble, boolean own, Runnable reply) {
        int slop = ViewConfiguration.get(a).getScaledTouchSlop();
        int threshold = dp(58);
        bubble.setOnTouchListener(new View.OnTouchListener() {
            private float startX;
            private float startY;
            private int pointerId;
            private int direction;
            private int availableShift;
            private boolean dragging;
            private boolean rejected;
            private boolean swallow;
            private boolean ready;

            private void cancelTap(View view, MotionEvent event) {
                view.cancelLongPress();
                MotionEvent cancel = MotionEvent.obtain(event);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                view.onTouchEvent(cancel);
                cancel.recycle();
            }

            private void release(View view, boolean send) {
                dragging = false; rejected = true; ready = false; swallow = true;
                ViewParent parent = view.getParent();
                if (parent != null) parent.requestDisallowInterceptTouchEvent(false);
                view.animate().translationX(0).setDuration(150).start();
                if (send && view.isAttachedToWindow()) reply.run();
            }

            @Override public boolean onTouch(View view, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        view.animate().cancel(); view.setTranslationX(0);
                        startX = event.getRawX(); startY = event.getRawY();
                        pointerId = event.getPointerId(0);
                        dragging = false; rejected = false; ready = false; swallow = false;
                        return false;
                    case MotionEvent.ACTION_MOVE:
                        if (swallow) return true;
                        if (rejected) return false;
                        if (event.getPointerCount() != 1 || event.getPointerId(0) != pointerId) {
                            if (dragging) release(view,false);
                            else { cancelTap(view,event); swallow = true; }
                            return true;
                        }
                        float dx = event.getRawX() - startX, dy = event.getRawY() - startY;
                        if (!dragging) {
                            if (Math.max(Math.abs(dx), Math.abs(dy)) < slop) return false;
                            if (Math.abs(dx) < Math.abs(dy) * 1.3f) { rejected = true; return false; }
                            if ((!own && dx <= 0) || event.getEventTime() - event.getDownTime() >= ViewConfiguration.getLongPressTimeout()) {
                                cancelTap(view,event); swallow = true; return true;
                            }
                            direction = dx < 0 ? -1 : 1;
                            availableShift = swipeSpace(view,direction);
                            dragging = true;
                            ViewParent parent = view.getParent();
                            if (parent != null) parent.requestDisallowInterceptTouchEvent(true);
                            cancelTap(view,event);
                        }
                        float shift = Math.max(0, dx * direction);
                        boolean next = shift >= threshold;
                        if (next && !ready) view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                        ready = next;
                        if (shift > threshold) shift = Math.min(dp(77), threshold + (shift - threshold) * .24f);
                        view.setTranslationX(direction * Math.min(availableShift, shift));
                        return true;
                    case MotionEvent.ACTION_POINTER_DOWN:
                        if (dragging) release(view,false);
                        else { cancelTap(view,event); swallow = true; }
                        return true;
                    case MotionEvent.ACTION_CANCEL:
                        if (dragging) { release(view,false); return true; }
                        return swallow;
                    case MotionEvent.ACTION_UP:
                        if (!dragging) return swallow;
                        boolean send = event.getPointerId(0) == pointerId && (event.getRawX() - startX) * direction >= threshold;
                        release(view,send);
                        return true;
                    default: return dragging || swallow;
                }
            }
        });
    }

    private int swipeSpace(View bubble, int direction) {
        Rect bubbleBounds = new Rect();
        if (!bubble.getGlobalVisibleRect(bubbleBounds)) return 0;
        int space = dp(77);
        for (ViewParent ancestor = bubble.getParent(); ancestor instanceof ViewGroup; ancestor = ancestor.getParent()) {
            ViewGroup container = (ViewGroup)ancestor;
            if (!container.getClipChildren()) continue;
            Rect bounds = new Rect();
            if (!container.getGlobalVisibleRect(bounds)) return 0;
            space = Math.min(space, direction > 0 ? bounds.right - bubbleBounds.right : bubbleBounds.left - bounds.left);
            if (space <= 0) return 0;
        }
        return space;
    }

    private static boolean scoped(JSONObject item, JSONObject group, JSONObject activity) {
        return group.optString("id").equals(item.optString("groupId"))
                && (activity == null ? item.optString("activityId").isEmpty() : activity.optString("id").equals(item.optString("activityId")));
    }
    private void showDigest(JSONObject group, JSONObject activity, List<JSONObject> messages, Consumer<String> onFind) {
        if (!member(group)) return;
        LinearLayout body = box(false);
        android.app.Dialog dialog = sheet("대화 정리",body);
        ScrollView scroll = new ScrollView(a); body.addView(scroll,weight(false));
        LinearLayout content = box(false); pad(content,18,12); scroll.addView(content);
        content.addView(text("이 방의 공지와 할 일, 최근 대화에서 골라낸 원문이에요.",13,MUTED,false));
        if (activity != null) {
            gap(content,18); content.addView(text("약속 정보",17,INK,true)); gap(content,6);
            String when = (activity.optString("date") + "   " + activity.optString("startTime")).trim();
            String where = activity.optString("meetingPoint");
            content.addView(text((when.isEmpty() ? "날짜 미정" : when) + (where.isEmpty() ? "" : "\n" + where),15,INK,false));
        }
        for (JSONObject n : rows("notices")) if (scoped(n,group,activity)) {
            gap(content,18); content.addView(text("공지   " + n.optString("title"),16,RUST,true)); gap(content,7);
            content.addView(text(n.optString("body"),15,INK,false));
        }
        int pending = 0;
        for (JSONObject task : rows("tasks")) if (scoped(task,group,activity) && !task.optBoolean("completed")) {
            if (pending++ == 0) { gap(content,18); content.addView(text("남은 할 일",17,INK,true)); }
            gap(content,7); String owner = task.optString("assigneeId");
            String who = owner.isEmpty() ? "" : "  ·  " + (a.uid.equals(owner) ? "나" : identity(group,activity,owner,false));
            content.addView(text("○  " + task.optString("title") + who,15,INK,false));
        }
        gap(content,18); content.addView(text("최근 대화에서 찾아보기",17,INK,true));
        String[] labels = {"시간·장소","준비물·예약","확인할 이야기"};
        String[] patterns = {"시[에까반간]|[0-9]시|출구|집합|집결|만날|만나|장소 제안", "준비|챙|예약|가져|비용|결제", "확인|아직|미정|후보|투표|[?？]"};
        java.util.HashSet<String> shown = new java.util.HashSet<>();
        for (int k=0;k<labels.length;k++) {
            java.util.regex.Pattern pattern = java.util.regex.Pattern.compile(patterns[k]);
            long cutoff = System.currentTimeMillis() - SEARCH_PERIOD_MS;
            for (int i=messages.size()-1;i>=Math.max(0,messages.size()-SEARCH_LIMIT);i--) {
                JSONObject m = messages.get(i);
                if (time(m)<cutoff) break;
                String excerpt = preview(m);
                if (!pattern.matcher(excerpt).find() || !shown.add(excerpt)) continue;
                gap(content,10); LinearLayout block = box(false); pad(block,13,12); block.setBackground(rounded(LIGHT,12));
                block.addView(text(labels[k] + "   ·   " + author(group,activity,m) + "  ›",13,RUST,true));
                gap(block,5); block.addView(lines(excerpt,15,INK,false,4));
                a.tappable(block,() -> { dialog.dismiss(); onFind.accept(excerpt.substring(0,Math.min(90,excerpt.length()))); });
                content.addView(block); break;
            }
        }
        if (shown.isEmpty()) content.addView(note("이 방에는 아직 일정이나 준비물 관련 대화가 없어요."));
        dialog.show();
    }

    private static final class Photo {
        final JSONObject source;
        final String url, caption;
        Photo(JSONObject source, JSONObject file) {
            this.source = source; this.url = file.optString("url");
            this.caption = file.optString("caption",source.optString("title"));
        }
    }
    private static String category(JSONObject entry) {
        switch (entry.optString("category")) {
            case "REVIEW": return "후기";
            case "QUESTION": return "질문";
            case "NOTICE": return "공지";
            default: return "이야기";
        }
    }
    private boolean validSource(JSONObject group, JSONObject item) {
        if (!item.optString("groupId").equals(group.optString("id"))) return false;
        if (item.optString("activityId").isEmpty()) return true;
        JSONObject activity = a.find("activities", item.optString("activityId"));
        return activity != null && group.optString("id").equals(activity.optString("groupId"));
    }
    void board(String groupId, boolean album) {
        JSONObject group = a.find("groups", groupId);
        if (!member(group) || "ACTIVITY".equals(group.optString("spaceType"))) { denied(); return; }
        LinearLayout body = a.screen(group.optString("name"),true);
        a.addGroupTabs(body, groupId, album ? "album" : "board");
        LinearLayout bar = box(true); pad(bar, 16, 8);
        bar.addView(lines(album ? "모임 앨범" : "모임 게시판", 16, INK, true, 2),weight(true)); gap(bar, 8);
        if (writable(group, null)) {
            TextView add = button(album ? "＋ 사진 추가" : "＋ 글쓰기", true, () -> compose(group,album));
            add.setMinHeight(dp(48)); bar.addView(add, WRAP, WRAP);
        }
        body.addView(bar);
        List<JSONObject> posts = rows("posts");
        posts.removeIf(p -> !validSource(group,p));
        posts.sort((l,r) -> Long.compare(time(r), time(l)));
        if (album) {
            ArrayList<Photo> photos = new ArrayList<>();
            for (JSONObject item : rows("media")) if (validSource(group,item) && "PHOTO".equals(item.optString("kind")) && !item.optString("url").isEmpty()) photos.add(new Photo(item,item));
            for (JSONObject post : posts) for (JSONObject pic : rows(array(post,"attachments"))) if (!pic.optString("url").isEmpty()) photos.add(new Photo(post,pic));
            photos.sort((l,r) -> Long.compare(time(r.source),time(l.source)));
            if (photos.isEmpty()) { body.addView(note("함께 찍은 첫 사진을 올려 보세요.")); return; }
            GridView grid = new GridView(a);
            grid.setNumColumns(3); grid.setHorizontalSpacing(dp(4)); grid.setVerticalSpacing(dp(4)); pad(grid, 16, 0);
            grid.setAdapter(adapter(photos.size(), index -> {
                Photo photo = photos.get(index);
                FrameLayout tile = new FrameLayout(a) {
                    @Override protected void onMeasure(int widthSpec, int heightSpec) {
                        int width = MeasureSpec.getSize(widthSpec);
                        super.onMeasure(widthSpec, width > 0 && MeasureSpec.getMode(widthSpec) != MeasureSpec.UNSPECIFIED
                                ? MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY) : heightSpec);
                    }
                };
                tile.setLayoutParams(new AbsListView.LayoutParams(FULL,WRAP));
                ImageView image = a.photo(photo.url,150,5);
                image.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                tile.addView(image,new FrameLayout.LayoutParams(FULL,FULL));
                int count = array(photo.source,"comments").length();
                if (count > 0) {
                    TextView label = lines("댓글 " + count,11,Color.WHITE,true,1); pad(label,6,4); label.setBackground(rounded(0x90000000,8));
                    label.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(WRAP, WRAP, Gravity.END | Gravity.BOTTOM);
                    params.setMargins(dp(4),0,dp(4),dp(4)); tile.addView(label,params);
                }
                tile.setContentDescription((photo.caption.isEmpty() ? "모임 사진" : photo.caption) + " · 댓글 " + count + "개");
                tile.setFocusable(true);
                tile.setOnClickListener(v -> detail(group,photo.source,photo));
                return tile;
            }));
            body.addView(grid,weight(false));
            return;
        }
        ListView list = list(true); body.addView(list,weight(false));
        if (posts.isEmpty()) { list.setAdapter(adapter(1,i -> note("첫 이야기나 사진 후기를 남겨 보세요."))); return; }
        list.setAdapter(adapter(posts.size(), index -> {
            JSONObject item = posts.get(index);
            LinearLayout card = box(false); pad(card,16,14);
            LinearLayout meta = box(true); card.addView(meta);
            meta.addView(avatar(group,null,item),dp(34),dp(34)); gap(meta,9);
            TextView byline = lines(author(group,null,item) + " · " + category(item),13,MUTED,true,2);
            TextView timestamp = text(date(item).replace(' ','\u00a0'),12,MUTED,false);
            if(a.getResources().getConfiguration().screenWidthDp < 360 || a.getResources().getConfiguration().fontScale > 1.2f) {
                LinearLayout identity = box(false); identity.addView(byline,FULL,WRAP);
                if (!date(item).isEmpty()) identity.addView(timestamp,FULL,WRAP);
                meta.addView(identity,weight(true));
            } else {
                meta.addView(byline,weight(true)); gap(meta,8); meta.addView(timestamp,WRAP,WRAP);
            }
            gap(card,10);
            card.addView(lines(item.optString("title"),17,INK,true,2)); gap(card,6);
            card.addView(lines(item.optString("body"),14,0xff4f5153,false,3));
            ratings(card,item);
            List<JSONObject> attachments = rows(array(item,"attachments"));
            if (!attachments.isEmpty()) {
                LinearLayout photos = box(true); gap(card,10);
                int width = Math.min(460,a.getResources().getConfiguration().screenWidthDp) - 32;
                int height = attachments.size() == 1 ? Math.max(148,Math.min(210,Math.round(width * .55f)))
                        : Math.max(108,Math.min(144,Math.round(width * .39f)));
                for (int i = 0; i < Math.min(2,attachments.size()); i++) {
                    if (i != 0) gap(photos,6);
                    photos.addView(a.photo(attachments.get(i).optString("url"),320,12),
                            new LinearLayout.LayoutParams(0,dp(height),1));
                }
                card.addView(photos);
            }
            gap(card,10);
            LinearLayout footer = box(true);
            footer.addView(text("좋아요 " + array(item,"likes").length() + " · 댓글 " + array(item,"comments").length(),13,MUTED,false),weight(true));
            gap(footer,8);footer.addView(a.icon("chevronright",16,MUTED));
            card.addView(footer,FULL,WRAP);
            card.setOnClickListener(v -> detail(group,item,null));
            return card;
        }));
    }
    private void ratings(LinearLayout page, JSONObject post) {
        for (JSONObject rating : rows(array(post,"placeRatings"))) {
            int stars = Math.max(0, Math.min(5,rating.optInt("rating")));
            gap(page,8); page.addView(text("★★★★★".substring(0,stars) + "  " + rating.optString("placeName"),14,RUST,true));
        }
    }

    // The comment composer stays pinned above the IME while the photo and thread scroll.
    private android.app.Dialog sheet(String title, LinearLayout content) {
        android.app.Dialog dialog = new android.app.Dialog(a,android.R.style.Theme_Material_Light_NoActionBar);
        FrameLayout windowContent = new FrameLayout(a);
        windowContent.setBackgroundColor(NativeUi.PAPER);
        LinearLayout page = new LinearLayout(a) {
            @Override protected void onMeasure(int widthSpec,int heightSpec) {
                int width = Math.min(MeasureSpec.getSize(widthSpec),dp(460));
                super.onMeasure(MeasureSpec.makeMeasureSpec(width,MeasureSpec.EXACTLY),heightSpec);
            }
        };
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(Color.WHITE);
        page.addView(a.modalHeader(title,dialog::dismiss),FULL,WRAP);
        a.line(page);
        page.addView(content,weight(false));
        windowContent.addView(page,new FrameLayout.LayoutParams(FULL,FULL,Gravity.TOP|Gravity.CENTER_HORIZONTAL));
        dialog.setContentView(windowContent); SafeInsets.apply(dialog.getWindow(),windowContent);
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE | WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        dialog.getWindow().setStatusBarColor(Color.WHITE);
        dialog.getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        return dialog;
    }
    private void detail(JSONObject group, JSONObject item, Photo photo) {
        if (!member(group) || !validSource(group,item)) { a.toast("모임에서 볼 수 없는 글이에요."); return; }
        boolean post = item.has("title");
        JSONObject activity = a.find("activities",item.optString("activityId"));
        LinearLayout body = box(false);
        android.app.Dialog dialog = sheet(photo == null ? category(item) : "사진",body);
        ScrollView scroll = new ScrollView(a); body.addView(scroll,weight(false));
        LinearLayout content = box(false); pad(content,16,14); scroll.addView(content);
        String timestamp = date(item);
        content.addView(text(author(group,activity,item) + (timestamp.isEmpty() ? "" : " · " + timestamp),13,MUTED,true),FULL,WRAP); gap(content,10);
        if (photo != null) {
            ImageView large = a.photo(photo.url,680,12); large.setScaleType(ImageView.ScaleType.FIT_CENTER);
            large.setContentDescription(photo.caption.isEmpty() ? "모임 사진" : photo.caption);
            large.setAdjustViewBounds(true); large.setMaxHeight(dp(480)); content.addView(large,FULL,WRAP);
            if (!photo.caption.isEmpty()) { gap(content,10); content.addView(text(photo.caption,14,MUTED,false)); }
        }
        if (post) {
            gap(content,7); content.addView(text(item.optString("title"),20,INK,true)); gap(content,9);
            TextView copy = text(item.optString("body"),15,INK,false); copy.setTextIsSelectable(true); content.addView(copy);
            ratings(content,item);
            if (photo == null) for (JSONObject image : rows(array(item,"attachments"))) {
                gap(content,14); ImageView large = a.photo(image.optString("url"),600,12);
                large.setContentDescription(image.optString("caption","첨부 사진"));
                large.setAdjustViewBounds(true); large.setMaxHeight(dp(400)); large.setScaleType(ImageView.ScaleType.FIT_CENTER);
                content.addView(large,FULL,WRAP);
                if (!image.optString("caption").isEmpty()) { gap(content,5); content.addView(text(image.optString("caption"),13,MUTED,false)); }
            }
        }
        gap(content,16); a.line(content); gap(content,4);
        LinearLayout toolbar = box(true); content.addView(toolbar);
        TextView count = text("",16,INK,true); toolbar.addView(count,weight(true));
        boolean canWrite = writable(group,activity);
        if (post && canWrite) {
            JSONArray likes = array(item,"likes");
            TextView like = button("",false,() -> {});
            like.setMinHeight(dp(48));
            Runnable redraw = () -> {
                boolean selected = has(likes,a.uid);
                like.setText((selected ? "♥ " : "♡ ") + "좋아요 " + likes.length());
                like.setTextColor(selected ? RUST : INK);
                like.setBackground(rounded(selected ? BLUSH : LIGHT, 13));
            };
            like.setOnClickListener(v -> {
                if (!writable(group,activity)) return;
                toggle(likes,a.uid); put(item,"likes",likes); a.save(); redraw.run();
            });
            redraw.run(); toolbar.addView(like,WRAP,WRAP);
        }
        JSONArray comments = array(item,"comments");
        LinearLayout thread = box(false); content.addView(thread);
        TextView reply = lines("",13,RUST,true,2); pad(reply,16,12); reply.setBackgroundColor(BLUSH);
        reply.setVisibility(View.GONE); body.addView(reply);
        EditText input = field("댓글을 입력하세요",1000,true);
        String[] parentId = {null};
        reply.setOnClickListener(v -> { parentId[0] = null; reply.setVisibility(View.GONE); });
        Runnable update = () -> {
            count.setText("댓글 " + comments.length()); thread.removeAllViews();
            if (comments.length() == 0) { thread.addView(note("아직 댓글이 없어요.")); return; }
            List<JSONObject> all = rows(comments);
            for (JSONObject root : all) if (!root.has("parentId")) {
                ArrayList<JSONObject> conversation = new ArrayList<>(); conversation.add(root);
                for (JSONObject nested : all) if (root.optString("id").equals(nested.optString("parentId"))) conversation.add(nested);
                for (JSONObject comment : conversation) {
                    LinearLayout block = box(false);
                    block.setPadding(comment == root ? 0 : dp(18),dp(10),0,dp(8));
                    LinearLayout head = box(true);
                    String when = date(comment);
                    head.addView(lines((comment == root ? "" : "↳ ") + author(group,activity,comment) + (when.isEmpty() ? "" : " · " + when),13,MUTED,true,2),weight(true));
                    if (canWrite && root == comment) {
                        TextView respond = button("답글",false,() -> {
                            parentId[0] = root.optString("id"); reply.setText("답글 취소  ×    " + shortText(root.optString("body")));
                            reply.setVisibility(View.VISIBLE); focus(input);
                        });
                        respond.setBackground(null); respond.setTextColor(RUST); respond.setMinHeight(dp(48)); pad(respond,8,6);
                        gap(head,6); head.addView(respond,WRAP,WRAP);
                    }
                    block.addView(head,FULL,WRAP); gap(block,3); block.addView(text(comment.optString("body"),15,INK,false),FULL,WRAP); thread.addView(block,FULL,WRAP);
                }
            }
        };
        update.run();
        if (canWrite) {
            LinearLayout composer = box(true); composer.setGravity(Gravity.BOTTOM); pad(composer,16,10);
            input.setMinHeight(dp(48)); composer.addView(input,weight(true)); gap(composer,8);
            TextView submit = button("등록",true,() -> {
                String value = input.getText().toString().trim();
                if (value.isEmpty()) { input.setError("댓글을 입력해 주세요."); return; }
                if (!writable(group,activity) || !validSource(group,item)) { a.toast("댓글을 쓸 수 없어요."); return; }
                JSONObject message = authored("comment",value);
                if (parentId[0] != null) put(message,"parentId",parentId[0]);
                comments.put(message); put(item,"comments",comments); a.save();
                input.setText(""); reply.performClick(); hideKeyboard(input); update.run();
                scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
            });
            submit.setMinHeight(dp(48)); composer.addView(submit,WRAP,WRAP);
            a.line(body);
            body.addView(composer);
        }
        dialog.setOnDismissListener(d -> { if (!a.isFinishing() && !a.isDestroyed()) a.refresh(); });
        dialog.show();
    }

    private void compose(JSONObject group, boolean album) {
        LinearLayout body = box(false);
        android.app.Dialog dialog = sheet(album ? "사진 추가" : "새 글 쓰기",body);
        ScrollView scroll = new ScrollView(a); body.addView(scroll,weight(false));
        LinearLayout form = box(false); pad(form,16,12); scroll.addView(form);
        EditText title = field("제목",100,false);
        EditText copy = field(album ? "사진에 대한 한마디 (선택)" : "모임에 남기고 싶은 이야기를 적어 주세요",4000,true);
        copy.setMinLines(album ? 2 : 4); copy.setGravity(Gravity.START | Gravity.TOP);
        if (!album) { form.addView(title); gap(form,10); }
        form.addView(copy); gap(form,14);
        Uri[] selected = {null};
        LinearLayout preview = box(false); form.addView(preview);
        TextView attach = button("사진 선택",false,() -> {
            photoSelection = uri -> {
                selected[0] = uri; preview.removeAllViews();
                ImageView thumb = a.photo(uri.toString(),330,13); thumb.setContentDescription("첨부 사진");
                thumb.setScaleType(ImageView.ScaleType.FIT_CENTER); thumb.setAdjustViewBounds(true); thumb.setMaxHeight(dp(220));
                preview.addView(thumb,FULL,WRAP); gap(preview,6);
                preview.addView(button("사진 빼기",false,() -> { selected[0] = null; preview.removeAllViews(); }));
                gap(preview,9);
            };
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("image/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            try { a.startActivityForResult(picker,PICK_PHOTO); }
            catch (android.content.ActivityNotFoundException error) { photoSelection = null; a.toast("사진을 선택할 앱이 없어요."); }
        });
        attach.setMinHeight(dp(48)); form.addView(attach,FULL,WRAP);
        CheckBox review = new CheckBox(a); review.setText("장소 후기로 남기기"); review.setTextColor(INK);
        review.setMinHeight(dp(48)); review.setTextSize(15);
        AutoCompleteTextView place = new AutoCompleteTextView(a);
        RatingBar rating = new RatingBar(a);
        List<JSONObject> places = rows("places");
        if (!album) {
            gap(form,12); form.addView(review);
            LinearLayout extra = box(false); extra.setVisibility(View.GONE);
            JSONArray interest = array(group,"interestPlaceIds");
            places.sort((l,r) -> Boolean.compare(has(interest,r.optString("id")),has(interest,l.optString("id"))));
            ArrayList<String> labels = new ArrayList<>();
            for (JSONObject p : places) labels.add(p.optString("name")+" · "+p.optString("area"));
            place.setAdapter(new ArrayAdapter<>(a,android.R.layout.simple_dropdown_item_1line,labels));
            place.setHint("방문한 장소 검색·선택"); place.setTextSize(15); place.setTextColor(INK);
            place.setHintTextColor(MUTED); place.setBackground(rounded(LIGHT,12)); pad(place,12,11);
            place.setSingleLine(true); place.setThreshold(1);
            place.setOnClickListener(v -> place.showDropDown());
            extra.addView(place); gap(extra,12); extra.addView(text("별점",14,INK,true));
            rating.setNumStars(5); rating.setStepSize(1); rating.setRating(0);
            rating.setProgressTintList(android.content.res.ColorStateList.valueOf(ACCENT));
            rating.setContentDescription("장소 별점"); extra.addView(rating,WRAP,WRAP);
            review.setOnCheckedChangeListener((button, checked) -> extra.setVisibility(checked ? View.VISIBLE : View.GONE));
            form.addView(extra);
        }
        LinearLayout footer = box(false); pad(footer,16,12);
        TextView submit = button(album ? "앨범에 추가" : "게시하기",true,() -> {
            if (!writable(group,null)) { a.toast("현재 이 모임에 글을 쓸 수 없어요."); return; }
            String value = copy.getText().toString().trim(), heading = title.getText().toString().trim();
            if (album && selected[0] == null) { a.toast("사진을 먼저 선택해 주세요."); return; }
            if (!album && heading.isEmpty()) { title.setError("제목을 적어 주세요."); focus(title); return; }
            if (!album && value.isEmpty()) { copy.setError("내용을 적어 주세요."); focus(copy); return; }
            JSONObject item = authored(album ? "photo" : "post",value);
            put(item,"groupId",group.optString("id")); put(item,"comments",new JSONArray());
            if (review.isChecked()) {
                String selectedLabel = place.getText().toString().trim();
                JSONObject venue = null;
                for (JSONObject p : places) {
                    if (selectedLabel.equals(p.optString("name")+" · "+p.optString("area"))) { venue=p; break; }
                }
                if (venue == null) { place.setError("목록에서 장소를 골라 주세요."); focus(place); place.showDropDown(); return; }
                int stars = Math.round(rating.getRating());
                if (stars < 1) { a.toast("별점을 선택해 주세요."); return; }
                JSONObject score = new JSONObject(); put(score,"placeId",venue.optString("id")); put(score,"placeName",venue.optString("name"));
                put(score,"rating",stars); put(item,"placeRatings",new JSONArray().put(score));
            }
            if (selected[0] != null) {
                try { a.getContentResolver().takePersistableUriPermission(selected[0],Intent.FLAG_GRANT_READ_URI_PERMISSION); }
                catch (SecurityException revoked) { a.toast("계속 볼 수 있는 사진을 다시 선택해 주세요."); return; }
            }
            if (album) {
                item.remove("body"); put(item,"caption",value); put(item,"kind","PHOTO"); put(item,"url",selected[0].toString());
            } else {
                put(item,"title",heading); put(item,"category",review.isChecked() ? "REVIEW" : "FREE");
                put(item,"likes",new JSONArray());
                if (selected[0] != null) {
                    JSONObject pic = new JSONObject(); put(pic,"id","attachment-"+UUID.randomUUID());
                    put(pic,"url",selected[0].toString()); put(pic,"caption",heading);
                    put(item,"attachments",new JSONArray().put(pic));
                }
            }
            String key = album ? "media" : "posts"; JSONArray entries = array(a.state,key); entries.put(item);
            put(a.state,key,entries); a.save(); dialog.dismiss(); a.refresh(); a.toast(album ? "앨범에 추가했어요." : "게시판에 글을 남겼어요.");
        });
        submit.setMinHeight(dp(48)); footer.addView(submit,FULL,WRAP);
        a.line(body);
        body.addView(footer);
        dialog.setOnDismissListener(d -> photoSelection = null);
        dialog.show();
    }

    void result(int requestCode, int resultCode, Intent data) {
        if (requestCode != PICK_PHOTO || photoSelection == null) return;
        Consumer<Uri> callback = photoSelection; photoSelection = null;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        try {
            String type = "content".equals(uri.getScheme()) ? a.getContentResolver().getType(uri) : null;
            if (type != null && type.startsWith("image/")) { callback.accept(uri); return; }
        } catch (SecurityException ignored) { /* A revoked selection is handled just like an unavailable image. */ }
        a.toast("이 사진을 열 수 없어요. 다른 사진을 골라 주세요.");
    }
}
