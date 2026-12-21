package kr.moimin.android;

import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import static kr.moimin.android.NativeUi.*;

/** The selected message, shown next to the composer until the user sends or cancels. */
final class NativeReplyDraft extends LinearLayout {
    private final TextView title;
    private final TextView preview;

    NativeReplyDraft(MainActivity app, Runnable onCancel) {
        super(app);
        setOrientation(VERTICAL);
        setPadding(app.dp(12),app.dp(6),app.dp(12),0);

        LinearLayout card=app.row();
        card.setMinimumHeight(app.dp(60));
        card.setBackground(app.border(WHITE,12));
        card.setPadding(app.dp(12),app.dp(6),app.dp(4),app.dp(6));
        card.addView(app.icon("reply",18,TEAL));
        app.gap(card,10);

        LinearLayout copy=app.col();
        title=app.limit(app.txt("",13,TEAL,true),1);
        preview=app.limit(app.txt("",13,GRAY,false),1);
        copy.addView(title,MATCH,WRAP);
        app.gap(copy,3);
        copy.addView(preview,MATCH,WRAP);
        card.addView(copy,app.fill());
        app.gap(card,4);

        ImageView close=app.action("x","답장 취소",()->{
            clearReply();
            onCancel.run();
        });
        close.setLayoutParams(app.lp(app.dp(44),app.dp(44)));
        close.setPadding(app.dp(13),app.dp(13),app.dp(13),app.dp(13));
        card.addView(close);
        addView(card,MATCH,WRAP);
        setVisibility(View.GONE);
    }

    void showReply(String author,String original) {
        title.setText(NativeUi.chatReplyTitle(author));
        preview.setText(NativeUi.chatReplySnippet(original));
        setVisibility(View.VISIBLE);
    }

    void clearReply() {
        setVisibility(View.GONE);
        title.setText("");
        preview.setText("");
    }
}
