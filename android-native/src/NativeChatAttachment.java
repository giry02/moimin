package kr.moimin.android;

import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.database.Cursor;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.*;
import java.net.HttpURLConnection;
import java.util.concurrent.Executor;
import org.json.JSONObject;
import static kr.moimin.android.NativeUi.*;

final class NativeChatAttachment {
    static final int MAX_BYTES=2*1024*1024;
    static boolean valid(JSONObject file){
        return file!=null && file.optInt("size")>0 && file.optInt("size")<=MAX_BYTES
            && file.optString("url").matches("/api/media/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
            && file.optString("mime").matches("image/(jpeg|png|webp)|video/mp4|application/pdf");
    }
    static String filename(MainActivity app,Uri uri,String fallback){
        try(Cursor cursor=app.getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
            if(cursor!=null&&cursor.moveToFirst()){
                String name=cursor.getString(0);if(name!=null){name=name.replaceAll("[\\p{Cntrl}/\\\\]","_").trim();if(!name.isEmpty())return name.substring(0,Math.min(name.length(),180));}
            }
        }catch(Exception ignored){}return fallback;
    }
    static byte[] read(InputStream in)throws IOException{
        if(in==null)throw new IOException("File unavailable");
        try(InputStream source=in;ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] buffer=new byte[16384];int count;
            while((count=source.read(buffer))!=-1){if(out.size()+count>MAX_BYTES)throw new IOException("File too large");out.write(buffer,0,count);}
            if(out.size()==0)throw new IOException("Empty attachment");return out.toByteArray();
        }
    }
    static JSONObject prepare(MainActivity app,Uri uri,String requestedMime,String preparedPhoto)throws Exception{
        String mime=requestedMime,data;
        if(preparedPhoto!=null){mime=preparedPhoto.substring(5,preparedPhoto.indexOf(';'));data=preparedPhoto.substring(preparedPhoto.indexOf(',')+1);}
        else{
            byte[] bytes=read(app.getContentResolver().openInputStream(uri));
            if("video/mp4".equals(mime)&&(bytes.length<24||bytes[4]!='f'||bytes[5]!='t'||bytes[6]!='y'||bytes[7]!='p'))throw new IOException("Invalid MP4");
            if("application/pdf".equals(mime)&&(bytes.length<5||!new String(bytes,0,5,java.nio.charset.StandardCharsets.US_ASCII).equals("%PDF-")))throw new IOException("Invalid PDF");
            data=android.util.Base64.encodeToString(bytes,android.util.Base64.NO_WRAP);
        }
        return new JSONObject().put("mime",mime).put("name",filename(app,uri,mime.startsWith("image/")?"사진.jpg":mime.equals("video/mp4")?"영상.mp4":"문서.pdf")).put("data",data);
    }
    static void showPdf(MainActivity app,NativeAccount.Session user,Executor executor,JSONObject attachment){
        LinearLayout panel=app.col();app.pad(panel,12,8);
        TextView status=app.txt("문서 불러오는 중…",13,GRAY,false);panel.addView(status,MATCH,WRAP);
        ImageView image=new ImageView(app);image.setAdjustViewBounds(true);panel.addView(image,MATCH,app.dp(390));
        LinearLayout controls=app.row();panel.addView(controls,MATCH,WRAP);
        AlertDialog dialog=NativeDialogs.builder(app).setTitle(attachment.optString("name")).setView(panel).setPositiveButton("닫기",null).show();
        File[] file={null};PdfRenderer[] renderer={null};int[] page={0};
        Runnable render=()->{
            if(renderer[0]==null)return;
            try(PdfRenderer.Page sheet=renderer[0].openPage(page[0])){
                int width=900,height=Math.min(1800,Math.max(1,(int)(width*(double)sheet.getHeight()/sheet.getWidth())));
                Bitmap bitmap=Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888);bitmap.eraseColor(android.graphics.Color.WHITE);
                sheet.render(bitmap,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);image.setImageBitmap(bitmap);
                status.setText((page[0]+1)+" / "+renderer[0].getPageCount()+" 페이지");
            }catch(Exception failure){status.setText("문서를 열 수 없어요.");}
        };
        controls.addView(app.btn("이전",false,()->{if(renderer[0]!=null&&page[0]>0){page[0]--;render.run();}}),app.fill());app.gap(controls,8);
        controls.addView(app.btn("다음",false,()->{if(renderer[0]!=null&&page[0]+1<renderer[0].getPageCount()){page[0]++;render.run();}}),app.fill());
        dialog.setOnDismissListener(d->{if(renderer[0]!=null)renderer[0].close();if(file[0]!=null)file[0].delete();});
        executor.execute(()->{
            File downloaded=null;HttpURLConnection http=null;
            try{
                http=user.get(attachment.getString("url"),"application/pdf");if(http.getResponseCode()!=200)throw new IOException("Document unavailable");
                byte[] bytes=read(http.getInputStream());downloaded=File.createTempFile("moimin-chat-",".pdf",app.getCacheDir());
                try(OutputStream out=new FileOutputStream(downloaded)){out.write(bytes);}
                File ready=downloaded;
                app.runOnUiThread(()->{if(!dialog.isShowing()||NativeAccount.current!=user){ready.delete();return;}
                    try{file[0]=ready;renderer[0]=new PdfRenderer(ParcelFileDescriptor.open(ready,ParcelFileDescriptor.MODE_READ_ONLY));render.run();}catch(Exception ex){status.setText("문서를 열 수 없어요.");}});
            }catch(Exception ex){if(downloaded!=null)downloaded.delete();app.runOnUiThread(()->status.setText("문서를 불러오지 못했어요."));}
            finally{if(http!=null)http.disconnect();}
        });
    }
}
