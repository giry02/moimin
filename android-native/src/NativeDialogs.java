package kr.moimin.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.InsetDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.AbsListView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayList;

import static kr.moimin.android.NativeUi.*;

/** Retain platform selection, button callbacks, focus, cancellation and dismissal behavior. */
final class NativeDialogs {
    private NativeDialogs() {}

    static AlertDialog.Builder builder(Activity owner) {
        return new Builder(owner);
    }

    private static final class Builder extends AlertDialog.Builder {
        private final Activity owner;
        private boolean actionList;
        private boolean form;

        Builder(Activity owner) {
            super(owner);
            this.owner = owner;
        }

        @Override public AlertDialog.Builder setItems(CharSequence[] labels, DialogInterface.OnClickListener listener) {
            actionList = true;
            // Only simple commands use this adapter. Keep Android's checked rows for radio/checkbox lists.
            return super.setAdapter(new ArrayAdapter<CharSequence>(getContext(), android.R.layout.simple_list_item_1, labels) {
                @Override public View getView(int position, View recycled, ViewGroup parent) {
                    TextView row = (TextView) super.getView(position, recycled, parent);
                    row.setSingleLine(false);
                    row.setEllipsize(null);
                    row.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                    row.setTextSize(15);
                    row.setTextColor(destructive(row.getText()) ? RED : INK);
                    row.setMinHeight(dp(row, 52));
                    row.setPaddingRelative(dp(row, 20), dp(row, 11), dp(row, 20), dp(row, 11));
                    return row;
                }
            }, listener);
        }

        @Override public AlertDialog.Builder setView(View view) {
            form = true;
            // Short forms can grow after validation or when large type / an IME reduces the viewport.
            // A nested ListView or ScrollView already owns its own scrolling and must stay bounded.
            if (view instanceof EditText || view instanceof LinearLayout &&
                    ((LinearLayout) view).getOrientation() == LinearLayout.VERTICAL && !containsScroller(view)) {
                ScrollView scroll = new ScrollView(getContext());
                if (view instanceof EditText) scroll.setPadding(dp(scroll, 20), dp(scroll, 8), dp(scroll, 20), 0);
                scroll.addView(view, MATCH, WRAP);
                return super.setView(scroll);
            }
            return super.setView(view);
        }

