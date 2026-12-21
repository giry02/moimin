package kr.moimin.android;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;
import java.util.regex.Pattern;

/** Temporary private output for the system camera. Only generated receipt files are addressable. */
public final class ReceiptCameraProvider extends ContentProvider {
    private static final Pattern FILE_NAME = Pattern.compile("[a-f0-9-]{36}\\.jpg");
    private static final String SUFFIX = ".receipt-camera";

    public static Uri create(Context context) throws IOException {
        File directory = new File(context.getCacheDir(), "receiptCaptures");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Cannot create capture directory");
        File[] prior = directory.listFiles();
        if (prior != null) for (File file : prior) {
            if (FILE_NAME.matcher(file.getName()).matches() && System.currentTimeMillis() - file.lastModified() > 86400000L) file.delete();
        }
        File photo = new File(directory, UUID.randomUUID().toString() + ".jpg");
        if (!photo.createNewFile()) throw new IOException("Cannot prepare capture");
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + SUFFIX).appendPath(photo.getName()).build();
    }

    static boolean owns(Context context, Uri uri) {
        return uri != null && "content".equals(uri.getScheme()) && (context.getPackageName() + SUFFIX).equals(uri.getAuthority())
            && uri.getPathSegments().size() == 1 && FILE_NAME.matcher(uri.getLastPathSegment()).matches();
    }

    static void discard(Context context, Uri uri) {
        if (owns(context, uri)) new File(new File(context.getCacheDir(), "receiptCaptures"), uri.getLastPathSegment()).delete();
    }

    private File file(Uri uri) throws FileNotFoundException {
        Context context = getContext();
        if (context == null || !owns(context, uri)) throw new FileNotFoundException("Unknown capture");
        File file = new File(new File(context.getCacheDir(), "receiptCaptures"), uri.getLastPathSegment());
        if (!file.isFile()) throw new FileNotFoundException("Capture expired");
        return file;
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File photo = file(uri);
        return ParcelFileDescriptor.open(photo, ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        try {
            File photo = file(uri);
            String[] columns = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
            MatrixCursor result = new MatrixCursor(columns, 1);
            Object[] values = new Object[columns.length];
            for (int i = 0; i < columns.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) values[i] = photo.getName();
                else if (OpenableColumns.SIZE.equals(columns[i])) values[i] = photo.length();
            }
            result.addRow(values);
            return result;
        } catch (FileNotFoundException missing) { return null; }
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
