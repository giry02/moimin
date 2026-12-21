package kr.moimin.android;

import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.PopupWindow;
import android.widget.ScrollView;
import android.widget.TextView;
import java.lang.ref.WeakReference;
import java.util.function.Consumer;
import java.util.function.IntConsumer;

import static kr.moimin.android.NativeUi.*;

/** A message's reactions and commands, positioned against the pressed bubble. */
final class NativeMessageMenu {
    private static WeakReference<PopupWindow> active = new WeakReference<>(null);

    private NativeMessageMenu() {}

    static void show(MainActivity app, View anchor, String[] emojis, String[] accessibleEmojiLabels,
                     boolean[] selected, IntConsumer onReaction, String[] labels, String[] icons,
                     boolean destructiveLast, IntConsumer onAction) {
        show(app, anchor, emojis, accessibleEmojiLabels, selected, onReaction, labels, icons,
            destructiveLast, onAction, null);
    }

    static PopupWindow show(MainActivity app, View anchor, String[] emojis, String[] accessibleEmojiLabels,
                            boolean[] selected, IntConsumer onReaction, String[] labels, String[] icons,
                            boolean destructiveLast, IntConsumer onAction, Consumer<PopupWindow> onDismissed) {
        if (app.isFinishing() || app.isDestroyed() || !anchor.isAttachedToWindow()) return null;
        PopupWindow previous = active.get();
        if (previous != null) previous.dismiss();

        View decor = app.getWindow().getDecorView();
        Rect frame = new Rect();
        anchor.getWindowVisibleDisplayFrame(frame);
        int[] decorLocation = new int[2];
        decor.getLocationOnScreen(decorLocation);
        if (!frame.intersect(decorLocation[0], decorLocation[1],
                decorLocation[0] + decor.getWidth(), decorLocation[1] + decor.getHeight())) return null;

        int[] location = new int[2];
        anchor.getLocationOnScreen(location);
        Rect bubble = new Rect(location[0], location[1], location[0] + anchor.getWidth(),
                location[1] + anchor.getHeight());
        if (!bubble.intersect(frame)) return null;

        int margin = app.dp(12), gutter = app.dp(8);
        int width = Math.min(app.dp(300), frame.width() - 2 * margin);
        int maxHeight = frame.height() - 2 * margin;
        if (width < app.dp(64) || maxHeight < app.dp(48)) return null;

        LinearLayout panel = app.col();
        app.pad(panel, 8, 4);
        ScrollView scroll = new ScrollView(app);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setBackground(app.border(WHITE, 16));
        scroll.setClipToOutline(true);
        scroll.addView(panel, MATCH, WRAP);
        PopupWindow popup = new PopupWindow(scroll, width, WRAP, true);
        popup.setBackgroundDrawable(app.border(WHITE, 16));
        popup.setElevation(app.dp(8));
        popup.setOutsideTouchable(true);
        popup.setClippingEnabled(true);
        popup.setInputMethodMode(PopupWindow.INPUT_METHOD_NOT_NEEDED);

        if (emojis != null && emojis.length > 0 && onReaction != null) {
            int columns = Math.max(1, Math.min(emojis.length,
                    (width - app.dp(16) + app.dp(4)) / app.dp(52)));
            LinearLayout reactionRow = null;
            for (int i = 0; i < emojis.length; i++) {
                final int index = i;
                if (i % columns == 0) {
                    if (i > 0) app.gap(panel, 4);
                    reactionRow = app.row();
                    panel.addView(reactionRow, MATCH, WRAP);
                } else app.gap(reactionRow, 4);
                boolean checked = selected != null && index < selected.length && selected[index];
                TextView emoji = app.txt(emojis[index], 23, INK, false);
                emoji.setGravity(Gravity.CENTER);
                emoji.setMinHeight(app.dp(48));
                emoji.setSelected(checked);
                GradientDrawable surface = app.bg(checked ? 0xffe5f1ec : PAPER, 12);
                surface.setStroke(app.dp(1), checked ? TEAL : LINE);
                emoji.setBackground(surface);
                String label = accessibleEmojiLabels != null && index < accessibleEmojiLabels.length
                        ? accessibleEmojiLabels[index] : emojis[index];
                emoji.setContentDescription(label + (checked ? " 선택됨" : ""));
                app.tappable(emoji, () -> select(app, anchor, popup, onReaction, index));
                reactionRow.addView(emoji, app.fill());
            }
            if (labels != null && labels.length > 0) {
                app.gap(panel, 6);
                app.line(panel);
                app.gap(panel, 3);
            }
        }

        if (labels != null && onAction != null) {
            for (int i = 0; i < labels.length; i++) {
                final int index = i;
                int color = destructiveLast && i == labels.length - 1 ? RED : INK;
                LinearLayout action = app.row();
                action.setMinimumHeight(app.dp(48));
                app.pad(action, 12, 8);
                if (icons != null && i < icons.length && icons[i] != null && !icons[i].isEmpty()) {
                    action.addView(app.icon(icons[i], 20, color));
                    app.gap(action, 12);
                }
                TextView title = app.txt(labels[i], 15, color, false);
                action.addView(title, app.fill());
                app.tappable(action, () -> select(app, anchor, popup, onAction, index));
                panel.addView(action, MATCH, WRAP);
            }
        }

        if (panel.getChildCount() == 0) return null;
        panel.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED));
        int height = Math.min(panel.getMeasuredHeight(), maxHeight);
        int above = bubble.top - gutter - (frame.top + margin);
        int below = frame.bottom - margin - (bubble.bottom + gutter);
        int y;
        if (height <= above) y = bubble.top - gutter - height;
        else if (height <= below) y = bubble.bottom + gutter;
        else if (Math.max(above, below) >= app.dp(48)) {
            if (above >= below) {
                height = above;
                y = bubble.top - gutter - height;
            } else {
                height = below;
                y = bubble.bottom + gutter;
            }
        } else {
            y = Math.max(frame.top + margin, Math.min(bubble.top, frame.bottom - margin - height));
        }
        int x = bubble.centerX() > frame.centerX() ? bubble.right - width : bubble.left;
        x = Math.max(frame.left + margin, Math.min(x, frame.right - margin - width));
        popup.setHeight(height);

        View.OnAttachStateChangeListener detach = new View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(View view) {}
            @Override public void onViewDetachedFromWindow(View view) { popup.dismiss(); }
        };
        Runnable cleanup = () -> {
            anchor.removeOnAttachStateChangeListener(detach);
            if (decor != anchor) decor.removeOnAttachStateChangeListener(detach);
            if (active.get() == popup) active.clear();
        };
        anchor.addOnAttachStateChangeListener(detach);
        if (decor != anchor) decor.addOnAttachStateChangeListener(detach);
        popup.setOnDismissListener(() -> {
            cleanup.run();
            if (onDismissed != null) onDismissed.accept(popup);
        });
        active = new WeakReference<>(popup);

        try {
            if (Build.VERSION.SDK_INT >= 29) {
                popup.setIsLaidOutInScreen(true);
                popup.showAtLocation(anchor, Gravity.TOP | Gravity.LEFT, x, y);
            } else {
                popup.showAsDropDown(anchor, x - location[0], y - location[1] - anchor.getHeight(), Gravity.LEFT);
            }
            return popup;
        } catch (WindowManager.BadTokenException | IllegalStateException error) {
            popup.dismiss();
            cleanup.run();
            return null;
        }
    }

    private static void select(MainActivity app, View anchor, PopupWindow popup, IntConsumer action, int index) {
        if (!popup.isShowing()) return;
        popup.dismiss();
        if (!app.isFinishing() && !app.isDestroyed() && anchor.isAttachedToWindow()) action.accept(index);
    }
}
