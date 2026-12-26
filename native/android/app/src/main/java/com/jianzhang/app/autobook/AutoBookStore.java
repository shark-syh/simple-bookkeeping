package com.jianzhang.app.autobook;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;

/**
 * Durable bridge between the notification listener service and the WebView.
 * The WebView polls {@link #getPending(Context)} and acknowledges events only
 * after they have been saved into the ledger.
 */
final class AutoBookStore {
    private static final String PREFS = "jianzhang_autobook";
    private static final String KEY_PENDING = "pending_events";
    private static final String KEY_SEEN = "seen_notifications";
    private static final String KEY_BURST = "recent_notification_bursts";
    // Content dedupe protects against re-posts/edits of the same notification.
    // Keep it short enough that a genuinely new, identical purchase later is
    // still accepted; the notification's post time separates those purchases.
    private static final long SEEN_TTL_MS = 10L * 60L * 1000L;
    // WeChat can deliver the child notification and the group summary for the
    // same payment within a very short window. They use different keys and may
    // carry different text, so content dedupe alone cannot catch both.
    private static final long BURST_TTL_MS = 2L * 1000L;
    private static final Object LOCK = new Object();

    private AutoBookStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean recordIfNew(Context context, String key, WechatNotificationParser.Parsed parsed, long postedAt) {
        if (key == null || key.isEmpty() || parsed == null) {
            return false;
        }
        synchronized (LOCK) {
            SharedPreferences preferences = prefs(context);
            long now = System.currentTimeMillis();
            JSONObject seen = readObject(preferences.getString(KEY_SEEN, "{}"));
            pruneSeen(seen, now);
            JSONObject bursts = readObject(preferences.getString(KEY_BURST, "{}"));
            pruneBursts(bursts, now);

            String fingerprint = contentFingerprint(key, parsed);
            String id = eventId(fingerprint, postedAt);
            String burstKey = parsed.direction + "|" + parsed.kind + "|" + parsed.amountFen;
            AutoBookDiagnostics.log(context, "STORE", "recordIfNew key=" + key
                    + " direction=" + parsed.direction + " kind=" + parsed.kind
                    + " amountFen=" + parsed.amountFen + " count=" + parsed.count
                    + " postedAt=" + postedAt + " pending=" + getPendingCount(context));
            if (seen.has(fingerprint)) {
                // Same notification key and same normalized content, even if
                // WeChat re-posted it with a new post time or rerendered its
                // "[N条]" prefix. This is not a new transaction.
                AutoBookDiagnostics.log(context, "STORE", "drop seenDuplicate amountFen="
                        + parsed.amountFen + " eventIdPrefix=" + id.substring(0, Math.min(12, id.length())));
                return false;
            }

            try {
                if (bursts.has(burstKey)) {
                    // Remember this representation as well: a later update of the
                    // summary must not turn into a second ledger entry after the
                    // two-second burst window has passed.
                    seen.put(fingerprint, new JSONObject().put("seenAt", now));
                    boolean remembered = preferences.edit()
                            .putString(KEY_SEEN, seen.toString())
                            .putString(KEY_BURST, bursts.toString())
                            .commit();
                    AutoBookDiagnostics.log(context, "STORE", "drop burstDuplicate burstKey=" + burstKey
                            + " remembered=" + remembered + " pending=" + getPendingCount(context));
                    return false;
                }

                JSONArray pending = readArray(preferences.getString(KEY_PENDING, "[]"));
                JSONObject event = new JSONObject();
                event.put("eventId", id);
                event.put("direction", parsed.direction);
                event.put("kind", parsed.kind);
                event.put("amountFen", parsed.amountFen);
                event.put("count", parsed.count);
                event.put("timestamp", postedAt);
                event.put("source", "wechat-notification");
                pending.put(event);

                JSONObject entry = new JSONObject();
                entry.put("seenAt", now);
                seen.put(fingerprint, entry);
                bursts.put(burstKey, now);

                // Never evict an unacknowledged event. A burst is tiny and the
                // WebView drains it every few seconds; silently dropping old
                // events here would lose real payments while seen marks stayed.
                boolean saved = preferences.edit()
                        .putString(KEY_PENDING, pending.toString())
                        .putString(KEY_SEEN, seen.toString())
                        .putString(KEY_BURST, bursts.toString())
                        .commit();
                AutoBookDiagnostics.log(context, "STORE", "accepted saved=" + saved
                        + " pendingAfter=" + pending.length()
                        + " amountFen=" + parsed.amountFen + " eventIdPrefix="
                        + id.substring(0, Math.min(12, id.length())));
                return saved;
            } catch (JSONException e) {
                AutoBookDiagnostics.logError(context, "STORE", "recordIfNew json failed", e);
                return false;
            }
        }
    }

