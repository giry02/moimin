package kr.moimin.android;

import android.app.AlertDialog;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.*;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import static kr.moimin.android.NativeUi.*;

/** The same immutable character artwork as the web picker, loaded from the APK. */
final class NativeChatStickers {
    private final MainActivity app;
    private final Map<String,JSONObject> byId = new LinkedHashMap<>();
    private List<JSONObject> packs = new ArrayList<>(), emojis = new ArrayList<>();
    private String selectedPack="redcap";
    NativeChatStickers(MainActivity app) {
        this.app=app;
        try (InputStream in=app.getAssets().open("stickers.json"); ByteArrayOutputStream bytes=new ByteArrayOutputStream()) {
            byte[] buffer=new byte[8192];int count;
            while((count=in.read(buffer))!=-1)bytes.write(buffer,0,count);
            JSONObject catalog=new JSONObject(new String(bytes.toByteArray(),StandardCharsets.UTF_8));
            packs=MainActivity.rows(catalog.optJSONArray("packs"));
            emojis=MainActivity.rows(catalog.optJSONArray("emojiCategories"));
            for(JSONObject sticker:MainActivity.rows(catalog.optJSONArray("stickers")))byId.put(sticker.getString("id"),sticker);
        } catch(Exception missing){ /* Keep text chat available if an old asset bundle is incomplete. */ }
    }
    JSONObject get(String id){return byId.get(id);}
    private ImageView art(JSONObject sticker,int size){
        ImageView image=app.photo(sticker.optString("image"),size,0);
        image.setBackgroundColor(Color.TRANSPARENT);image.setScaleType(ImageView.ScaleType.FIT_CENTER);
        return image;
    }
    /** Adds the original character to a received bubble; never treats a message as a file path. */
    boolean addMessage(LinearLayout bubble,String id){
        JSONObject sticker=get(id);if(sticker==null)return false;
        ImageView image=art(sticker,124);image.setContentDescription("이모티콘: "+sticker.optString("label"));
        bubble.addView(image,app.dp(124),app.dp(124));
        if(sticker.optBoolean("caption")){
            TextView caption=app.txt(sticker.optString("label"),13,INK,true);caption.setGravity(Gravity.CENTER);
            bubble.addView(caption,app.dp(124),WRAP);
        }
        return true;
    }

