package kr.moimin.android;

import android.app.AlertDialog;
import android.content.Intent;
import android.view.View;
import android.widget.*;
import org.json.*;
import java.util.*;
import java.util.function.Consumer;
import static kr.moimin.android.NativeUi.*;

/** Shared appointment records use the same validated commands as the web. */
final class NativeActivityExtras {
    interface Write { void save(String action, JSONObject data,Runnable done); }
    private final MainActivity app;
    private final NativeAccount.Session user;
    private final JSONObject club,event,data;
    private final Write writer;
    private final Consumer<String> reopen;
    NativeActivityExtras(MainActivity app,NativeAccount.Session user,JSONObject club,JSONObject event,JSONObject data,Write writer,Consumer<String> reopen){this.app=app;this.user=user;this.club=club;this.event=event;this.data=data;this.writer=writer;this.reopen=reopen;}
    private static JSONObject obj(Object... fields){JSONObject row=new JSONObject();for(int i=0;i<fields.length;i+=2)try{row.put(String.valueOf(fields[i]),fields[i+1]);}catch(JSONException ex){throw new IllegalArgumentException(ex);}return row;}
    private static JSONObject child(JSONObject row,String key){JSONObject value=row==null?null:row.optJSONObject(key);return value==null?new JSONObject():value;}
    private LinearLayout panel(){LinearLayout page=app.col();app.pad(page,16,12);return page;}
    private void label(LinearLayout page,String value){page.addView(app.txt(value,14,INK,false),MATCH,WRAP);app.gap(page,8);}
    private EditText field(LinearLayout page,String title,String value,int max){label(page,title);EditText input=app.input(title,value,max);page.addView(input,MATCH,WRAP);app.gap(page,12);return input;}
    private AlertDialog display(String title,LinearLayout page){ScrollView scroll=new ScrollView(app);scroll.setFillViewport(false);scroll.addView(page);return NativeDialogs.builder(app).setTitle(title).setView(scroll).setPositiveButton("닫기",null).show();}
    private void save(AlertDialog dialog,String action,JSONObject input,String key){writer.save(action,input,()->{dialog.dismiss();reopen.accept(key);});}
    private String member(String id){for(JSONObject person:MainActivity.rows(club.optJSONArray("members")))if(id.equals(person.optString("id")))return person.optString("name");return "모임원";}
    private static String stopName(JSONObject stop){return "DAY "+stop.optInt("day",1)+" · "+stop.optString("name",stop.optString("label"));}
    private Spinner spinner(LinearLayout page,String title,List<JSONObject> rows,String selected){label(page,title);Spinner spin=new Spinner(app);ArrayList<String> names=new ArrayList<>();int position=0;for(int i=0;i<rows.size();i++){JSONObject row=rows.get(i);names.add(stopName(row));if(selected.equals(row.optString("key")))position=i;}ArrayAdapter<String> adapter=new ArrayAdapter<>(app,android.R.layout.simple_spinner_dropdown_item,names);spin.setAdapter(adapter);spin.setSelection(position);page.addView(spin,MATCH,app.dp(48));app.gap(page,8);return spin;}
    void personal(){
        JSONObject personal=child(data,"personal"),route=child(personal,"route"),own=child(personal,"own");
        LinearLayout page=panel();List<JSONObject> stops=MainActivity.rows(route.optJSONArray("stops"));
        for(JSONObject item:MainActivity.rows(personal.optJSONArray("members"))){List<JSONObject> selected=MainActivity.rows(item.optJSONArray("stops"));label(page,member(item.optString("userId"))+" · "+(selected.isEmpty()?"구간 다시 선택":stopName(selected.get(0))+" ~ "+stopName(selected.get(selected.size()-1)))+" · "+(item.optString("status").equals("CURRENT")?"확인 완료":"변경 확인 필요"));}
        if(stops.isEmpty()||!personal.optBoolean("writable")){label(page,"현재 약속의 공동 동선과 날짜를 확인해 주세요.");display("내 참여 구간",page);return;}
        Spinner first=spinner(page,"합류 장소",stops,own.optString("startKey")),last=spinner(page,"마지막 장소",stops,own.optString("endKey"));if(!own.has("endKey"))last.setSelection(stops.size()-1);
        EditText join=field(page,"합류 시간 (HH:mm, 선택)",own.optString("joinTime"),5);
        AlertDialog[] dialog={null};
        page.addView(app.btn("내 구간 저장",true,()->{if(first.getSelectedItemPosition()>last.getSelectedItemPosition()){app.toast("합류 장소가 마지막 장소보다 앞이어야 해요.");return;}JSONObject input=obj("startKey",stops.get(first.getSelectedItemPosition()).optString("key"),"endKey",stops.get(last.getSelectedItemPosition()).optString("key"),"expectedRevision",own.optInt("revision"),"routeVersion",route.optString("version"));if(join.length()>0)try{input.put("joinTime",join.getText().toString().trim());}catch(Exception ignored){}save(dialog[0],"personal-route-save",obj("input",input),"personal");}),MATCH,WRAP);
        if(own.has("revision")){page.addView(app.btn("구간 선택 해제",false,()->save(dialog[0],"personal-route-remove",obj("input",obj("expectedRevision",own.optInt("revision"),"routeVersion",route.optString("version"))),"personal")),MATCH,WRAP);if(own.optBoolean("routeChanged")&&!own.optBoolean("needsReselect"))page.addView(app.btn("변경 확인",false,()->save(dialog[0],"personal-route-acknowledge",obj("input",obj()),"personal")),MATCH,WRAP);}
        dialog[0]=display("내 참여 구간",page);
    }
    void guide(){
        JSONObject guide=child(data,"guide"),fields=child(guide,"fields"),stored=child(guide,"guide"),publication=child(stored,"publication");LinearLayout page=panel();
        if(!guide.optBoolean("canEdit")){for(String name:new String[]{"title","meetingText","entry","parking","preparations"})if(!fields.optString(name).isEmpty())label(page,fields.optString(name));display("방문 안내",page);return;}
        EditText title=field(page,"안내 제목",fields.optString("title","방문 안내"),120),meet=field(page,"집합 장소",fields.optString("meetingText"),500),entry=field(page,"입구 안내",fields.optString("entry"),1000),parking=field(page,"주차 안내",fields.optString("parking"),1000),prep=field(page,"준비물",fields.optString("preparations"),1000);
        Map<String,CheckBox> choices=new LinkedHashMap<>();for(JSONObject stop:MainActivity.rows(guide.optJSONArray("sourceStops")))if(stop.has("publicStop")){CheckBox box=new CheckBox(app);box.setText(stopName(stop));box.setChecked(MainActivity.has(fields.optJSONArray("selectedStopKeys"),stop.optString("key")));choices.put(stop.optString("key"),box);page.addView(box,MATCH,WRAP);}
        AlertDialog[] dialog={null};
        java.util.function.Supplier<JSONObject> input=()->{JSONArray keys=new JSONArray();choices.forEach((key,box)->{if(box.isChecked())keys.put(key);});return obj("title",title.getText().toString().trim(),"meetingText",meet.getText().toString(),"entry",entry.getText().toString(),"parking",parking.getText().toString(),"preparations",prep.getText().toString(),"selectedStopKeys",keys,"expectedActivityRevision",event.optInt("revision"),"expectedGuideRevision",stored.optInt("revision"),"validityHours",24);};
        page.addView(app.btn("모임에 안내 저장",true,()->save(dialog[0],"visit-guide-save",obj("input",input.get()),"guide")),MATCH,WRAP);app.gap(page,8);
        page.addView(app.btn("24시간 공유 링크 발급",false,()->NativeDialogs.builder(app).setTitle("방문 안내 공유").setMessage("선택한 장소와 입력한 안내가 링크를 가진 사람에게 24시간 공개돼요.").setNegativeButton("취소",null).setPositiveButton("발급",(d,w)->save(dialog[0],"visit-guide-publish",obj("input",input.get()),"guide")).show()),MATCH,WRAP);
        if(publication.has("token")&&!publication.optBoolean("revoked")){page.addView(app.btn("안내 링크 공유",false,()->{String url=user.origin+"/#visit-guide-"+publication.optString("token");app.startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,url),"방문 안내 공유"));}),MATCH,WRAP);page.addView(app.btn("공유 중단",false,()->save(dialog[0],"visit-guide-revoke",obj("id",stored.optString("id"),"input",obj("expectedRevision",stored.optInt("revision"))),"guide")),MATCH,WRAP);}
        dialog[0]=display("입구·주차·방문 안내",page);
    }
    void decision(){
        JSONObject wrapper=child(data,"decision"),decision=child(wrapper,"decision"),comparison=child(wrapper,"comparison");LinearLayout page=panel();AlertDialog[] dialog={null};
        if(!decision.has("id")||!"OPEN".equals(decision.optString("status"))){
            if(decision.has("id"))label(page,decision.optString("title")+" · "+decision.optString("status"));
            if(!wrapper.optBoolean("canManage")){label(page,"진행 중인 함께 정하기가 없어요.");display("장소·날짜 함께 정하기",page);return;}
            EditText title=field(page,"비교 제목","어디에서 만날까요?",100);Map<String,CheckBox> candidates=new LinkedHashMap<>();
            LinkedHashSet<String> ids=new LinkedHashSet<>();JSONArray stored=event.optJSONArray("placeCandidateIds");if(stored!=null)for(int i=0;i<stored.length();i++)ids.add(stored.optString(i));if(!event.optString("venuePlaceId").isEmpty())ids.add(event.optString("venuePlaceId"));
            ArrayList<JSONObject> locations=new ArrayList<>();for(JSONObject place:app.rows("places"))if(!place.optBoolean("personal"))locations.add(place);locations.sort(Comparator.comparing(place->!ids.contains(place.optString("id"))));
            EditText query=field(page,"장소 검색","",120);LinearLayout choices=app.col();page.addView(choices,MATCH,WRAP);
            Runnable render=()->{choices.removeAllViews();String term=query.getText().toString().trim().toLowerCase(Locale.ROOT);int shown=0;for(JSONObject place:locations){String placeId=place.optString("id");if(!(place.optString("name")+" "+place.optString("area")).toLowerCase(Locale.ROOT).contains(term))continue;CheckBox box=candidates.get(placeId);if(box==null){box=new CheckBox(app);box.setText(place.optString("name")+" · "+place.optString("area"));candidates.put(placeId,box);}choices.addView(box,MATCH,WRAP);if(++shown>=16)break;}};
            query.addTextChangedListener(new android.text.TextWatcher(){public void beforeTextChanged(CharSequence s,int start,int count,int after){}public void onTextChanged(CharSequence s,int start,int before,int count){render.run();}public void afterTextChanged(android.text.Editable s){}});render.run();
            EditText dates=field(page,"후보 날짜 (YYYY-MM-DD, 쉼표로 구분)",event.optString("date"),100);
            page.addView(app.btn("장소·날짜 비교 열기",true,()->{JSONArray selected=new JSONArray(),options=new JSONArray();candidates.forEach((id,box)->{if(box.isChecked())selected.put(obj("placeId",id));});if(selected.length()<2||selected.length()>8){app.toast("후보 2~8곳을 선택해 주세요.");return;}for(String date:dates.getText().toString().split(","))if(!date.trim().isEmpty())options.put(obj("id",UUID.randomUUID().toString(),"date",date.trim()));save(dialog[0],"decision-create",obj("input",obj("title",title.getText().toString(),"candidates",selected,"dateOptions",options,"expectedActivityRevision",event.optInt("revision"))),"decision");}),MATCH,WRAP);
        }else{
            label(page,decision.optString("title")+" · 응답 "+comparison.optInt("responseCount")+"/"+comparison.optInt("expectedMemberCount")+"명");
            Map<String,CheckBox> places=new LinkedHashMap<>(),dates=new LinkedHashMap<>();RadioGroup finalPlace=new RadioGroup(app),finalDate=new RadioGroup(app);JSONObject own=child(wrapper,"ownResponse");
            Map<Integer,String> placeKeys=new HashMap<>(),dateKeys=new HashMap<>();
            for(JSONObject row:MainActivity.rows(comparison.optJSONArray("rows"))){String id=row.optString("placeId");JSONObject place=app.find("places",id);String title=place==null?id:place.optString("name");CheckBox box=new CheckBox(app);box.setText(title+" · 가능 "+row.optInt("availableCount")+"명");box.setChecked(MainActivity.has(own.optJSONArray("availablePlaceIds"),id));page.addView(box,MATCH,WRAP);places.put(id,box);if(wrapper.optBoolean("canManage")&&row.optBoolean("allAvailable")){RadioButton radio=new RadioButton(app);radio.setId(View.generateViewId());radio.setText(title);finalPlace.addView(radio);placeKeys.put(radio.getId(),id);}}
            for(JSONObject row:MainActivity.rows(comparison.optJSONArray("dates"))){String id=row.optString("id");CheckBox box=new CheckBox(app);box.setText(row.optString("date")+" · 가능 "+row.optInt("availableCount")+"명");box.setChecked(MainActivity.has(own.optJSONArray("availableDateIds"),id));page.addView(box,MATCH,WRAP);dates.put(id,box);if(wrapper.optBoolean("canManage")&&row.optBoolean("allAvailable")){RadioButton radio=new RadioButton(app);radio.setId(View.generateViewId());radio.setText(row.optString("date"));finalDate.addView(radio);dateKeys.put(radio.getId(),id);}}
            EditText budget=field(page,"1인 예산 상한 (원, 선택)",own.has("budgetMaxKrw")?own.optString("budgetMaxKrw"):"",9);budget.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
            page.addView(app.btn("내 조건 제출",true,()->{JSONArray ps=new JSONArray(),ds=new JSONArray();places.forEach((id,box)->{if(box.isChecked())ps.put(id);});dates.forEach((id,box)->{if(box.isChecked())ds.put(id);});JSONObject input=obj("availablePlaceIds",ps,"availableDateIds",ds,"expectedRevision",decision.optInt("revision"));try{if(budget.length()>0)input.put("budgetMaxKrw",Integer.parseInt(budget.getText().toString()));}catch(Exception ex){app.toast("예산을 확인해 주세요.");return;}save(dialog[0],"decision-respond",obj("id",decision.optString("id"),"input",input),"decision");}),MATCH,WRAP);
            if(wrapper.optBoolean("canManage")&&!placeKeys.isEmpty()){label(page,"확정할 장소·날짜");page.addView(finalPlace);page.addView(finalDate);CheckBox acknowledge=new CheckBox(app);acknowledge.setText("미응답 인원을 확인했어요.");page.addView(acknowledge);page.addView(app.btn("비교 결과를 일정에 반영",false,()->{String place=placeKeys.get(finalPlace.getCheckedRadioButtonId()),date=dateKeys.get(finalDate.getCheckedRadioButtonId());if(place==null||(!dates.isEmpty()&&date==null)){app.toast("장소와 날짜를 선택해 주세요.");return;}JSONObject selection=obj("placeId",place,"acknowledgeMissing",acknowledge.isChecked());try{if(date!=null)selection.put("dateOptionId",date);}catch(Exception ignored){}save(dialog[0],"decision-apply",obj("id",decision.optString("id"),"input",obj("selection",selection,"key",comparison.optString("key"))),"decision");}),MATCH,WRAP);}
        }
        dialog[0]=display("장소·날짜 함께 정하기",page);
    }
    void journals(){
        LinearLayout page=panel();AlertDialog[] dialog={null};
        for(JSONObject journal:MainActivity.rows(data.optJSONArray("sharedJournals"))){JSONObject journey=child(journal,"journey");label(page,member(journal.optString("authorId"))+" · "+journey.optString("title"));label(page,journey.optString("story",journey.optString("summary")));for(JSONObject day:MainActivity.rows(journey.optJSONArray("days"))){label(page,"DAY "+day.optInt("day")+" · "+day.optString("title"));for(JSONObject place:MainActivity.rows(day.optJSONArray("places")))label(page,place.optString("name"));}if(user.id.equals(journal.optString("authorId")))page.addView(app.btn("공유 해제",false,()->save(dialog[0],"journal-withdraw",obj("id",journal.optString("id"),"activityId",journal.optString("activityId")),"journal")),MATCH,WRAP);}
        if(event!=null&&event.has("journey")&&!event.optString("status").equals("CANCELLED")){EditText title=field(page,"내 여행기 제목",event.optString("title")+" 기록",180),story=field(page,"내 여행 이야기","",12000);page.addView(app.btn("내 여행기로 기록 공유",true,()->{if(story.getText().toString().trim().isEmpty()){story.setError("여행 이야기를 작성해 주세요.");return;}save(dialog[0],"journal-share",obj("input",obj("title",title.getText().toString(),"story",story.getText().toString())),"journal");}),MATCH,WRAP);}
        dialog[0]=display("멤버 여행기",page);
    }
}
