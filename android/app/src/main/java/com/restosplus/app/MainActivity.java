package com.restosplus.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/** One running order workspace across rotations, with no privileged JS bridge. */
public final class MainActivity extends Activity {
    private static final String HOME = "https://restosplus.com/";
    private static final int GREEN = Color.rgb(16, 47, 36);
    private WebView web;
    private ShiftAlerts alerts;
    private LinearLayout cover;
    private TextView message;
    private Button retry;
    private boolean failed;
    private boolean backPending;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(GREEN);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        alerts = new ShiftAlerts(this);
        web = new WebView(this);
        if (Build.VERSION.SDK_INT >= 26) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setBackgroundColor(GREEN);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = web.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " RestOSPlusAndroid/1.3");
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        root.addView(web, -1, -1);
        cover = new LinearLayout(this);
        cover.setOrientation(LinearLayout.VERTICAL);
        cover.setGravity(Gravity.CENTER);
        cover.setBackgroundColor(GREEN);
        cover.setClickable(true);
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.restosplus_icon);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int logoSize = Math.round(112 * getResources().getDisplayMetrics().density);
        cover.addView(logo, new LinearLayout.LayoutParams(logoSize, logoSize));
        TextView heading = label("RestOS+", 36);
        heading.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        cover.addView(heading);
        message = label("Abriendo la sucursal…", 16);
        message.setPadding(32, 24, 32, 32);
        cover.addView(message);
        retry = new Button(this);
        retry.setText("Volver a intentar");
        retry.setAllCaps(false);
        retry.setVisibility(View.GONE);
        retry.setOnClickListener(v -> {
            failed = false;
            retry.setVisibility(View.GONE);
            message.setText("Conectando…");
            web.loadUrl(HOME);
        });
        cover.addView(retry);
        root.addView(cover, -1, -1);
        setContentView(root);
        enterFullScreen();
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                boolean https = "https".equalsIgnoreCase(scheme);
                if (https && "restosplus.com".equalsIgnoreCase(uri.getHost())
                        && (uri.getPort() == -1 || uri.getPort() == 443)) return false;
                if (request.isForMainFrame() && request.hasGesture()
                        && (https || "tel".equals(scheme) || "mailto".equals(scheme))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) { /* remain on the order */ }
                }
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) unavailable();
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest request, WebResourceResponse error) {
                if (request.isForMainFrame() && error.getStatusCode() >= 400) unavailable();
            }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                alerts.detach();
            }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                alerts.detach();
                ((FrameLayout) view.getParent()).removeView(view);
                view.destroy();
                web = null;
                unavailable();
                retry.setOnClickListener(v -> recreate());
                return true;
            }
            @Override public void onPageFinished(WebView v, String url) {
                if (!failed && url.startsWith(HOME)) {
                    cover.setVisibility(View.GONE);
                    alerts.attach(v, url);
                }
            }
        });
        web.loadUrl(HOME);
    }

    private TextView label(String text, int size) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextColor(Color.WHITE);
        v.setTextSize(size);
        v.setGravity(Gravity.CENTER);
        return v;
    }

    private void unavailable() {
        failed = true;
        message.setText("No se pudo abrir RestOS+. Revisa la conexión e inténtalo de nuevo.");
        retry.setVisibility(View.VISIBLE);
        cover.setVisibility(View.VISIBLE);
    }

    // Let an edge swipe reveal Android controls. Never reserve or intercept the
    // system gesture area for the draggable in-app shortcut.
    @SuppressWarnings("deprecation")
    private void enterFullScreen() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) enterFullScreen();
    }

    @Override public void onBackPressed() {
        if (failed || web == null) { moveTaskToBack(true); return; }
        if (backPending) return;
        backPending = true;
        web.evaluateJavascript("!window.dispatchEvent(new Event('restos:back',{cancelable:true}))", result -> {
            backPending = false;
            if (web == null || "true".equals(result)) return;
            if (web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
        });
    }

    @Override protected void onStart() { super.onStart(); alerts.visible(true); }
    @Override protected void onResume() { super.onResume(); alerts.resume(true); }
    @Override protected void onPause() { alerts.resume(false); super.onPause(); }
    @Override protected void onStop() { alerts.visible(false); super.onStop(); }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        alerts.onIntent(intent);
    }
    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == ShiftAlerts.PERMISSION) alerts.permissionResult();
    }

    @Override protected void onDestroy() {
        alerts.detach();
        if (web != null) {
            ((FrameLayout) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