    static JSONArray getPending(Context context) {
        synchronized (LOCK) {
            return readArray(prefs(context).getString(KEY_PENDING, "[]"));
        }
    }

    static int getPendingCount(Context context) {
        return getPending(context).length();
    }

    static void ack(Context context, Set<String> ids) {
        if (ids == null || ids.isEmpty()) {
            return;
        }
        synchronized (LOCK) {
            JSONArray pending = getPending(context);
            JSONArray remaining = new JSONArray();
            Set<String> removed = new HashSet<>();
            for (int i = 0; i < pending.length(); i++) {
                JSONObject event = pending.optJSONObject(i);
                String id = event == null ? null : event.optString("eventId", "");
                if (ids.contains(id)) {
                    removed.add(id);
                } else {
                    remaining.put(event);
                }
            }
            if (!removed.isEmpty()) {
                prefs(context).edit().putString(KEY_PENDING, remaining.toString()).apply();
            }
            AutoBookDiagnostics.log(context, "STORE", "ack requested=" + ids.size()
                    + " removed=" + removed.size() + " pendingAfter=" + remaining.length());
        }
    }

    static void pruneSeen(Context context, long now) {
        synchronized (LOCK) {
            SharedPreferences preferences = prefs(context);
            JSONObject seen = readObject(preferences.getString(KEY_SEEN, "{}"));
            if (pruneSeen(seen, now)) {
                preferences.edit().putString(KEY_SEEN, seen.toString()).apply();
            }
        }
    }

    private static boolean pruneSeen(JSONObject seen, long now) {
        boolean changed = false;
        JSONArray names = seen.names();
        if (names == null) {
            return false;
        }
        for (int i = 0; i < names.length(); i++) {
            String key = names.optString(i, "");
            JSONObject entry = seen.optJSONObject(key);
            long seenAt = entry == null ? 0 : entry.optLong("seenAt", 0);
            // Entries written by older app versions used the status-bar key as
            // the map key and a "postedAt" field. They cannot be compared with
            // the new content ids, so expire them immediately.
            if (seenAt <= 0 || now - seenAt > SEEN_TTL_MS) {
                seen.remove(key);
                changed = true;
            }
        }
        return changed;
    }

    private static boolean pruneBursts(JSONObject bursts, long now) {
        boolean changed = false;
        JSONArray names = bursts.names();
        if (names == null) {
            return false;
        }
        for (int i = 0; i < names.length(); i++) {
            String key = names.optString(i, "");
            long seenAt = bursts.optLong(key, 0);
            if (seenAt <= 0 || now - seenAt > BURST_TTL_MS) {
                bursts.remove(key);
                changed = true;
            }
        }
        return changed;
    }

    private static String contentFingerprint(String key, WechatNotificationParser.Parsed parsed) {
        String basis = key + "|" + parsed.direction + "|" + parsed.kind
                + "|" + parsed.amountFen + "|" + parsed.contentSignature;
        return sha256(basis, key + "-" + parsed.amountFen);
    }

    private static String eventId(String fingerprint, long postedAt) {
        // A different post time means a separate later payment, even when its
        // text and amount are identical. Re-posts/edits of the same logical
        // notification are caught by contentFingerprint before we get here.
        return sha256(fingerprint + "|" + postedAt, fingerprint + "-" + postedAt);
    }

    private static String sha256(String basis, String fallback) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest(basis.getBytes(StandardCharsets.UTF_8));
            char[] hex = "0123456789abcdef".toCharArray();
            char[] out = new char[bytes.length * 2];
            for (int i = 0; i < bytes.length; i++) {
                int value = bytes[i] & 0xFF;
                out[i * 2] = hex[value >>> 4];
                out[i * 2 + 1] = hex[value & 0x0F];
            }
            return new String(out);
        } catch (Exception e) {
            return fallback;
        }
    }

    private static JSONObject readObject(String json) {
        try {
            return new JSONObject(json);
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private static JSONArray readArray(String json) {
        try {
            return new JSONArray(json);
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
}
