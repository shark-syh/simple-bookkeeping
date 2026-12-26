package com.jianzhang.app.autobook;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

/**
 * Reads only notifications posted by WeChat (com.tencent.mm). Chat messages are
 * ignored by the parser; only the WeChat Pay and receipt service templates are
 * converted into ledger events.
 */
public class WechatNotificationListenerService extends NotificationListenerService {
    private static final String WECHAT_PACKAGE = "com.tencent.mm";
    private static final Pattern PAYMENT_MARKER = Pattern.compile(
            "支付|收款|到账|退款|付款|消费|扣款|转账|红包|零钱|金额|[¥￥]|[0-9]+(?:\\.[0-9]{1,2})?\\s*元");
    private static volatile boolean connected = false;
    private static final AtomicLong TOTAL_CALLBACKS = new AtomicLong();
    private static final AtomicLong WECHAT_CALLBACKS = new AtomicLong();
    private static final AtomicLong NON_WECHAT_CALLBACKS = new AtomicLong();
    private static final AtomicLong OWN_CALLBACKS = new AtomicLong();
    private static volatile long createdAt = 0L;
    private static volatile long connectedAt = 0L;
    private static volatile long disconnectedAt = 0L;
    private static volatile long destroyedAt = 0L;
    private static volatile long lastCallbackAt = 0L;
    private static volatile long lastWechatAt = 0L;

    public static boolean isConnected() {
        return connected;
    }

