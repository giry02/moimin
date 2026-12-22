package kr.moimin.android;

import android.app.AlertDialog;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.widget.*;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import static kr.moimin.android.NativeUi.*;

/** One-time location cards for a chat room. The shared point becomes the recipient's destination. */
final class NativeChatLocation {
    private final MainActivity app;
    private final String groupId;
    private final BooleanSupplier writable;
    private final Consumer<JSONObject> send;
    NativeChatLocation(MainActivity app,String groupId,BooleanSupplier writable,Consumer<JSONObject> send){
        this.app=app;this.groupId=groupId;this.writable=writable;this.send=send;
    }
    void show(){
        if(!writable.getAsBoolean())return;
        app.dismissKeys();
        boolean account=NativeAccount.current!=null;
        String[] choices=account?new String[]{"카카오 장소 검색","등록된 장소 선택","내 현재 위치 공유"}
            :new String[]{"등록된 장소 선택","내 현재 위치 공유"};
        NativeDialogs.builder(app).setTitle("지도·위치 공유").setItems(choices,(dialog,index)->{
            if(!writable.getAsBoolean())return;
            if(account&&index==0)app.businessSearch().pick("",groupId,"이 장소 선택",this::choosePlace);
            else if(index==(account?1:0))registeredPlaces();
            else requestCurrent();
        }).setNegativeButton("닫기",null).show();
    }
    private static boolean domestic(JSONObject location){
        if(location==null)return false;
        double lat=location.optDouble("lat"),lng=location.optDouble("lng");
        return lat>=32&&lat<=40&&lng>=123&&lng<=133;
    }
    private static boolean coordinates(JSONObject location){
        if(location==null)return false;
        double lat=location.optDouble("lat"),lng=location.optDouble("lng");
        return Double.isFinite(lat)&&Double.isFinite(lng)&&lat>=-90&&lat<=90&&lng>=-180&&lng<=180&&(lat!=0||lng!=0);
    }
    static boolean valid(JSONObject location){
        return coordinates(location) && ("PLACE".equals(location.optString("kind"))||"CURRENT".equals(location.optString("kind")))
            && !location.optString("name").trim().isEmpty();
    }
    private static boolean selectable(JSONObject place){
        return coordinates(place)&&!place.optBoolean("personal")&&!place.optString("id").isEmpty()
            &&(!place.has("locationVerified")||place.optBoolean("locationVerified"));
    }
    private void registeredPlaces(){
        LinearLayout content=app.col();app.pad(content,16,8);
        EditText query=app.input("장소명·지역·주소 검색","",100);query.setContentDescription("장소 검색");
        content.addView(query,MATCH,WRAP);ListView list=new ListView(app);content.addView(list,MATCH,app.dp(290));
        TextView empty=app.txt("검색 결과가 없어요.",13,GRAY,false);content.addView(empty,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("공유할 장소 선택").setView(content).setNegativeButton("닫기",null).create();
        List<JSONObject> choices=new ArrayList<>();
        Runnable render=()->{
            choices.clear();List<String> labels=new ArrayList<>();String term=query.getText().toString().trim().toLowerCase(Locale.ROOT);
            for(JSONObject place:app.rows("places")){
                if(!selectable(place))continue;
                String label=place.optString("name")+" · "+place.optString("area",place.optString("address"));
                if(!term.isEmpty()&&!(label+" "+place.optString("address")).toLowerCase(Locale.ROOT).contains(term))continue;
                choices.add(place);labels.add(label);if(choices.size()==80)break;
            }
            list.setAdapter(new ArrayAdapter<>(app,android.R.layout.simple_list_item_1,labels));
            empty.setVisibility(choices.isEmpty()?android.view.View.VISIBLE:android.view.View.GONE);
        };
        query.addTextChangedListener(new TextWatcher(){
            public void beforeTextChanged(CharSequence s,int start,int count,int after){}
            public void onTextChanged(CharSequence s,int start,int before,int count){render.run();}
            public void afterTextChanged(Editable s){}
        });
        list.setOnItemClickListener((parent,view,position,id)->{JSONObject picked=choices.get(position);dialog.dismiss();choosePlace(picked);});
        render.run();dialog.show();
    }
    private void choosePlace(JSONObject selected){
        if(!writable.getAsBoolean())return;
        if(!selectable(selected)){app.toast("좌표가 확인된 장소를 골라 주세요.");return;}
        try{
            JSONObject location=new JSONObject().put("kind","PLACE").put("name",selected.optString("name"))
                .put("lat",selected.getDouble("lat")).put("lng",selected.getDouble("lng")).put("placeId",selected.getString("id"));
            if(!selected.optString("address").isEmpty())location.put("address",selected.optString("address"));
            confirm(location,"");
        }catch(Exception invalid){app.toast("장소의 지도 위치를 확인하지 못했어요.");}
    }
    private void requestCurrent(){
        NativeDialogs.builder(app).setTitle("현재 위치 공유")
            .setMessage("현재 위치를 한 번 조회합니다. 지도 미리보기를 위해 지도 제공자에게 좌표가 전달될 수 있어요. 공유하면 이 대화방 참여자가 이 위치를 볼 수 있어요.")
            .setNegativeButton("취소",null).setPositiveButton("위치 확인",(dialog,which)->locate()).show();
    }
    private void locate(){
        if(!writable.getAsBoolean())return;
        LinearLayout waiting=app.col();app.pad(waiting,16,16);waiting.addView(NativeUi.loadingRow(app,"현재 위치를 확인하고 있어요…"),MATCH,WRAP);
        AlertDialog progress=NativeDialogs.builder(app).setTitle("현재 위치 조회").setView(waiting).setNegativeButton("취소",null).show();
        NativePlaceDistance lookup=new NativePlaceDistance(app);
        progress.setOnDismissListener(dialog->lookup.cancelLookup());
        lookup.requestRegion(waiting,fix->{
            if(!progress.isShowing())return;progress.dismiss();
            if(!writable.getAsBoolean())return;
            try{
                JSONObject location=new JSONObject().put("kind","CURRENT").put("name","현재 위치")
                    .put("lat",fix.getLatitude()).put("lng",fix.getLongitude());
                if(!valid(location)){app.toast("위치 정보를 다시 확인해 주세요.");return;}
                String accuracy=fix.hasAccuracy()?"예상 정확도 약 "+Math.round(fix.getAccuracy())+"m":"위치 정확도를 확인하지 못했어요.";
                confirm(location,accuracy);
            }catch(Exception invalid){app.toast("위치를 확인하지 못했어요.");}
        },()->{if(progress.isShowing()){progress.dismiss();app.toast("현재 위치를 확인하지 못했어요. 위치 권한과 위치 서비스를 확인해 주세요.");}});
    }
    private void confirm(JSONObject location,String accuracy){
        if(!writable.getAsBoolean()||!valid(location))return;
        app.dismissKeys();
        LinearLayout panel=app.col();app.pad(panel,16,10);
        NativeMapSurface map=addMap(app,panel,location);
        app.gap(panel,12);
        panel.addView(app.txt(location.optString("name"),16,INK,true),MATCH,WRAP);
        String address=location.optString("address");
        if(!address.isEmpty())panel.addView(app.txt(address,13,GRAY,false),MATCH,WRAP);
        if(!accuracy.isEmpty())panel.addView(app.txt(accuracy,13,GRAY,false),MATCH,WRAP);
        app.gap(panel,6);panel.addView(app.txt("공유한 위치는 대화 기록에 남아요. 지도 표시·길찾기를 위해 지도 제공자에게 좌표가 전달될 수 있어요.",13,GRAY,false),MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle("지도 공유 미리보기").setView(panel).setNegativeButton("취소",null)
            .setPositiveButton("공유하기",(d,w)->{if(writable.getAsBoolean())send.accept(location);}).create();
        dialog.setOnDismissListener(d->{if(map!=null)map.close();});dialog.show();
    }
    /** Lists remain lightweight; the actual provider map opens from this room-scoped destination. */
    static LinearLayout card(MainActivity app,JSONObject location){
        LinearLayout card=app.row();card.setGravity(Gravity.CENTER_VERTICAL);
        FrameLayout symbol=new FrameLayout(app);symbol.setBackground(app.bg(LIGHT,10));
        FrameLayout.LayoutParams marker=new FrameLayout.LayoutParams(app.dp(26),app.dp(26),Gravity.CENTER);
        symbol.addView(app.icon("mappin",26,TEAL),marker);card.addView(symbol,app.dp(50),app.dp(50));app.gap(card,8);
        LinearLayout copy=app.col();TextView name=app.limit(app.txt(location.optString("name"),14,INK,true),2);copy.addView(name,MATCH,WRAP);
        String detail=location.optString("address");if(detail.isEmpty())detail="CURRENT".equals(location.optString("kind"))?"공유된 현재 위치":"공유 장소";
        copy.addView(app.limit(app.txt(detail,12,GRAY,false),2),MATCH,WRAP);
        app.gap(copy,4);copy.addView(app.txt("지도 · 길찾기",12,TEAL,true),MATCH,WRAP);
        card.addView(copy,new LinearLayout.LayoutParams(app.dp(130),WRAP,1f));app.gap(card,4);card.addView(app.icon("chevronright",16,GRAY));
        return card;
    }
    private static NativeMapSurface addMap(MainActivity app,LinearLayout panel,JSONObject location){
        double lat=location.optDouble("lat"),lng=location.optDouble("lng");
        if(Math.abs(lat)>85.05){
            panel.addView(app.txt(String.format(Locale.ROOT,"위도 %.6f · 경도 %.6f",lat,lng),14,INK,false),MATCH,WRAP);
            return null;
        }
        NativeMapSurface map=new NativeMapSurface(app,lat,lng);
        map.setContentDescription(location.optString("name")+" 지도 미리보기");
        panel.addView(map,MATCH,app.dp(176));return map;
    }
    static void open(MainActivity app,JSONObject location){
        if(!valid(location)){app.toast("공유된 위치를 확인하지 못했어요.");return;}
        if(domestic(location)){
            MeetingMap.open(app,location.optString("name"),location.optDouble("lat"),location.optDouble("lng"));return;
        }
        LinearLayout content=app.col();app.pad(content,16,12);
        NativeMapSurface map=addMap(app,content,location);app.gap(content,10);
        content.addView(app.txt(String.format(Locale.ROOT,"위도 %.6f · 경도 %.6f",location.optDouble("lat"),location.optDouble("lng")),14,INK,false),MATCH,WRAP);
        content.addView(app.txt("이 지역의 자동차·도보·대중교통 경로는 현재 앱에서 지원하지 않아요.",13,GRAY,false),MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle(location.optString("name")).setView(content)
            .setPositiveButton("닫기",null).create();dialog.setOnDismissListener(d->{if(map!=null)map.close();});dialog.show();
    }
}
