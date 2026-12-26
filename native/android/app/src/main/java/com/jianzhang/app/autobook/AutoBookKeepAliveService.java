package com.jianzhang.app.autobook;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;

import com.jianzhang.app.R;

/**
 * Optional foreground service that keeps the app process (and therefore the
 * notification listener) alive on phones with aggressive background limits.
 */
public class AutoBookKeepAliveService extends Service {
    private static final String CHANNEL_ID = "jianzhang_autobook";
    private static final int NOTIFICATION_ID = 0x4a5a;
    private static volatile boolean running = false;

    public static boolean isRunning() {
        return running;
    }

    public static void start(Context context) {
        Intent intent = new Intent(context.getApplicationContext(), AutoBookKeepAliveService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    public static void stop(Context context) {
        context.stopService(new Intent(context.getApplicationContext(), AutoBookKeepAliveService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        AutoBookDiagnostics.log(this, "KEEPALIVE", "onCreate pid=" + android.os.Process.myPid()
                + " sdk=" + Build.VERSION.SDK_INT);
        AutoBookDiagnosticsServer.ensureStarted(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        AutoBookDiagnostics.log(this, "KEEPALIVE", "onStartCommand startId=" + startId
                + " sdk=" + Build.VERSION.SDK_INT + " running=" + running
                + " notificationPermission=" + androidx.core.app.NotificationManagerCompat.from(this)
                .areNotificationsEnabled());
        try {
            createChannel();
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            AutoBookDiagnostics.log(this, "KEEPALIVE", "startForeground OK");
        } catch (RuntimeException error) {
            running = false;
            AutoBookDiagnostics.logError(this, "KEEPALIVE", "onStartCommand failed -> stopSelf", error);
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        AutoBookDiagnostics.log(this, "KEEPALIVE", "onDestroy");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "简账自动记账",
                NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("保持简账在后台监听微信支付通知");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch == null) {
            launch = new Intent();
        }
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, launch, pendingFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_jianzhang)
                .setContentTitle("简账自动记账")
                .setContentText("正在后台监听微信支付通知")
                .setContentIntent(pendingIntent)
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }
}
