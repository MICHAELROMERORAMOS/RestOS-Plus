package com.restosplus.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/** Keeps the existing operational connection in a user-visible foreground task.
 * No second socket, stored credentials, polling, boot receiver or sticky restart. */
public final class ShiftService extends Service {
    private static final String SHIFT = "shift";
    private static final int SERVICE_ID = 1;
    private static int sequence = 10;
    private static String running;
    static String requested;
    static Runnable stateChanged;

    @Override public IBinder onBind(Intent intent) { return null; }

    private static Notification.Builder builder(Context context, String channel, String label, boolean live) {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel settings = new NotificationChannel(channel, label,
                live ? NotificationManager.IMPORTANCE_LOW : NotificationManager.IMPORTANCE_HIGH);
            settings.setShowBadge(!live);
            settings.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            context.getSystemService(NotificationManager.class).createNotificationChannel(settings);
            builder = new Notification.Builder(context, channel);
        } else {
            builder = new Notification.Builder(context)
                .setPriority(live ? Notification.PRIORITY_LOW : Notification.PRIORITY_HIGH);
            if (!live) builder.setDefaults(Notification.DEFAULT_ALL);
        }
        return builder.setSmallIcon(R.drawable.restosplus_notification)
            .setColor(0xff19563e).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(live ? Notification.CATEGORY_SERVICE : Notification.CATEGORY_EVENT);
    }

    private static PendingIntent open(Context context, String id, String target) {
        Intent intent = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("shift", id).putExtra("target", target);
        return PendingIntent.getActivity(context, ++sequence, intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String id = intent == null ? null : intent.getStringExtra("shift");
        if (id == null || !id.equals(requested)) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        try {
            Notification notification = builder(this, SHIFT, "Servicio de avisos", true)
                .setContentTitle("RestOS+ · Avisos activos")
                .setContentText("Escuchando pedidos y llamadas de la sucursal")
                .setOnlyAlertOnce(true).setOngoing(true).setShowWhen(false)
                .setContentIntent(open(this, id, ""))
                .addAction(new Notification.Action.Builder(null, "Pausar", open(this, id, "pause")).build())
                .build();
            startForeground(SERVICE_ID, notification);
            running = id;
        } catch (RuntimeException unavailable) {
            running = requested = null;
            stopSelf(startId);
        }
        if (stateChanged != null) stateChanged.run();
        return START_NOT_STICKY;
    }

    static boolean active(String id) { return id != null && id.equals(running) && id.equals(requested); }

    static void clear(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        for (android.service.notification.StatusBarNotification n : manager.getActiveNotifications()) {
            if ("restos-event".equals(n.getTag())) manager.cancel(n.getTag(), n.getId());
        }
    }

    static void post(Context context, String id, String kind, String title, String body, String target) {
        if (!active(id)) return;
        String label;
        switch (kind) {
            case "qr": label = "Pedidos QR"; break;
            case "table": label = "Llamados de mesa"; break;
            case "ready": label = "Listos para entregar"; break;
            case "station": label = "Nuevas comandas"; break;
            default: return;
        }
        Notification.Builder b = builder(context, kind, label, false).setContentTitle(title)
            .setContentText(body).setAutoCancel(true).setContentIntent(open(context, id, target));
        if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(15 * 60 * 1000L);
        context.getSystemService(NotificationManager.class).notify("restos-event", sequence, b.build());
    }

    @Override public void onDestroy() {
        running = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        clear(this);
        super.onDestroy();
    }
}
