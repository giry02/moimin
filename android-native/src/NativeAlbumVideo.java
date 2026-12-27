package kr.moimin.android;

import android.app.AlertDialog;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.TextView;
import android.widget.VideoView;
import java.io.*;
import java.net.HttpURLConnection;
import java.util.concurrent.Executor;
import static kr.moimin.android.NativeUi.*;

/** Private short videos are transferred as bounded bytes, never embedded in JSON or shared to another player. */
final class NativeAlbumVideo {
    static final int MAX_BYTES=4*1024*1024;
    private static final String PREFIX="moimin-album-video-";

    private NativeAlbumVideo() {}

    static byte[] prepare(MainActivity app,Uri uri) throws Exception {
        String mime=app.getContentResolver().getType(uri);
        if(!"video/mp4".equalsIgnoreCase(mime))throw new IOException("MP4 required");
        byte[] bytes;
        try(InputStream in=app.getContentResolver().openInputStream(uri);ByteArrayOutputStream out=new ByteArrayOutputStream()){
            if(in==null)throw new IOException("Unavailable video");
            transfer(in,out);bytes=out.toByteArray();
        }
        if(bytes.length<24||bytes[4]!='f'||bytes[5]!='t'||bytes[6]!='y'||bytes[7]!='p')throw new IOException("Invalid MP4");
        MediaMetadataRetriever metadata=new MediaMetadataRetriever();
        try {
            metadata.setDataSource(app,uri);
            if(!"yes".equals(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO)))throw new IOException("Video track required");
        }finally{metadata.release();}
        return bytes;
    }

    private static void transfer(InputStream in,OutputStream out)throws IOException {
        int size=0,count;
        byte[] buffer=new byte[16384];
        while((count=in.read(buffer))!=-1){
            size+=count;if(size>MAX_BYTES)throw new IOException("Video too large");
            out.write(buffer,0,count);
        }
        if(size==0)throw new IOException("Empty video");
    }

    private static File download(MainActivity app,NativeAccount.Session user,String path)throws IOException {
        if(!path.matches("/api/media/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"))throw new IOException("Invalid video URL");
        File cache=app.getCacheDir();
        File[] stale=cache.listFiles((dir,name)->name.startsWith(PREFIX)&&name.endsWith(".mp4"));
        if(stale!=null)for(File file:stale)if(file.lastModified()<System.currentTimeMillis()-24L*60*60*1000)file.delete();
        File file=File.createTempFile(PREFIX,".mp4",cache);
        boolean complete=false;
        HttpURLConnection http=null;
        try {
            http=user.get(path,"video/mp4");http.setReadTimeout(35000);
            if(http.getResponseCode()!=200||!"video/mp4".equalsIgnoreCase(http.getContentType())
                ||http.getContentLengthLong()>MAX_BYTES)throw new IOException("Unavailable video");
            try(InputStream in=http.getInputStream();OutputStream out=new FileOutputStream(file)){transfer(in,out);}
            complete=true;return file;
        }finally{
            if(http!=null)http.disconnect();if(!complete)file.delete();
        }
    }

    static AlertDialog show(MainActivity app,NativeAccount.Session user,Executor executor,String title,String path,String caption,Runnable comments){
        LinearLayout page=app.col();app.pad(page,16,8);
        TextView status=app.txt("영상을 불러오는 중…",14,GRAY,false);page.addView(status,MATCH,WRAP);
        VideoView video=new VideoView(app);video.setContentDescription(title);
        page.addView(video,MATCH,app.dp(260));video.setVisibility(View.GONE);
        if(!caption.isEmpty()){app.gap(page,8);page.addView(app.txt(caption,14,INK,false),MATCH,WRAP);}
        AlertDialog.Builder builder=NativeDialogs.builder(app).setTitle(title).setView(page).setPositiveButton("닫기",null);
        if(comments!=null)builder.setNeutralButton("댓글",(dialog,which)->comments.run());
        AlertDialog viewer=builder.show();
        File[] active={null};
        viewer.setOnDismissListener(dialog->{video.stopPlayback();if(active[0]!=null){active[0].delete();active[0]=null;}});
        video.setOnErrorListener((player,what,extra)->{
            video.stopPlayback();video.setVisibility(View.GONE);status.setText("이 영상 형식을 재생할 수 없어요.");status.setVisibility(View.VISIBLE);return true;
        });
        executor.execute(()->{
            try {
                File file=download(app,user,path);
                app.runOnUiThread(()->{
                    if(!viewer.isShowing()||app.isDestroyed()||NativeAccount.current!=user){file.delete();return;}
                    active[0]=file;status.setVisibility(View.GONE);video.setVisibility(View.VISIBLE);
                    MediaController controls=new MediaController(app);controls.setAnchorView(video);video.setMediaController(controls);
                    video.setOnPreparedListener(player->{if(viewer.isShowing()&&NativeAccount.current==user){video.start();controls.show(3000);}});
                    video.setVideoPath(file.getAbsolutePath());
                });
            }catch(Exception unavailable){app.runOnUiThread(()->{if(viewer.isShowing())status.setText("영상을 불러오지 못했어요. 다시 열어 주세요.");});}
        });
        return viewer;
    }
}
