package kr.moimin.android;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/** SDK builds use the bundled device-only recognizer; dependency-free builds retain manual entry. */
final class NativeReceiptOcr {
    interface Engine { void recognize(Context context, Bitmap photo, Consumer<String> text, Runnable failed); }
    enum Status { FOUND, UNCERTAIN, UNAVAILABLE, FAILED }
    static final class Result {
        final Status status;
        final Long amount;
        Result(Status status, Long amount) { this.status = status; this.amount = amount; }
    }
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private NativeReceiptOcr() { }

    static void recognize(Context context, String image, Consumer<Result> callback) {
        IO.execute(() -> {
            Engine engine;
            try {
                Class<?> provider = Class.forName("kr.moimin.android.KoreanReceiptTextRecognizer");
                engine = (Engine)provider.getConstructor().newInstance();
            } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
                MAIN.post(() -> callback.accept(new Result(Status.UNAVAILABLE, null)));
                return;
            }
            Bitmap photo;
            try {
                final String prefix = "data:image/jpeg;base64,";
                if (image == null || !image.startsWith(prefix)) throw new IllegalArgumentException("Unsupported receipt image");
                byte[] data = Base64.decode(image.substring(prefix.length()), Base64.DEFAULT);
                photo = BitmapFactory.decodeByteArray(data, 0, data.length);
                if (photo == null) throw new IllegalArgumentException("Unreadable receipt image");
            } catch (RuntimeException invalid) {
                MAIN.post(() -> callback.accept(new Result(Status.FAILED, null)));
                return;
            }
            Consumer<Result> finish = result -> {
                photo.recycle();
                MAIN.post(() -> callback.accept(result));
            };
            try {
                engine.recognize(context.getApplicationContext(), photo, text -> {
                    Long amount = ReceiptAmountParser.find(text);
                    finish.accept(new Result(amount == null ? Status.UNCERTAIN : Status.FOUND, amount));
                }, () -> finish.accept(new Result(Status.FAILED, null)));
            } catch (RuntimeException | LinkageError problem) {
                finish.accept(new Result(Status.FAILED, null));
            }
        });
    }
}
