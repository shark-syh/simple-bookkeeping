package com.jianzhang.app.autobook;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;

import java.util.HashSet;
import java.util.Set;

@CapacitorPlugin(
        name = "AutoBook",
        permissions = {
                @Permission(alias = "postNotifications", strings = {Manifest.permission.POST_NOTIFICATIONS})
        }
)
public class AutoBookPlugin extends Plugin {
    private static final String POST_NOTIFICATIONS_ALIAS = "postNotifications";
    private static final String ERROR_ACCESS_REQUIRED = "NOTIFICATION_ACCESS_REQUIRED";
    private static final String ERROR_LISTENER_DISCONNECTED = "LISTENER_NOT_CONNECTED";
    private static final String ERROR_NOTIFICATIONS_DENIED = "POST_NOTIFICATIONS_DENIED";
    private static final String ERROR_APP_NOTIFICATIONS_DISABLED = "APP_NOTIFICATIONS_DISABLED";
    private static final String ERROR_CHANNEL_DISABLED = "TEST_CHANNEL_DISABLED";
    private static final String ERROR_SEND_FAILED = "TEST_NOTIFICATION_FAILED";

    @Override
    public void load() {
        Context context = getContext();
        if (context != null) {
            AutoBookDiagnostics.log(context, "PLUGIN", "AutoBook plugin loaded pid=" + android.os.Process.myPid());
            AutoBookDiagnosticsServer.ensureStarted(context);
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context context = getContext();
        boolean granted = isNotificationAccessGranted();
        boolean connected = WechatNotificationListenerService.isConnected();
        if (granted && !connected && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                NotificationListenerService.requestRebind(
                        new ComponentName(getContext(), WechatNotificationListenerService.class));
                AutoBookDiagnostics.log(context, "PLUGIN", "getStatus requested listener rebind");
            } catch (Exception error) {
                AutoBookDiagnostics.logError(context, "PLUGIN", "getStatus requestRebind failed", error);
            }
        }
        int pending = AutoBookStore.getPendingCount(getContext());
        boolean keepAlive = AutoBookKeepAliveService.isRunning();
        JSObject result = new JSObject();
        result.put("supported", true);
        result.put("granted", granted);
        result.put("connected", connected);
        result.put("pending", pending);
        result.put("keepAlive", keepAlive);
        AutoBookDiagnostics.logIfChanged(context, "status",
                granted + "|" + connected + "|" + pending + "|" + keepAlive, "STATUS",
                "granted=" + granted + " connected=" + connected + " pending=" + pending + " keepAlive=" + keepAlive);
        call.resolve(result);
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject result = new JSObject();
        JSONArray events = AutoBookStore.getPending(getContext());
        result.put("events", events);
        call.resolve(result);
    }

    @PluginMethod
    public void ack(PluginCall call) {
        Set<String> ids = new HashSet<>();
        JSArray array = call.getArray("ids");
        if (array != null) {
            for (int i = 0; i < array.length(); i++) {
                String id = array.optString(i, "");
                if (!id.isEmpty()) {
                    ids.add(id);
                }
            }
        }
        AutoBookStore.ack(getContext(), ids);
        call.resolve();
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Context context = getContext();
        try {
            AutoBookDiagnostics.log(context, "PLUGIN", "openSettings notification-listener");
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            AutoBookDiagnostics.logError(context, "PLUGIN", "openSettings failed", e);
            call.reject("无法打开通知使用权设置，请在系统设置中手动开启", e);
        }
    }

    @PluginMethod
    public void setKeepAlive(PluginCall call) {
        Context context = getContext();
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        AutoBookDiagnostics.log(context, "PLUGIN", "setKeepAlive requested enabled=" + enabled
                + " runningBefore=" + AutoBookKeepAliveService.isRunning());
        try {
            if (enabled) {
                AutoBookKeepAliveService.start(context);
            } else {
                AutoBookKeepAliveService.stop(context);
            }
        } catch (RuntimeException error) {
            AutoBookDiagnostics.logError(context, "PLUGIN", "setKeepAlive failed enabled=" + enabled, error);
            call.reject("无法切换后台常驻：" + error.getClass().getSimpleName(), "KEEP_ALIVE_FAILED", error);
            return;
        }
        AutoBookDiagnostics.log(context, "PLUGIN", "setKeepAlive dispatched enabled=" + enabled);
        JSObject result = new JSObject();
        result.put("keepAlive", enabled);
        call.resolve(result);
    }

