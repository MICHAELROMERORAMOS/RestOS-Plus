package com.restosplus.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import org.json.JSONException;
import org.json.JSONObject;

/** Single-origin, session-scoped message port. Never receives authentication tokens. */
final class ShiftAlerts {
    static final int PERMISSION = 812;
    private static final Uri ORIGIN = Uri.parse("https://restosplus.com");
    private final Activity activity;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private WebMessagePort port;
    private String session;
    private long expires;
    private boolean resumed, visible, requesting;

    ShiftAlerts(Activity activity) {
        this.activity = activity;
        ShiftService.clear(activity);
    }

    void attach(WebView web, String url) {
        // The authorized start page may already have changed through history.replaceState.
        String current = web.getUrl();
        if (port != null || current == null || !url.startsWith("https://restosplus.com/")
                || !current.startsWith("https://restosplus.com/") || current.startsWith("https://restosplus.com/menu/")
                || url.startsWith("https://restosplus.com/menu/")) return;
        WebMessagePort[] pair = web.createWebMessageChannel();
        port = pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                if (source != port || message == null) return;
                String raw = message.getData();
                if (raw == null || raw.length() > 1024) return;
                try { receive(new JSONObject(raw)); }
                catch (JSONException ignored) { /* Reject malformed messages. */ }
                catch (RuntimeException unavailable) { stop(); status("unavailable"); }
            }
        });
        web.postWebMessage(new WebMessage("restos:alerts:v1", new WebMessagePort[]{pair[1]}), ORIGIN);
    }

    private void send(String type, String key, String value) {
        if (port == null || session == null) return;
        try {
            JSONObject data = new JSONObject().put("id", session).put("type", type).put(key, value);
            port.postMessage(new WebMessage(data.toString()));
        } catch (JSONException | IllegalStateException ignored) { /* The document has left. */ }
    }
    private void status(String value) { send("status", "value", value); }
    private boolean valid() { return session != null && expires > System.currentTimeMillis(); }
    private boolean allowed(String target) {
        return target.matches("qr-orders|tables|deliveries|quick-service|cashier|kitchen|coffee|dessert|bar|other-station");
    }

    private void receive(JSONObject message) throws JSONException {
        String type = message.getString("type"), id = message.getString("id");
        if (!id.matches("[0-9a-f]{32}")) return;
        if ("session".equals(type) || "enable".equals(type)) {
            long until = message.getLong("expires"), now = System.currentTimeMillis();
            if (until <= now || until - now > 86400000L) return;
            if (!id.equals(session)) { stop(); session = id; }
            expires = until;
            timer.removeCallbacksAndMessages(null);
            timer.postDelayed(() -> { if (!valid()) { stop(); status("pending"); } }, until - now + 50);
            reconcile("enable".equals(type));
            return;
        }
        if (!id.equals(session)) return;
        if ("stop".equals(type)) { stop(); session = null; expires = 0; timer.removeCallbacksAndMessages(null); return; }
        if (!"alert".equals(type) || !valid() || (visible && !message.optBoolean("hidden"))) return;
        String target = message.getString("target");
        String title = message.getString("title"), body = message.getString("body");
        if (allowed(target) && title.length() <= 80 && body.length() <= 130) {
            ShiftService.post(activity, id, message.getString("kind"), title, body, target);
        }
    }

    private void reconcile(boolean explicit) {
        if (!valid()) { stop(); return; }
        if (!resumed || requesting) return;
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            stop();
            if (!activity.getPreferences(0).getBoolean("asked", false)
                    || (explicit && activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) {
                activity.getPreferences(0).edit().putBoolean("asked", true).apply();
                requesting = true;
                activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERMISSION);
            } else denied(explicit);
            return;
        }
        if (!activity.getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            stop(); denied(explicit); return;
        }
        if (ShiftService.active(session)) { status("active"); return; }
        if (session.equals(ShiftService.requested)) return;
        ShiftService.requested = session;
        ShiftService.stateChanged = () -> status(ShiftService.active(session) ? "active" : "unavailable");
        try {
            // The Activity is resumed. Promote the service immediately in onStartCommand.
            activity.startService(new Intent(activity, ShiftService.class).putExtra("shift", session));
        } catch (RuntimeException unavailable) { stop(); status("unavailable"); }
    }

    private void denied(boolean explicit) {
        status("denied");
        if (explicit) {
            Intent intent = Build.VERSION.SDK_INT >= 26
                ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName())
                : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + activity.getPackageName()));
            activity.startActivity(intent);
        }
    }

    void onIntent(Intent intent) {
        if (!valid() || !session.equals(intent.getStringExtra("shift"))) return;
        String target = intent.getStringExtra("target");
        if ("pause".equals(target)) { stop(); send("pause", "target", ""); session = null; }
        else if (target != null && allowed(target)) send("open", "target", target);
    }
    void visible(boolean value) { visible = value; }
    void resume(boolean value) { resumed = value; if (value) reconcile(false); }
    void permissionResult() { requesting = false; reconcile(false); }

    private void stop() {
        if (session != null && session.equals(ShiftService.requested)) {
            ShiftService.stateChanged = null;
            ShiftService.requested = null;
            activity.stopService(new Intent(activity, ShiftService.class));
            ShiftService.clear(activity);
        }
    }
    void detach() {
        stop();
        session = null;
        expires = 0;
        timer.removeCallbacksAndMessages(null);
        if (port != null) { port.close(); port = null; }
    }
}
