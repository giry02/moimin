package kr.moimin.android;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Rect;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions;
import java.util.function.Consumer;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Bundled Korean/Latin OCR. Text and images stay on the device. */
public final class KoreanReceiptTextRecognizer implements NativeReceiptOcr.Engine {
    public KoreanReceiptTextRecognizer() { }

    @Override public void recognize(Context context, Bitmap photo, Consumer<String> result, Runnable failed) {
        TextRecognizer recognizer = TextRecognition.getClient(new KoreanTextRecognizerOptions.Builder().build());
        try {
            recognizer.process(InputImage.fromBitmap(photo, 0)).addOnCompleteListener(task -> {
                try {
                    if (task.isSuccessful()) result.accept(receiptRows(task.getResult()));
                    else failed.run();
                } finally {
                    recognizer.close();
                }
            });
        } catch (RuntimeException problem) {
            recognizer.close();
            throw problem;
        }
    }

    // Receipt totals are usually in a right-aligned column. ML Kit's text blocks
    // may be ordered by column, so reassemble fragments with matching baselines.
    private static String receiptRows(Text recognized) {
        List<Text.Line> lines=new ArrayList<>();
        for (Text.TextBlock block:recognized.getTextBlocks()) for (Text.Line line:block.getLines())
            if(line.getBoundingBox()!=null && !line.getText().trim().isEmpty())lines.add(line);
        if(lines.isEmpty())return recognized.getText();
        lines.sort(Comparator.comparingInt(line->line.getBoundingBox().centerY()));
        List<List<Text.Line>> rows=new ArrayList<>();
        List<Text.Line> row=null;
        Rect anchor=null;
        for(Text.Line line:lines){
            Rect box=line.getBoundingBox();
            int overlap=anchor==null?0:Math.min(anchor.bottom,box.bottom)-Math.max(anchor.top,box.top);
            boolean sameRow=anchor!=null && overlap>0 && overlap>=0.5f*Math.min(anchor.height(),box.height());
            if(!sameRow){row=new ArrayList<>();rows.add(row);anchor=box;}
            row.add(line);
        }
        StringBuilder text=new StringBuilder();
        for(List<Text.Line> fragments:rows){
            fragments.sort(Comparator.comparingInt(line->line.getBoundingBox().left));
            for(int i=0;i<fragments.size();i++){
                if(i>0)text.append(' ');
                text.append(fragments.get(i).getText());
            }
            text.append('\n');
        }
        return text.toString();
    }
}