    /**
     * Starts one opt-in notification loopback test. Reads only the app's own
     * test notification; it never creates or acknowledges a ledger event.
     */
    @PluginMethod
    public void startConnectionTest(PluginCall call) {
        Context context = getContext();
        AutoBookDiagnostics.log(context, "PLUGIN", "startConnectionTest invoked sdk=" + Build.VERSION.SDK_INT
                + " granted=" + isNotificationAccessGranted()
                + " connected=" + WechatNotificationListenerService.isConnected());
        if (!isNotificationAccessGranted()) {
            AutoBookDiagnostics.log(context, "PLUGIN", "startConnectionTest reject " + ERROR_ACCESS_REQUIRED);
            call.reject("尚未开启通知使用权。请先点击“微信支付自动记账”，在系统设置中允许简账使用通知使用权。",
                    ERROR_ACCESS_REQUIRED);
            return;
        }
        if (!WechatNotificationListenerService.isConnected()) {
            requestListenerRebind();
            AutoBookDiagnostics.log(context, "PLUGIN", "startConnectionTest reject " + ERROR_LISTENER_DISCONNECTED);
            call.reject("通知使用权已开启，但监听服务尚未连接。请稍等片刻或重新打开简账后再试。",
                    ERROR_LISTENER_DISCONNECTED);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && getPermissionState(POST_NOTIFICATIONS_ALIAS) != PermissionState.GRANTED) {
            requestPermissionForAlias(POST_NOTIFICATIONS_ALIAS, call, "postNotificationsPermissionCallback");
            return;
        }
        beginConnectionTest(call);
    }

