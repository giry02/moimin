package kr.moimin.android;

import android.content.*;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;
import java.util.UUID;

/** One random URI per camera request. No access to paths outside the capture cache. */
public final class CaptureProvider extends ContentProvider {
    static Uri create(Context c) throws IOException {
        File dir = new File(c.getCacheDir(), "captures");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old)
            if (System.currentTimeMillis()-f.lastModified()>86400000L) f.delete();
        File target = new File(dir,UUID.randomUUID().toString()+".jpg");
        if (!target.createNewFile()) throw new IOException();
        return new Uri.Builder().scheme("content").authority(c.getPackageName()+".capture").appendPath(target.getName()).build();
    }
    private File checked(Uri uri) {
        String name = uri.getLastPathSegment();
        if (!getContext().getPackageName().concat(".capture").equals(uri.getAuthority())
                || uri.getPathSegments().size()!=1 || name==null || !name.matches("[0-9a-f-]{36}\\.jpg"))
            throw new SecurityException();
        File file = new File(new File(getContext().getCacheDir(),"captures"),name);
        if (!file.isFile()) throw new SecurityException();
        return file;
    }
    @Override public boolean onCreate(){return true;}
    @Override public String getType(Uri uri){checked(uri);return "image/jpeg";}
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(checked(uri),"r".equals(mode) ? ParcelFileDescriptor.MODE_READ_ONLY :
                ParcelFileDescriptor.MODE_WRITE_ONLY|ParcelFileDescriptor.MODE_TRUNCATE);
    }
    @Override public Cursor query(Uri uri,String[] projection,String selection,String[] args,String sort){
        File f=checked(uri);
        String[] cols=projection==null?new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE}:projection;
        MatrixCursor result=new MatrixCursor(cols,1);
        MatrixCursor.RowBuilder r=result.newRow();
        for(String col:cols){
            if(OpenableColumns.DISPLAY_NAME.equals(col))r.add(f.getName());
            else if(OpenableColumns.SIZE.equals(col))r.add(f.length());
            else r.add(null);
        }
        return result;
    }
    @Override public int delete(Uri uri,String where,String[] args){throw new UnsupportedOperationException();}
    @Override public int update(Uri uri,ContentValues v,String w,String[] a){throw new UnsupportedOperationException();}
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException();}
}
