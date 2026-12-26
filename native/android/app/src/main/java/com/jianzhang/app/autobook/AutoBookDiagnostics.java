package com.jianzhang.app.autobook;

import android.Manifest;
import android.app.ActivityManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Set;

/**
 * Opt-in diagnostic build support. Everything here writes only to its own
 * preferences file, never to the ledger, pending queue or dedupe indexes.
 */
public final class AutoBookDiagnostics {
    public static final int FORMAT_VERSION = 1;
    private static final String PREFS = "jianzhang_autobook_diag_v1";
    private static final String KEY_LOG = "log";
    private static final String KEY_SEQ = "log_seq";
    private static final int MAX_ENTRIES = 320;
    private static final Object LOCK = new Object();
    private static final Object SIGNATURE_LOCK = new Object();

    private AutoBookDiagnostics() {}

    private static SharedPreferences prefs(Context context) {
        Context app = context.getApplicationContext();
        return (app == null ? context : app).getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static void log(Context context, String tag, String message) {
        if (context == null) {
            return;
        }
        try {
            String line = stamp() + " [" + tag + "] " + oneLine(message);
            synchronized (LOCK) {
                SharedPreferences preferences = prefs(context);
                JSONArray entries = readArray(preferences.getString(KEY_LOG, "[]"));
                entries.put(line);
                JSONArray kept = new JSONArray();
                for (int i = Math.max(0, entries.length() - MAX_ENTRIES); i < entries.length(); i++) {
                    kept.put(entries.optString(i, ""));
                }
                preferences.edit()
                        .putString(KEY_LOG, kept.toString())
                        .putLong(KEY_SEQ, preferences.getLong(KEY_SEQ, 0L) + 1L)
                        .commit();
            }
        } catch (Throwable ignored) {
            // Diagnostics must never interfere with notification processing.
        }
    }

    public static void logError(Context context, String tag, String message, Throwable error) {
        log(context, tag, message + " | " + errorSummary(error));
    }

    /**
     * Keeps periodic status polling from flooding the bounded log.
     */
    static void logIfChanged(Context context, String category, String signature, String tag, String message) {
        if (context == null) {
            return;
        }
        try {
            synchronized (SIGNATURE_LOCK) {
                SharedPreferences preferences = prefs(context);
                String key = "sig_" + category;
                if (signature.equals(preferences.getString(key, ""))) {
                    return;
                }
                preferences.edit().putString(key, signature).apply();
            }
            log(context, tag, message);
        } catch (Throwable ignored) {
        }
    }

    public static void clear(Context context) {
        try {
            synchronized (LOCK) {
                prefs(context).edit().remove(KEY_LOG).remove(KEY_SEQ).apply();
            }
        } catch (Throwable ignored) {
        }
    }

    public static String buildReport(Context context) {
        Context app = context.getApplicationContext();
        if (app == null) {
            app = context;
        }
        JSONObject report = new JSONObject();
        try {
            report.put("format", "jianzhang-autobook-diagnostics");
            report.put("formatVersion", FORMAT_VERSION);
            report.put("generatedAt", isoNow());
            report.put("generatedAtMillis", System.currentTimeMillis());

            JSONObject appInfo = new JSONObject();
            try {
                PackageInfo packageInfo = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
                appInfo.put("package", app.getPackageName());
                appInfo.put("versionName", packageInfo.versionName);
                appInfo.put("versionCode", Build.VERSION.SDK_INT >= 28
                        ? packageInfo.getLongVersionCode() : packageInfo.versionCode);
            } catch (Exception error) {
                appInfo.put("packageError", errorSummary(error));
            }
            appInfo.put("pid", android.os.Process.myPid());
            report.put("app", appInfo);

            JSONObject device = new JSONObject();
            device.put("manufacturer", Build.MANUFACTURER);
            device.put("model", Build.MODEL);
            device.put("androidRelease", Build.VERSION.RELEASE);
            device.put("sdkInt", Build.VERSION.SDK_INT);
            report.put("device", device);

            JSONObject state = new JSONObject();
            Set<String> enabledListeners = NotificationManagerCompat.getEnabledListenerPackages(app);
            JSONArray listenerPackages = new JSONArray();
            for (String name : enabledListeners) {
                listenerPackages.put(name);
            }
            state.put("notificationAccessGranted", enabledListeners.contains(app.getPackageName()));
            state.put("enabledListenerPackages", listenerPackages);
            try {
                String rawListeners = Settings.Secure.getString(app.getContentResolver(),
                        "enabled_notification_listeners");
                state.put("enabledListenersSetting", rawListeners == null ? "" : rawListeners);
            } catch (Exception error) {
                state.put("enabledListenersSettingError", errorSummary(error));
            }
            state.put("listenerConnected", WechatNotificationListenerService.isConnected());
            state.put("listener", WechatNotificationListenerService.diagnosticSnapshot());
            state.put("pendingEvents", AutoBookStore.getPendingCount(app));
            state.put("keepAliveRunning", AutoBookKeepAliveService.isRunning());
            state.put("lastConnectionTest", AutoBookConnectionTest.diagnosticSnapshot(app));
            state.put("server", AutoBookDiagnosticsServer.diagnosticSnapshot());

            boolean canPost = Build.VERSION.SDK_INT < 33
                    || ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
            state.put("postNotificationsPermission", canPost);
            state.put("appNotificationsEnabled", NotificationManagerCompat.from(app).areNotificationsEnabled());
            state.put("appNotificationImportance", NotificationManagerCompat.from(app).getImportance());
            NotificationManager manager = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            state.put("testChannelImportance", channelImportance(manager, AutoBookConnectionTest.CHANNEL_ID));
            state.put("keepAliveChannelImportance", channelImportance(manager, "jianzhang_autobook"));
            try {
                PowerManager powerManager = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
                state.put("ignoringBatteryOptimizations",
                        powerManager != null && powerManager.isIgnoringBatteryOptimizations(app.getPackageName()));
            } catch (Exception error) {
                state.put("ignoringBatteryOptimizationsError", errorSummary(error));
            }
            try {
                if (Build.VERSION.SDK_INT >= 28) {
                    ActivityManager activityManager =
                            (ActivityManager) app.getSystemService(Context.ACTIVITY_SERVICE);
                    state.put("backgroundRestricted", activityManager != null && activityManager.isBackgroundRestricted());
                } else {
                    state.put("backgroundRestricted", JSONObject.NULL);
                }
            } catch (Exception error) {
                state.put("backgroundRestrictedError", errorSummary(error));
            }
            report.put("state", state);
            synchronized (LOCK) {
                report.put("logSeq", prefs(app).getLong(KEY_SEQ, 0L));
                report.put("log", new JSONArray(prefs(app).getString(KEY_LOG, "[]")));
            }
        } catch (Throwable error) {
            try {
                report.put("reportError", errorSummary(error));
            } catch (Throwable ignored) {
            }
        }
        return report.toString();
    }

    private static int channelImportance(NotificationManager manager, String channelId) {
        if (manager == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return -1;
        }
        try {
            android.app.NotificationChannel channel = manager.getNotificationChannel(channelId);
            return channel == null ? -1 : channel.getImportance();
        } catch (Exception ignored) {
            return -1;
        }
    }

    static String oneLine(String value) {
        if (value == null) {
            return "<null>";
        }
        String cleaned = value.replace("\r", "\\r").replace("\n", "\\n").replace("\t", "\\t");
        if (cleaned.length() > 2200) {
            cleaned = cleaned.substring(0, 2200) + "…(" + value.length() + " chars)";
        }
        return cleaned;
    }

    static JSONArray readArray(String value) {
        try {
            return new JSONArray(value);
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }

    private static String errorSummary(Throwable error) {
        if (error == null) {
            return "unknown error";
        }
        String message = error.getMessage();
        String frame = "";
        StackTraceElement[] stack = error.getStackTrace();
        if (stack != null && stack.length > 0) {
            frame = " @ " + stack[0].toString();
        }
        return error.getClass().getSimpleName() + (message == null ? "" : ": " + message) + frame;
    }

    private static String stamp() {
        return new SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
    }

    private static String isoNow() {
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).format(new Date());
    }
}
