package com.jianzhang.app.autobook;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;

import androidx.core.app.NotificationCompat;

import com.jianzhang.app.R;

import org.json.JSONObject;

import java.util.UUID;

/**
 * Sends one local diagnostic notification and records whether the app's own
 * NotificationListenerService received it. This state lives in a separate
 * preferences file and never enters the auto-bookkeeping queue or ledger.
 */
final class AutoBookConnectionTest {
    static final String EXTRA_TOKEN = "com.jianzhang.app.autobook.CONNECTION_TEST_TOKEN";
    static final String CHANNEL_ID = "jianzhang_connection_test";
    private static final String PREFS = "jianzhang_autobook_connection_test";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_POSTED_AT = "posted_at_elapsed";
    private static final String KEY_DETECTED_AT = "detected_at_elapsed";
    private static final long NOTIFICATION_TIMEOUT_MS = 15L * 1000L;
    private static final Object LOCK = new Object();

    private AutoBookConnectionTest() {}

    static final class Status {
        final boolean valid;
        final boolean detected;
        final long elapsedMs;

        private Status(boolean valid, boolean detected, long elapsedMs) {
            this.valid = valid;
            this.detected = detected;
            this.elapsedMs = elapsedMs;
        }

        static Status invalid() {
            return new Status(false, false, -1L);
        }
    }

    /**
     * Stores the pending token synchronously before posting, so a fast listener
     * callback cannot race ahead of the state it needs to acknowledge.
     */
    static String startTest(Context context) {
        Context app = context.getApplicationContext();
        String token = UUID.randomUUID().toString();
        long postedAt = SystemClock.elapsedRealtime();
        AutoBookDiagnostics.log(app, "CONNTEST", "startTest channel=" + CHANNEL_ID
                + " notificationId=" + AutoBookConnectionTestProtocol.NOTIFICATION_ID
                + " tokenPrefix=" + token.substring(0, 8) + " appNotificationsEnabled="
                + androidx.core.app.NotificationManagerCompat.from(app).areNotificationsEnabled()
                + " channelBlocked=" + isChannelBlocked(app));
        synchronized (LOCK) {
            boolean saved = prefs(app).edit()
                    .putString(KEY_TOKEN, token)
                    .putLong(KEY_POSTED_AT, postedAt)
                    .putLong(KEY_DETECTED_AT, 0L)
                    .commit();
            if (!saved) {
                AutoBookDiagnostics.log(app, "CONNTEST", "persist pending token failed");
                throw new IllegalStateException("Could not persist connection test state");
            }
        }

        NotificationManager manager =
                (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            clearPending(app, token);
            AutoBookDiagnostics.log(app, "CONNTEST", "NotificationManager unavailable");
            throw new IllegalStateException("Notification service is unavailable");
        }
        try {
            createChannel(manager);
            manager.notify(AutoBookConnectionTestProtocol.NOTIFICATION_ID, buildNotification(app, token));
            AutoBookDiagnostics.log(app, "CONNTEST", "notify returned tokenPrefix="
                    + token.substring(0, 8) + " postedAtElapsed=" + postedAt);
            return token;
        } catch (RuntimeException error) {
            AutoBookDiagnostics.logError(app, "CONNTEST", "notify threw", error);
            clearPending(app, token);
            throw error;
        }
    }

