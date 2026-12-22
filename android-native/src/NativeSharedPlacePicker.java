package kr.moimin.android;

import android.app.AlertDialog;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import java.util.Locale;
import java.util.function.Consumer;
import org.json.JSONObject;
import static kr.moimin.android.NativeUi.*;

/** Pick an existing accessible place or register a fresh Kakao listing. */
final class NativeSharedPlacePicker {
    static void pick(MainActivity app,String initial,String group,String title,Consumer<JSONObject> selected){
        LinearLayout container=app.col();app.pad(container,16,12);
        LinearLayout search=app.row();
        EditText query=app.input("장소명·지역",initial,160);
        search.addView(query,app.fill());app.gap(search,8);
        LinearLayout results=app.col();
        AlertDialog[] dialog={null};
        Consumer<JSONObject> choose=place->{if(dialog[0]!=null)dialog[0].dismiss();selected.accept(place);};
        Runnable render=()->{
            results.removeAllViews();
            String q=query.getText().toString().trim().toLowerCase(Locale.KOREAN);
            int shown=0;
            for(JSONObject place:app.rows("places")){
                if(place.optBoolean("personal"))continue;
                String haystack=(place.optString("name")+" "+place.optString("area")+" "+place.optString("address")).toLowerCase(Locale.KOREAN);
                if(!q.isEmpty()&&!haystack.contains(q))continue;
                if(shown++>=40)break;
                app.option(results,"mappin",place.optString("name"),place.optString("area"),()->choose.accept(place));app.line(results);
            }
            if(shown==0)results.addView(app.txt("저장된 장소에서 찾지 못했어요.",13,GRAY,false),MATCH,WRAP);
        };
        search.addView(app.btn("검색",true,()->{app.dismissKeys();render.run();}),app.lp(app.dp(70),app.dp(48)));
        container.addView(search,MATCH,WRAP);app.gap(container,8);
        container.addView(app.btn("카카오에서 업체 검색",false,()->app.businessSearch().pick(query.getText().toString().trim(),group,title,choose)),MATCH,WRAP);
        app.gap(container,8);container.addView(results,MATCH,WRAP);
        ScrollView scroll=new ScrollView(app);scroll.addView(container,MATCH,WRAP);
        dialog[0]=NativeDialogs.builder(app).setTitle(title).setView(scroll).setNegativeButton("닫기",null).show();
        query.setOnEditorActionListener((v,action,event)->{app.dismissKeys();render.run();return true;});
        render.run();
    }
}
