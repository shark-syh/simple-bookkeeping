# 简账 2.0 · 每月收支

一个纯前端的个人记账 PWA。项目使用原生 HTML、CSS 和 JavaScript，无依赖、无构建步骤，账单保存在浏览器 localStorage，并自动镜像到 IndexedDB。

## 功能

- 支出与收入记账，包含餐饮、购物、交通和娱乐四个支出分类
- 首页突出本月支出、收入、结余，并提供记支出和记收入快捷入口
- 自带数字键盘的记账面板，支持日期和备注
- 近六个月收支趋势，可点按月份切换
- 账单明细按日分组，支持分类和收入筛选、左滑删除与撤销
- CSV 导出和 JSON 完整备份导入、导出
- IndexedDB 自动镜像恢复、清除示例账单、删除全部账单
- PWA 离线使用和安装到主屏幕
- 移动端底部导航，桌面端顶部标签与双栏总览

## 截图

桌面端总览：

![桌面端总览](.test/shots/desktop-overview.png)

手机端：

<table>
  <thead>
    <tr><th align="center">总览</th><th align="center">记账面板</th></tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><a href=".test/shots/p60-overview.png"><img src=".test/shots/p60-overview.png" width="160" alt="手机端总览"></a></td>
      <td align="center"><a href=".test/shots/p60-entry-sheet.png"><img src=".test/shots/p60-entry-sheet.png" width="160" alt="手机端记账面板"></a></td>
    </tr>
  </tbody>
</table>

## 运行

无需构建，可用任意静态服务器运行，例如：

```
npx serve .
```

仓库自带测试服务器：

```
node .test/server.mjs . 8765
```

## 端到端检查

`.test/cdp-test.mjs` 使用 Chrome DevTools Protocol 驱动 Chrome，覆盖记账、数字键盘、快捷入口、筛选、删除撤销、趋势图、导出与导入、存储恢复、Service Worker、响应式布局和 406×915、360×800 手机视口，共 86 项检查。

先启动本地服务器，再打开启用远程调试的 Chrome：

```
chrome.exe --headless=new --remote-debugging-port=9223 --remote-allow-origins=* --user-data-dir=<临时目录> about:blank
```

然后运行：

```
node .test/cdp-test.mjs 9223 http://localhost:8765/
```

通过时显示 `86/86 checks passed`。截图保存在 `.test/shots/`。

## 数据兼容

- localStorage 键保持为 `jianzhang-ledger-v1`
- IndexedDB 数据库为 `jianzhang-backup`，对象仓库 `kv`，记录键 `ledger-mirror`
- 首次打开写入 66 条示例账单，可在设置中清除
- JSON 备份信封版本保持为 2
- 页面保留 `window.__jianzhang` 测试 API

## 安卓安装包

[下载简账 2.0 Android APK](简账-v2.0.0.apk)，支持 Android 6.0 及以上版本。包名为 `com.jianzhang.app`，版本代码为 4。安装包使用与 v1.1.1 相同的签名，可直接覆盖升级并保留应用数据。

APK 由 Capacitor 7 工程构建，使用 JDK 21、Android SDK 35 和 Gradle 8.11.1。仓库只包含网页源码与发布 APK，没有纳入 Android 工程和私有签名密钥。自行构建时需要准备 Capacitor Android 工程与对应的发布密钥。

## 许可证

- 项目代码：[MIT](LICENSE)
- Lucide 图标：[ISC](lucide-LICENSE.txt)