    @PermissionCallback
    private void postNotificationsPermissionCallback(PluginCall call) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && getPermissionState(POST_NOTIFICATIONS_ALIAS) != PermissionState.GRANTED) {
            AutoBookDiagnostics.log(context, "PLUGIN", "postNotifications permission denied");
            call.reject("未获得系统通知权限。请允许简账发送通知后重试；若未弹出授权提示，请到系统设置的通知中允许简账。",
                    ERROR_NOTIFICATIONS_DENIED);
            return;
        }
        AutoBookDiagnostics.log(context, "PLUGIN", "postNotifications permission granted");
        beginConnectionTest(call);
    }

    private void beginConnectionTest(PluginCall call) {
        Context context = getContext();
        AutoBookDiagnostics.log(context, "PLUGIN", "beginConnectionTest accessGranted="
                + isNotificationAccessGranted() + " connected=" + WechatNotificationListenerService.isConnected()
                + " channelBlocked=" + AutoBookConnectionTest.isChannelBlocked(context)
                + " notificationsEnabled=" + NotificationManagerCompat.from(context).areNotificationsEnabled());
        // The permission dialog can stay open for a while, so re-check listener
        // access and connectivity before creating the pending test token.
        if (!isNotificationAccessGranted()) {
            AutoBookDiagnostics.log(context, "PLUGIN", "beginConnectionTest reject " + ERROR_ACCESS_REQUIRED);
            call.reject("尚未开启通知使用权。请先点击“微信支付自动记账”，在系统设置中允许简账使用通知使用权。",
                    ERROR_ACCESS_REQUIRED);
            return;
        }
        if (!WechatNotificationListenerService.isConnected()) {
            requestListenerRebind();
            AutoBookDiagnostics.log(context, "PLUGIN", "beginConnectionTest reject " + ERROR_LISTENER_DISCONNECTED);
            call.reject("通知使用权已开启，但监听服务尚未连接。请稍等片刻或重新打开简账后再试。",
                    ERROR_LISTENER_DISCONNECTED);
            return;
        }
        if (AutoBookConnectionTest.isChannelBlocked(context)) {
            AutoBookDiagnostics.log(context, "PLUGIN", "beginConnectionTest reject " + ERROR_CHANNEL_DISABLED);
            call.reject("简账的“联通测试”通知渠道已被关闭。请在系统通知设置中允许该渠道后重试。",
                    ERROR_CHANNEL_DISABLED);
            return;
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            AutoBookDiagnostics.log(context, "PLUGIN", "beginConnectionTest reject " + ERROR_APP_NOTIFICATIONS_DISABLED);
            call.reject("简账的系统通知已关闭。请先在系统设置中允许简账发送通知，再重试联通测试。",
                    ERROR_APP_NOTIFICATIONS_DISABLED);
            return;
        }
        try {
            String token = AutoBookConnectionTest.startTest(context);
            AutoBookDiagnostics.log(context, "PLUGIN", "startConnectionTest resolved tokenPrefix="
                    + token.substring(0, Math.min(8, token.length())));
            JSObject result = new JSObject();
            result.put("token", token);
            call.resolve(result);
        } catch (Exception e) {
            AutoBookDiagnostics.logError(context, "PLUGIN", "startConnectionTest failed", e);
            call.reject("无法发送测试通知，请检查简账的系统通知权限后重试。", ERROR_SEND_FAILED, e);
        }
    }

    @PluginMethod
    public void getConnectionTestStatus(PluginCall call) {
        String token = call.getString("token", "");
        AutoBookConnectionTest.Status status = AutoBookConnectionTest.getStatus(getContext(), token);
        JSObject result = new JSObject();
        result.put("valid", status.valid);
        result.put("detected", status.detected);
        result.put("elapsedMs", status.elapsedMs);
        call.resolve(result);
    }

    private void requestListenerRebind() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                AutoBookDiagnostics.log(getContext(), "PLUGIN", "requestListenerRebind");
                NotificationListenerService.requestRebind(
                        new ComponentName(getContext(), WechatNotificationListenerService.class));
            } catch (Exception error) {
                AutoBookDiagnostics.logError(getContext(), "PLUGIN", "requestListenerRebind failed", error);
            }
        }
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("report", AutoBookDiagnostics.buildReport(getContext()));
            call.resolve(result);
        } catch (Exception error) {
            AutoBookDiagnostics.logError(getContext(), "PLUGIN", "getDiagnostics failed", error);
            call.reject("无法读取诊断信息", "DIAGNOSTICS_FAILED", error);
        }
    }

    @PluginMethod
    public void logDiagnostic(PluginCall call) {
        String tag = call.getString("tag", "JS");
        if (tag == null || tag.trim().isEmpty()) {
            tag = "JS";
        }
        tag = tag.replaceAll("[^A-Za-z0-9_-]", "_");
        if (tag.length() > 18) {
            tag = tag.substring(0, 18);
        }
        AutoBookDiagnostics.log(getContext(), tag, call.getString("message", ""));
        call.resolve();
    }

    @PluginMethod
    public void startDiagnosticServer(PluginCall call) {
        boolean running = AutoBookDiagnosticsServer.ensureStarted(getContext());
        JSObject result = new JSObject();
        result.put("running", running);
        result.put("port", AutoBookDiagnosticsServer.PORT);
        call.resolve(result);
    }

    @PluginMethod
    public void clearDiagnostics(PluginCall call) {
        AutoBookDiagnostics.clear(getContext());
        AutoBookDiagnostics.log(getContext(), "PLUGIN", "diagnostic log cleared");
        call.resolve();
    }

    private boolean isNotificationAccessGranted() {
        try {
            return NotificationManagerCompat.getEnabledListenerPackages(getContext())
                    .contains(getContext().getPackageName());
        } catch (Exception e) {
            return false;
        }
    }
}