    void show(Consumer<String> emojiSelected,Consumer<String> stickerSelected){
        app.dismissKeys();
        LinearLayout content=app.col();app.pad(content,14,6);
        LinearLayout modes=app.row();content.addView(modes,MATCH,WRAP);
        TextView stickersTab=app.btn("스티커",true,()->{}),emojiTab=app.btn("이모지",false,()->{});
        modes.addView(stickersTab,app.fill());app.gap(modes,8);modes.addView(emojiTab,app.fill());
        app.gap(content,12);
        LinearLayout body=app.col();content.addView(body,MATCH,WRAP);
        AlertDialog picker=NativeDialogs.builder(app).setTitle("이모티콘 선택").setView(content).setNegativeButton("닫기",null).create();
        Runnable stickers=()->{
            switchMode(stickersTab,emojiTab,true);body.removeAllViews();
            LinearLayout packStrip=app.strip(body);packStrip.setGravity(Gravity.CENTER_VERTICAL);
            TextView title=app.txt("",15,INK,true);
            LinearLayout packHeader=app.row();packHeader.setGravity(Gravity.CENTER_VERTICAL);app.gap(body,4);
            packHeader.addView(title,app.fill());
            TextView allPacks=app.link("캐릭터 "+packs.size()+"개 ▾",TEAL,()->{});allPacks.setMinHeight(app.dp(44));
            app.gap(packHeader,6);packHeader.addView(allPacks,WRAP,WRAP);body.addView(packHeader,MATCH,WRAP);
            GridView grid=grid();body.addView(grid,MATCH,app.dp(260));
            List<JSONObject> shown=new ArrayList<>();
            Runnable refresh=()->{
                List<JSONObject> matching=new ArrayList<>();
                for(JSONObject item:byId.values())if(selectedPack.equals(item.optString("pack")))matching.add(item);
                shown.clear();shown.addAll(matching);
                for(JSONObject pack:packs)if(selectedPack.equals(pack.optString("id")))title.setText(pack.optString("name")+" · "+shown.size()+"종");
                for(int i=0;i<packStrip.getChildCount();i++){
                    View child=packStrip.getChildAt(i);boolean active=selectedPack.equals(child.getTag());
                    child.setSelected(active);child.setBackground(app.bg(active?LIGHT:Color.TRANSPARENT,10));
                    if(active&&packStrip.getParent() instanceof HorizontalScrollView){
                        HorizontalScrollView scroll=(HorizontalScrollView)packStrip.getParent();
                        child.post(()->{
                            if(child.getLeft()<scroll.getScrollX()||child.getRight()>scroll.getScrollX()+scroll.getWidth())
                                scroll.smoothScrollTo(child.getLeft(),0);
                        });
                    }
                }
                grid.setAdapter(new BaseAdapter(){
                    public int getCount(){return shown.size();}
                    public Object getItem(int position){return shown.get(position);}
                    public long getItemId(int position){return position;}
                    public View getView(int position,View old,ViewGroup parent){
                        JSONObject item=shown.get(position);LinearLayout cell=app.col();app.pad(cell,2,4);cell.setGravity(Gravity.CENTER);
                        ImageView image=art(item,56);cell.addView(image,app.dp(56),app.dp(56));
                        TextView label=app.limit(app.txt(item.optString("label"),11,INK,false),2);label.setGravity(Gravity.CENTER);
                        cell.addView(label,MATCH,app.dp(32));cell.setContentDescription(item.optString("label")+" 스티커");
                        return cell;
                    }
                });
                grid.setSelection(0);
            };
            for(JSONObject pack:packs){
                String id=pack.optString("id");JSONObject cover=get(pack.optString("coverId"));
                if(cover==null)continue;
                LinearLayout tile=app.col();app.pad(tile,3,5);tile.setGravity(Gravity.CENTER);
                tile.addView(art(cover,42),app.dp(42),app.dp(42));
                TextView name=app.limit(app.txt(pack.optString("shortName"),11,GRAY,false),1);name.setGravity(Gravity.CENTER);tile.addView(name,MATCH,WRAP);
                tile.setTag(id);tile.setContentDescription(pack.optString("name"));
                app.tappable(tile,()->{selectedPack=id;refresh.run();});
                packStrip.addView(tile,app.dp(66),WRAP);app.gap(packStrip,4);
            }
            grid.setOnItemClickListener((parent,view,position,id)->preview(picker,shown.get(position),stickerSelected));
            allPacks.setOnClickListener(v->{
                String[] names=new String[packs.size()];int checked=-1;
                for(int i=0;i<packs.size();i++){
                    JSONObject pack=packs.get(i);names[i]=pack.optString("name");
                    if(selectedPack.equals(pack.optString("id")))checked=i;
                }
                NativeDialogs.builder(app).setTitle("캐릭터 선택").setSingleChoiceItems(names,checked,(dialog,index)->{
                    selectedPack=packs.get(index).optString("id");dialog.dismiss();refresh.run();
                }).setNegativeButton("닫기",null).show();
            });
            refresh.run();
            if(packs.isEmpty())title.setText("스티커를 불러오지 못했어요.");
        };
        Runnable emoji=()->{
            switchMode(stickersTab,emojiTab,false);body.removeAllViews();
            LinearLayout tabs=app.strip(body);app.gap(body,8);
            GridView grid=grid();grid.setNumColumns(6);body.addView(grid,MATCH,app.dp(245));
            List<JSONObject> shown=new ArrayList<>();
            Consumer<JSONObject> draw=category->{
                shown.clear();shown.addAll(MainActivity.rows(category.optJSONArray("items")));
                grid.setAdapter(new BaseAdapter(){
                    public int getCount(){return shown.size();}
                    public Object getItem(int position){return shown.get(position);}
                    public long getItemId(int position){return position;}
                    public View getView(int position,View old,ViewGroup parent){
                        JSONObject item=shown.get(position);TextView cell=app.txt(item.optString("emoji"),26,INK,false);
                        cell.setGravity(Gravity.CENTER);cell.setMinHeight(app.dp(48));cell.setContentDescription(item.optString("label")+" 이모지 넣기");return cell;
                    }
                });grid.setSelection(0);
            };
            for(JSONObject category:emojis){tabs.addView(app.chip(category.optString("emoji")+" "+category.optString("label"),false,()->draw.accept(category)));app.gap(tabs,6);}
            if(!emojis.isEmpty())draw.accept(emojis.get(0));
            else{
                // The plain-text fallback preserves the basic emoji keyboard on old APKs.
                JSONObject fallback=new JSONObject();JSONArray items=new JSONArray();
                try{for(String face:new String[]{"😊","👍","❤️","😂","🙏","👏","🎉","😍","✨","🤔","😄","😅","🔥","🥰","😎","😭"})items.put(new JSONObject().put("emoji",face).put("label",face));fallback.put("items",items);}catch(Exception ignored){}
                draw.accept(fallback);
            }
            grid.setOnItemClickListener((parent,view,position,id)->{picker.dismiss();emojiSelected.accept(shown.get(position).optString("emoji"));});
        };
        stickersTab.setOnClickListener(v->stickers.run());emojiTab.setOnClickListener(v->emoji.run());
        if(packs.isEmpty())emoji.run();else stickers.run();picker.show();
    }
    private void switchMode(TextView sticker,TextView emoji,boolean isSticker){
        sticker.setTextColor(isSticker?WHITE:INK);sticker.setBackground(isSticker?app.bg(INK,12):app.border(WHITE,12));sticker.setSelected(isSticker);
        emoji.setTextColor(isSticker?INK:WHITE);emoji.setBackground(isSticker?app.border(WHITE,12):app.bg(INK,12));emoji.setSelected(!isSticker);
    }
    private GridView grid(){
        GridView grid=new GridView(app);grid.setNumColumns(4);grid.setStretchMode(GridView.STRETCH_COLUMN_WIDTH);
        grid.setHorizontalSpacing(app.dp(2));grid.setVerticalSpacing(app.dp(4));grid.setClipToPadding(false);
        grid.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);grid.setVerticalScrollBarEnabled(true);return grid;
    }
    private void preview(AlertDialog picker,JSONObject sticker,Consumer<String> selected){
        LinearLayout panel=app.col();app.pad(panel,16,12);panel.setGravity(Gravity.CENTER);
        ImageView image=art(sticker,150);panel.addView(image,app.dp(150),app.dp(150));
        TextView label=app.txt(sticker.optString("label"),15,INK,true);label.setGravity(Gravity.CENTER);panel.addView(label,MATCH,WRAP);
        NativeDialogs.builder(app).setTitle("이모티콘 미리보기").setView(panel).setNegativeButton("다시 선택",null)
            .setPositiveButton("보내기",(dialog,which)->{picker.dismiss();selected.accept(sticker.optString("id"));}).show();
    }
}
