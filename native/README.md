# Android 微信支付自动记账原生插件

本目录保存 Capacitor Android 工程中新增的原生源码，构建时复制到 Android 工程的
同名路径。网页端通过本地 Capacitor 插件 `AutoBook` 调用。

## 文件

- `WechatNotificationParser.java`：解析微信支付/微信收款助手通知，支持付款、红包、收款和退款等通知模板，以及标题、正文或聚合通知合并后的完整文本；金额转换为整数分。
- `WechatNotificationListenerService.java`：系统通知监听服务，只接收包名 `com.tencent.mm`，保留可能只在分组汇总中出现的完整正文。
- `AutoBookStore.java`：SharedPreferences 持久事件队列和去重表。同一通知键按去掉条数后的正文指纹去重 10 分钟，2 秒内不同通知键的同收支同额通知只保留首笔；网页确认入账后才删除事件，未确认事件不会因队列长度被丢弃。
- `AutoBookPlugin.java`：`getStatus` / `getPending` / `ack` / `openSettings` / `setKeepAlive`。
- `AutoBookKeepAliveService.java`：可选前台保活服务。
- `res/drawable/ic_stat_jianzhang.xml`：前台服务通知图标。
- `app/src/test/.../WechatNotificationParserTest.java`：解析规则 JVM 单测，共 14 项。

## Android 工程接入

1. 将 `app/src/main/java/com/jianzhang/app/autobook` 复制到 Android 工程对应目录。
2. 将 `app/src/main/res/drawable/ic_stat_jianzhang.xml` 复制到 `res/drawable`。
3. 在 `AndroidManifest.xml` 中加入：

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

<service
    android:name=".autobook.WechatNotificationListenerService"
    android:label="简账微信支付自动记账"
    android:exported="true"
    android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
    <intent-filter>
        <action android:name="android.service.notification.NotificationListenerService" />
    </intent-filter>
</service>

<service
    android:name=".autobook.AutoBookKeepAliveService"
    android:label="简账后台记账"
    android:exported="false"
    android:foregroundServiceType="specialUse">
    <property
        android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
        android:value="wechat_payment_notification_monitor" />
</service>
```

4. 在 `MainActivity.java` 的 `onCreate` 中，在 `super.onCreate(savedInstanceState)` 之前
   加入 `registerPlugin(AutoBookPlugin.class);` 并 import
   `com.jianzhang.app.autobook.AutoBookPlugin`。
5. 若工程使用 Capacitor 7 的 `BridgeActivity`，同步网页资源后重新构建 APK 即可。

## P60 / HarmonyOS 4.2 设置

1. 打开简账设置，点“微信支付自动记账”，在系统“通知使用权”列表中开启简账。
2. 建议打开“后台常驻运行”（会显示一条低优先级常驻通知）。
3. 在系统“设置 → 应用和服务 → 应用启动管理”中关闭简账的自动管理，允许自启动、
   关联启动和后台活动；并在电池优化中允许简账不优化。
4. 确认微信支付/微信收款助手的通知没有被隐藏或静默；Android 15 的敏感通知隐藏、
   部分 ROM 的折叠通知或省略金额会让监听服务拿不到金额文本。折叠后的汇总通知如果
   仍向监听服务提供完整正文，简账会读取它，并与 2 秒内到达的同额明细做跨通知去重。

## 已知限制

- 只能看到通知栏里的微信支付/收款通知。普通聊天、聊天里的领取红包、提现、理财和营销通知不记录；自己发出的红包或带明确成功提示的转出若由可信服务通知提供金额，会记为支出。转入只在出现明确的收款或退款模板时才记为收入。
- 微信支付通知通常没有商户/分类信息，自动支出暂归入“其他”；可在账单中确认。
- 去重覆盖同一通知重复更新和同一收支、同一金额通知在 2 秒内跨通知键到达的情况。若系统延迟超过 2 秒才分别投递两个不同通知键，或一条通知同时包含多笔同额明细，仍可能漏记或去重；不同金额的连续付款不会被合并。
- 金额以分存储，界面按一位小数展示，避免先舍入再累计造成偏差。
- 不读取聊天内容，不尝试无障碍、Root 或微信数据库方案。
