package kr.moimin.android;

import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;

/** Exactly one view owns safe areas for a window, including floating IMEs and display cutouts. */
final class SafeInsets {
    private SafeInsets() {}
    static void apply(Window window, View root) {
        if (Build.VERSION.SDK_INT < 30) return;
        window.setDecorFitsSystemWindows(false);
        int l = root.getPaddingLeft(), t = root.getPaddingTop(), r = root.getPaddingRight(), b = root.getPaddingBottom();
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets bounds = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(l + bounds.left, t + bounds.top, r + bounds.right, b + bounds.bottom);
            return WindowInsets.CONSUMED;
        });
        root.requestApplyInsets();
    }
}