        @Override public AlertDialog create() {
            AlertDialog dialog = super.create();
            Window window = dialog.getWindow();
            if (window == null) return dialog;
            View anchor = owner.getWindow().getDecorView();
            View decor = window.getDecorView();
            window.setBackgroundDrawable(surface(decor, PAPER, 20, false));
            decor.setClipToOutline(true);
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            boolean actions = actionList && !form;
            int limit = form ? 520 : actions ? 480 : 432;
            fit(window, anchor, limit, actions);
            // Do not consume callers' OnShow/OnDismiss slots, even for create() followed by show().
            decor.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
                final View.OnLayoutChangeListener resize = (v,l,t,r,b,ol,ot,or,ob) -> {
                    if (r - l != or - ol || b - t != ob - ot) fit(window, anchor, limit, actions);
                };
                @Override public void onViewAttachedToWindow(View view) {
                    anchor.addOnLayoutChangeListener(resize);
                    decorate(dialog);
                }
                @Override public void onViewDetachedFromWindow(View view) {
                    anchor.removeOnLayoutChangeListener(resize);
                }
            });
            return dialog;
        }
    }

    private static boolean containsScroller(View view) {
        if (view instanceof AbsListView || view instanceof ScrollView) return true;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) if (containsScroller(group.getChildAt(i))) return true;
        }
        return false;
    }

    private static int dp(View view, int unit) {
        return Math.round(view.getResources().getDisplayMetrics().density * unit);
    }

    private static void fit(Window window, View anchor, int limit, boolean actions) {
        int width = anchor.getWidth();
        if (width == 0) width = dp(anchor, anchor.getResources().getConfiguration().screenWidthDp);
        boolean bottom = actions && width < dp(anchor, 600) && anchor.getHeight() > width;
        WindowManager.LayoutParams params = window.getAttributes();
        params.width = Math.max(1, Math.min(dp(anchor, limit), width - dp(anchor, bottom ? 24 : 32)));
        params.height = WRAP;
        params.gravity = bottom ? Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL : Gravity.CENTER;
        params.y = bottom ? dp(anchor, 12) : 0;
        window.setAttributes(params);
    }

    private static void decorate(AlertDialog dialog) {
        TextView message = dialog.findViewById(android.R.id.message);
        if (message != null) {
            message.setTextColor(0xff494943);
            message.setTextSize(15);
            message.setLineSpacing(dp(message, 4), 1f);
        }
        ListView list = dialog.getListView();
        if (list != null) {
            int gutter = dp(list, 20);
            list.setDivider(new InsetDrawable(new ColorDrawable(LINE), gutter, 0, gutter, 0));
            list.setDividerHeight(1);
            list.setClipToPadding(false);
            list.setPadding(0, dp(list, 6), 0, dp(list, 8));
        }
        arrangeActions(dialog);
    }

    private static boolean destructive(CharSequence label) {
        String text = label.toString();
        return text.equals("삭제") || text.equals("탈퇴") || text.equals("탈퇴하기") || text.equals("거절")
                || text.equals("삭제하기") || text.equals("철회") || text.equals("신청 취소")
                || text.equals("오늘 방문 기록 지우기") || text.equals("휴지통으로 이동") || text.equals("종료하고 휴지통으로");
    }

    private static GradientDrawable surface(View view, int fill, int radius, boolean outline) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(view, radius));
        shape.setColor(fill);
        if (outline) shape.setStroke(dp(view, 1), 0xffd9dad5);
        return shape;
    }

    private static void arrangeActions(AlertDialog dialog) {
        ArrayList<Button> actions = new ArrayList<>(3);
        for (int id : new int[]{DialogInterface.BUTTON_NEUTRAL,DialogInterface.BUTTON_NEGATIVE,DialogInterface.BUTTON_POSITIVE}) {
            Button button = dialog.getButton(id);
            if (button == null || button.getVisibility() != View.VISIBLE) continue;
            styleAction(button, id == DialogInterface.BUTTON_POSITIVE);
            actions.add(button);
        }
        if (actions.isEmpty() || !(actions.get(0).getParent() instanceof LinearLayout)) return;
        LinearLayout bar = (LinearLayout) actions.get(0).getParent();
        if (bar instanceof ActionRow) return;
        for (Button button : actions) if (button.getParent() != bar) return;
        // Keep the original platform buttons (including custom click listeners) and scrolling
        // container. The framework's minimum-height calculation clips filled, multiline actions.
        if (bar.getParent() instanceof ScrollView) {
            ScrollView panel = (ScrollView) bar.getParent();
            panel.setPadding(0, 0, 0, 0);
            panel.setVerticalFadingEdgeEnabled(false);
            panel.setClipToPadding(false);
            for (Button button : actions) bar.removeView(button);
            panel.removeView(bar);
            panel.addView(new ActionRow(panel, actions), MATCH, WRAP);
        } else {
            // OEMs with a different hierarchy still own their button layout.
            bar.setBaselineAligned(false);
            bar.setClipToPadding(false);
            bar.setPadding(dp(bar, 12), dp(bar, 8), dp(bar, 12), dp(bar, 12));
        }
    }

    private static final class ActionRow extends LinearLayout {
        ActionRow(ScrollView panel, ArrayList<Button> buttons) {
            super(panel.getContext());
            setBaselineAligned(false);
            setPadding(dp(this, 16), dp(this, 12), dp(this, 16), dp(this, 16));
            for (Button button : buttons) addView(button, new LayoutParams(WRAP, WRAP));
        }

        @Override protected void onMeasure(int widthSpec, int heightSpec) {
            int count = getChildCount(), gap = dp(this, 8);
            int width = MeasureSpec.getSize(widthSpec) - getPaddingLeft() - getPaddingRight();
            int longest = 0;
            for (int i = 0; i < count; i++) {
                Button button = (Button) getChildAt(i);
                int label = (int) Math.ceil(button.getPaint().measureText(button.getText().toString()));
                longest = Math.max(longest, Math.max(button.getMinWidth(), label + button.getPaddingLeft() + button.getPaddingRight()));
            }
            boolean stack = count > 1 && longest * count + gap * (count - 1) > width;
            setOrientation(stack ? VERTICAL : HORIZONTAL);
            for (int i = 0; i < count; i++) {
                LayoutParams lp = (LayoutParams) getChildAt(i).getLayoutParams();
                lp.width = stack ? MATCH : 0;
                lp.weight = stack ? 0 : 1;
                int spacing = !stack && i > 0 ? gap : 0;
                boolean rtl = getLayoutDirection() == LAYOUT_DIRECTION_RTL;
                lp.setMargins(rtl ? 0 : spacing, stack && i > 0 ? gap : 0, rtl ? spacing : 0, 0);
            }
            super.onMeasure(widthSpec, heightSpec);
            // A stacked action row must reserve room for every action, including the primary
            // confirmation. The dialog body owns vertical scrolling on short displays.
            int minimum = getMeasuredHeight();
            if (getMinimumHeight() != minimum) setMinimumHeight(minimum);
        }
    }

    private static void styleAction(Button button, boolean primary) {
        int color = primary ? (destructive(button.getText()) ? RED : INK) : WHITE;
        int[] disabled = {-android.R.attr.state_enabled};
        int[] normal = {};
        StateListDrawable states = new StateListDrawable();
        states.addState(disabled, surface(button, LINE, 12, false));
        states.addState(normal, surface(button, color, 12, !primary));
        button.setBackgroundTintList(null);
        button.setStateListAnimator(null);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(primary ? 0x36ffffff : 0x2213715e), states, null));
        button.setTextColor(new ColorStateList(new int[][]{disabled, normal},
                new int[]{GRAY, primary ? WHITE : INK}));
        button.setAllCaps(false);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setTextSize(15);
        button.setLetterSpacing(0);
        button.setSingleLine(false);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(dp(button, 48));
        button.setMinWidth(dp(button, 72));
        button.setPaddingRelative(dp(button, 16), dp(button, 10), dp(button, 16), dp(button, 10));
    }
}
