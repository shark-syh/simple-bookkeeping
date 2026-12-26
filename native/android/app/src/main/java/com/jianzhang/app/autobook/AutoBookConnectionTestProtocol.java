package com.jianzhang.app.autobook;

/**
 * Pure validation rules for the notification-loopback diagnostic.
 *
 * A test notification must be posted by this app, use the dedicated ID and
 * carry the random token of the currently pending test. Keeping these rules
 * independent from Android lets the JVM tests pin down the security boundary.
 */
final class AutoBookConnectionTestProtocol {
    static final int NOTIFICATION_ID = 0x4a5b;
    static final long PENDING_VALID_MS = 60L * 1000L;
    static final int MAX_TOKEN_LENGTH = 128;

    private AutoBookConnectionTestProtocol() {}

    static boolean isOwnTestNotification(
            String appPackage,
            String notificationPackage,
            int notificationId,
            String token) {
        return appPackage != null
                && appPackage.equals(notificationPackage)
                && notificationId == NOTIFICATION_ID
                && token != null
                && !token.isEmpty()
                && token.length() <= MAX_TOKEN_LENGTH;
    }

    static boolean isWithinPendingWindow(long postedAt, long observedAt) {
        return postedAt > 0 && observedAt >= postedAt && observedAt - postedAt <= PENDING_VALID_MS;
    }
}