    static JSONObject diagnosticSnapshot() {
        JSONObject snapshot = new JSONObject();
        try {
            snapshot.put("createdAt", createdAt);
            snapshot.put("connectedAt", connectedAt);
            snapshot.put("disconnectedAt", disconnectedAt);
            snapshot.put("destroyedAt", destroyedAt);
            snapshot.put("lastCallbackAt", lastCallbackAt);
            snapshot.put("lastWechatAt", lastWechatAt);
            snapshot.put("totalCallbacks", TOTAL_CALLBACKS.get());
            snapshot.put("wechatCallbacks", WECHAT_CALLBACKS.get());
            snapshot.put("nonWechatCallbacks", NON_WECHAT_CALLBACKS.get());
            snapshot.put("ownCallbacks", OWN_CALLBACKS.get());
        } catch (Exception ignored) {
        }
        return snapshot;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createdAt = System.currentTimeMillis();
        AutoBookDiagnostics.log(this, "LISTENER", "onCreate pid=" + android.os.Process.myPid()
                + " sdk=" + android.os.Build.VERSION.SDK_INT);
        AutoBookDiagnosticsServer.ensureStarted(this);
    }

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        connected = true;
        connectedAt = System.currentTimeMillis();
        AutoBookDiagnostics.log(this, "LISTENER", "onListenerConnected");
        try {
            AutoBookStore.pruneSeen(this, System.currentTimeMillis());
        } catch (Exception error) {
            AutoBookDiagnostics.logError(this, "LISTENER", "pruneSeen failed", error);
        }
    }

    @Override
    public void onListenerDisconnected() {
        connected = false;
        disconnectedAt = System.currentTimeMillis();
        AutoBookDiagnostics.log(this, "LISTENER", "onListenerDisconnected");
        super.onListenerDisconnected();
    }

    @Override
    public void onDestroy() {
        connected = false;
        destroyedAt = System.currentTimeMillis();
        AutoBookDiagnostics.log(this, "LISTENER", "onDestroy pid=" + android.os.Process.myPid());
        super.onDestroy();
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        long now = System.currentTimeMillis();
        TOTAL_CALLBACKS.incrementAndGet();
        lastCallbackAt = now;
        try {
            if (sbn == null || sbn.getNotification() == null) {
                return;
            }
            if (getPackageName().equals(sbn.getPackageName())) {
                OWN_CALLBACKS.incrementAndGet();
            }
            // The opt-in loopback diagnostic is consumed here and never reaches
            // the WeChat parser or AutoBookStore's pending-event queue.
            if (AutoBookConnectionTest.recordDetection(this, sbn)) {
                return;
            }
            if (!WECHAT_PACKAGE.equals(sbn.getPackageName())) {
                NON_WECHAT_CALLBACKS.incrementAndGet();
                return;
            }
            WECHAT_CALLBACKS.incrementAndGet();
            lastWechatAt = now;
            Notification notification = sbn.getNotification();
            // Do not discard FLAG_GROUP_SUMMARY: on some phones the complete
            // payment text is only present on the summary. AutoBookStore's
            // two-second cross-key burst check prevents the child and summary
            // notifications from both being recorded.
            WechatNotificationParser.Parsed parsed = null;
            Throwable parseError = null;
            try {
                parsed = parseNotification(notification);
            } catch (Exception error) {
                parseError = error;
                AutoBookDiagnostics.logError(this, "PARSER", "parseNotification threw", error);
            }
            logWechatNotification(sbn, parsed, parseError);
            if (parsed == null) {
                return;
            }
            String key = sbn.getKey();
            if (key == null || key.isEmpty()) {
                key = sbn.getPackageName() + ":" + sbn.getId() + ":" + sbn.getTag();
            }
            long postedAt = sbn.getPostTime();
            if (postedAt <= 0) {
                postedAt = System.currentTimeMillis();
            }
            AutoBookStore.recordIfNew(this, key, parsed, postedAt);
        } catch (Exception error) {
            // A malformed notification must never crash the system listener.
            AutoBookDiagnostics.logError(this, "SVC", "onNotificationPosted failed", error);
        }
    }

    /**
     * Diagnostic-only snapshot of payment-looking WeChat notifications. Normal
     * chat messages are counted in diagnosticSnapshot() but their text is not
     * copied into the diagnostic log.
     */
    private void logWechatNotification(StatusBarNotification sbn,
                                       WechatNotificationParser.Parsed parsed,
                                       Throwable parseError) {
        try {
            Notification notification = sbn.getNotification();
            Bundle extras = notification.extras;
            StringBuilder visibleText = new StringBuilder();
            if (notification.tickerText != null) {
                visibleText.append(notification.tickerText).append(' ');
            }
            if (extras != null) {
                for (String key : extras.keySet()) {
                    Object value = extras.get(key);
                    if (value instanceof CharSequence) {
                        visibleText.append(value).append(' ');
                    } else if (value instanceof CharSequence[]) {
                        for (CharSequence item : (CharSequence[]) value) {
                            visibleText.append(item).append(' ');
                        }
                    }
                }
            }
            if (parsed == null && !PAYMENT_MARKER.matcher(visibleText).find()) {
                return;
            }

            JSONObject diag = new JSONObject();
            diag.put("id", sbn.getId());
            diag.put("key", String.valueOf(sbn.getKey()));
            diag.put("postTime", sbn.getPostTime());
            diag.put("flags", notification.flags);
            diag.put("groupSummary", (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0);
            diag.put("ongoing", (notification.flags & Notification.FLAG_ONGOING_EVENT) != 0);
            diag.put("clearable", sbn.isClearable());
            diag.put("category", String.valueOf(notification.category));
            diag.put("channelId", String.valueOf(notification.getChannelId()));
            diag.put("visibility", notification.visibility);
            diag.put("priority", notification.priority);
            diag.put("number", notification.number);
            diag.put("extrasKeys", extras == null ? new JSONArray() : new JSONArray(sortedKeys(extras)));

            String title = "";
            JSONArray fields = new JSONArray();
            if (extras != null) {
                if (extras.get(Notification.EXTRA_TITLE) != null) {
                    title = text(extras.getCharSequence(Notification.EXTRA_TITLE));
                }
                addField(fields, "EXTRA_TITLE", extras.get(Notification.EXTRA_TITLE));
                addField(fields, "EXTRA_TITLE_BIG", extras.get(Notification.EXTRA_TITLE_BIG));
                addField(fields, "EXTRA_CONVERSATION_TITLE", extras.get(Notification.EXTRA_CONVERSATION_TITLE));
                addField(fields, "EXTRA_TEXT", extras.get(Notification.EXTRA_TEXT));
                addField(fields, "EXTRA_BIG_TEXT", extras.get(Notification.EXTRA_BIG_TEXT));
                addField(fields, "EXTRA_SUB_TEXT", extras.get(Notification.EXTRA_SUB_TEXT));
                addField(fields, "EXTRA_SUMMARY_TEXT", extras.get(Notification.EXTRA_SUMMARY_TEXT));
                addField(fields, "EXTRA_INFO_TEXT", extras.get(Notification.EXTRA_INFO_TEXT));
                addField(fields, "tickerText", notification.tickerText);
                CharSequence[] lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
                if (lines != null) {
                    for (int i = 0; i < lines.length; i++) {
                        addField(fields, "EXTRA_TEXT_LINES[" + i + "]", lines[i]);
                    }
                }
            }
            diag.put("title", title);
            diag.put("fields", fields);
            if (parsed == null) {
                diag.put("parsed", JSONObject.NULL);
            } else {
                JSONObject result = new JSONObject();
                result.put("direction", parsed.direction);
                result.put("kind", parsed.kind);
                result.put("amountFen", parsed.amountFen);
                result.put("count", parsed.count);
                diag.put("parsed", result);
            }
            diag.put("parseError", parseError == null ? "" : parseError.toString());
            AutoBookDiagnostics.log(this, "WX", diag.toString());
        } catch (Throwable ignored) {
        }
    }

    private static List<String> sortedKeys(Bundle extras) {
        List<String> keys = new ArrayList<>(extras.keySet());
        Collections.sort(keys);
        return keys;
    }

    private static void addField(JSONArray fields, String name, Object raw) {
        if (raw == null) {
            return;
        }
        try {
            JSONObject field = new JSONObject();
            field.put("name", name);
            field.put("type", raw.getClass().getSimpleName());
            field.put("text", AutoBookDiagnostics.oneLine(String.valueOf(raw)));
            fields.put(field);
        } catch (Exception ignored) {
        }
    }

    private static WechatNotificationParser.Parsed parseNotification(Notification notification) {
        Bundle extras = notification.extras;
        if (extras == null) {
            return null;
        }
        String title = text(extras.getCharSequence(Notification.EXTRA_TITLE));
        if (title.isEmpty()) {
            title = text(extras.getCharSequence(Notification.EXTRA_TITLE_BIG));
        }
        if (title.isEmpty()) {
            title = text(extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE));
        }
        if (title.isEmpty()) {
            return null;
        }

        // One notification can put the success wording in EXTRA_TEXT and the paid
        // amount in EXTRA_BIG_TEXT/EXTRA_SUMMARY_TEXT. Parse all text fields as one
        // notification instead of testing each field in isolation.
        String body = combinedText(notification, extras);
        return body.isEmpty() ? null : WechatNotificationParser.parse(title, body);
    }

    private static String text(CharSequence value) {
        return value == null ? "" : value.toString().trim();
    }

    private static String combinedText(Notification notification, Bundle extras) {
        Set<String> values = new LinkedHashSet<>();
        addValue(values, extras.getCharSequence(Notification.EXTRA_TEXT));
        addValue(values, extras.getCharSequence(Notification.EXTRA_BIG_TEXT));
        addValue(values, extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
        addValue(values, extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT));
        addValue(values, extras.getCharSequence(Notification.EXTRA_INFO_TEXT));
        addValue(values, notification.tickerText);
        CharSequence[] lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (lines != null) {
            for (CharSequence line : lines) {
                addValue(values, line);
            }
        }
        StringBuilder builder = new StringBuilder();
        for (String value : values) {
            if (builder.length() > 0) {
                builder.append(' ');
            }
            builder.append(value);
        }
        return builder.toString().trim();
    }

    private static void addValue(Set<String> values, CharSequence value) {
        String text = text(value);
        if (!text.isEmpty()) {
            values.add(text);
        }
    }
}