    static boolean isChannelBlocked(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return false;
        }
        NotificationManager manager = (NotificationManager) context.getApplicationContext()
                .getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return false;
        }
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL_ID);
        return channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE;
    }

    /**
     * Called on the listener thread for every posted status bar notification.
     * Returns true only for a current, app-owned test notification.
     */
    static boolean recordDetection(Context context, StatusBarNotification sbn) {
        if (sbn == null || sbn.getNotification() == null) {
            return false;
        }
        Bundle extras = sbn.getNotification().extras;
        if (extras == null) {
            return false;
        }
        String token = extras.getString(EXTRA_TOKEN);
        Context app = context.getApplicationContext();
        boolean ownPackage = app.getPackageName().equals(sbn.getPackageName());
        boolean ownShape = AutoBookConnectionTestProtocol.isOwnTestNotification(
                app.getPackageName(), sbn.getPackageName(), sbn.getId(), token);
        if (ownPackage) {
            AutoBookDiagnostics.log(app, "CONNTEST", "own callback package=" + sbn.getPackageName()
                    + " id=" + sbn.getId() + " tokenPresent=" + (token != null)
                    + " ownTestShape=" + ownShape);
        }
        if (!ownShape) {
            return false;
        }
        synchronized (LOCK) {
            SharedPreferences preferences = prefs(app);
            if (!token.equals(preferences.getString(KEY_TOKEN, ""))) {
                AutoBookDiagnostics.log(app, "CONNTEST", "drop unmatched token");
                return false;
            }
            long postedAt = preferences.getLong(KEY_POSTED_AT, 0L);
            long detectedAt = SystemClock.elapsedRealtime();
            if (!AutoBookConnectionTestProtocol.isWithinPendingWindow(postedAt, detectedAt)) {
                AutoBookDiagnostics.log(app, "CONNTEST", "drop outside window ageMs="
                        + (detectedAt - postedAt));
                return false;
            }
            if (preferences.getLong(KEY_DETECTED_AT, 0L) > 0L) {
                AutoBookDiagnostics.log(app, "CONNTEST", "duplicate detection ignored");
                return true;
            }
            boolean saved = preferences.edit().putLong(KEY_DETECTED_AT, detectedAt).commit();
            AutoBookDiagnostics.log(app, "CONNTEST", "detected saved=" + saved
                    + " elapsedMs=" + (detectedAt - postedAt));
            return saved;
        }
    }

    static JSONObject diagnosticSnapshot(Context context) {
        JSONObject snapshot = new JSONObject();
        try {
            synchronized (LOCK) {
                SharedPreferences preferences = prefs(context.getApplicationContext());
                String token = preferences.getString(KEY_TOKEN, "");
                long postedAt = preferences.getLong(KEY_POSTED_AT, 0L);
                long detectedAt = preferences.getLong(KEY_DETECTED_AT, 0L);
                snapshot.put("hasRecord", !token.isEmpty());
                snapshot.put("detected", detectedAt > 0L && detectedAt >= postedAt);
                snapshot.put("elapsedMs", detectedAt > 0L && detectedAt >= postedAt ? detectedAt - postedAt : -1L);
                snapshot.put("postedAgeMs", postedAt > 0L ? SystemClock.elapsedRealtime() - postedAt : -1L);
            }
        } catch (Exception ignored) {
        }
        return snapshot;
    }

    static Status getStatus(Context context, String token) {
        if (token == null || token.isEmpty()) {
            return Status.invalid();
        }
        synchronized (LOCK) {
            SharedPreferences preferences = prefs(context.getApplicationContext());
            if (!token.equals(preferences.getString(KEY_TOKEN, ""))) {
                return Status.invalid();
            }
            long postedAt = preferences.getLong(KEY_POSTED_AT, 0L);
            long detectedAt = preferences.getLong(KEY_DETECTED_AT, 0L);
            if (detectedAt > 0L && detectedAt >= postedAt) {
                return new Status(true, true, detectedAt - postedAt);
            }
            return new Status(true, false, -1L);
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static void clearPending(Context context, String token) {
        synchronized (LOCK) {
            SharedPreferences preferences = prefs(context);
            if (token.equals(preferences.getString(KEY_TOKEN, ""))) {
                preferences.edit().clear().commit();
            }
        }
    }

    private static void createChannel(NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || manager.getNotificationChannel(CHANNEL_ID) != null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "简账通知联通测试",
                NotificationManager.IMPORTANCE_DEFAULT
        );
        channel.setDescription("用于验证简账能否发送并检测到自己的测试通知");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private static Notification buildNotification(Context context, String token) {
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) {
            launch = new Intent();
        }
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(context, 0, launch, pendingFlags);

        Bundle extras = new Bundle();
        extras.putString(EXTRA_TOKEN, token);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_jianzhang)
                .setContentTitle("简账通知联通测试")
                .setContentText("这是一次性测试通知，不会写入或修改账本")
                .setStyle(new NotificationCompat.BigTextStyle()
                        .bigText("正在验证系统通知能否到达简账的监听服务。本次测试不会写入或修改任何账单。"))
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .addExtras(extras);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setTimeoutAfter(NOTIFICATION_TIMEOUT_MS);
        }
        return builder.build();
    }
}
