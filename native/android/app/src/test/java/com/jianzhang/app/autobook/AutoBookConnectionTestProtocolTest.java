package com.jianzhang.app.autobook;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AutoBookConnectionTestProtocolTest {
    private static final String APP = "com.jianzhang.app";
    private static final String TOKEN = "7c930e22-6e1b-49e5-9af2-2f2c7e5d8e5e";

    @Test
    public void acceptsOwnNotificationWithCurrentTokenShape() {
        assertTrue(AutoBookConnectionTestProtocol.isOwnTestNotification(
                APP, APP, AutoBookConnectionTestProtocol.NOTIFICATION_ID, TOKEN));
    }

    @Test
    public void rejectsAnotherAppsNotificationEvenWithSameIdAndToken() {
        assertFalse(AutoBookConnectionTestProtocol.isOwnTestNotification(
                APP, "com.tencent.mm", AutoBookConnectionTestProtocol.NOTIFICATION_ID, TOKEN));
    }

    @Test
    public void rejectsAnotherNotificationIdFromOwnApp() {
        assertFalse(AutoBookConnectionTestProtocol.isOwnTestNotification(
                APP, APP, AutoBookConnectionTestProtocol.NOTIFICATION_ID + 1, TOKEN));
    }

    @Test
    public void rejectsMissingOrBlankOrOversizedToken() {
        int id = AutoBookConnectionTestProtocol.NOTIFICATION_ID;
        assertFalse(AutoBookConnectionTestProtocol.isOwnTestNotification(APP, APP, id, null));
        assertFalse(AutoBookConnectionTestProtocol.isOwnTestNotification(APP, APP, id, ""));
        StringBuilder oversized = new StringBuilder();
        for (int i = 0; i <= AutoBookConnectionTestProtocol.MAX_TOKEN_LENGTH; i++) {
            oversized.append('a');
        }
        assertFalse(AutoBookConnectionTestProtocol.isOwnTestNotification(APP, APP, id, oversized.toString()));
    }

    @Test
    public void acceptsDetectionImmediatelyThroughUpperWindowBoundary() {
        assertTrue(AutoBookConnectionTestProtocol.isWithinPendingWindow(1000L, 1000L));
        assertTrue(AutoBookConnectionTestProtocol.isWithinPendingWindow(
                1000L, 1000L + AutoBookConnectionTestProtocol.PENDING_VALID_MS));
    }

    @Test
    public void rejectsExpiredOrNonPositiveOrReversedWindow() {
        assertFalse(AutoBookConnectionTestProtocol.isWithinPendingWindow(
                1000L, 1001L + AutoBookConnectionTestProtocol.PENDING_VALID_MS));
        assertFalse(AutoBookConnectionTestProtocol.isWithinPendingWindow(0L, 1000L));
        assertFalse(AutoBookConnectionTestProtocol.isWithinPendingWindow(2000L, 1000L));
    }
}
