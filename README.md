# 简账 · 每月收支

一个纯前端的个人记账 PWA：零依赖、无构建步骤，账单数据保存在浏览器 localStorage 中。

## 功能

- 支出 / 收入记账，四个支出分类（餐饮、购物、交通、娱乐），支持日期与备注
- 月度总览：当月支出、收入、结余，与上月对比
- 近六个月收支趋势图（可点击跳转到对应月份）
- 账单明细：按月分组，支持分类 / 收入筛选
- 删除账单（Toast 内撤销）、导出 CSV（带 BOM，Excel 直接打开）
- 数据安全：IndexedDB 自动镜像、JSON 完整备份导出 / 导入恢复
- 清除示例账单、删除全部账单
- PWA：Service Worker 离线可用，可安装到主屏幕
- 响应式布局：手机端底部导航 + 记一笔按钮，桌面端顶部标签页 + 双栏总览

## 截图

桌面端：

![桌面端总览](.test/shots/desktop-overview.png)

手机端：

<img src=".test/shots/mobile-overview.png" width="320" alt="手机端总览" />

## 运行

无需构建，用任意静态服务器打开即可，例如：

```
npx serve .
```

或使用仓库自带的测试服务器：

```
node .test/server.mjs <网站根目录> <端口>
# 例：node .test/server.mjs . 8765
```

## 端到端测试

`.test/cdp-test.mjs` 通过 Chrome DevTools Protocol 驱动真实 Chrome 做端到端验证（73 项检查：记账、筛选、删除撤销、趋势图、CSV 导出、备份导入导出、数据镜像自动恢复、清空、PWA 离线、响应式布局与截图等）。

前提：本地已有一个开启远程调试端口的 Chrome：

```
chrome.exe --headless=new --remote-debugging-port=9223 --remote-allow-origins=* --user-data-dir=<临时目录> about:blank
```

然后运行：

```
node .test/cdp-test.mjs 9223 http://localhost:8765/
```

全部通过时输出 `73/73 checks passed` 并返回退出码 0；截图保存在 `.test/shots/`。

## 数据说明

- 账单存储键：`jianzhang-ledger-v1`（localStorage）
- 首次打开自动写入 6 个月示例账单，可在「数据与设置」中一键清除
- 数据镜像键：`ledger-mirror`（IndexedDB 数据库 `jianzhang-backup`），每次保存自动同步；localStorage 被清空时自动恢复

## 安卓 APK 构建

仓库根目录附带了构建好的安装包 `简账-v1.1.1.apk`，可直接安装（Android 6.0+）。

如需自行构建，项目用 [Capacitor 7](https://capacitorjs.com/) 将网页封装为安卓应用（工程放在**纯 ASCII 路径**下，避免 AGP 对非 ASCII 路径报错）。构建环境：

- JDK 21
- Android SDK 35（platforms;android-35 / build-tools;35.0.0 / platform-tools）
- Gradle 8.11.1

步骤：

```
# 1. 将仓库中的 Web 文件复制到 Capacitor 工程的 www/ 目录
# 2. 同步到安卓工程
pnpm exec cap sync android
# 3. 构建签名 release 包（需自备 keystore，配置见 android/app/build.gradle）
cd android
gradle.bat assembleRelease --no-daemon
```

产物：`android/app/build/outputs/apk/release/app-release.apk`。

## 许可证

- 本项目代码：[MIT](LICENSE)
- 图标库 [Lucide](https://lucide.dev/)：[ISC](lucide-LICENSE.txt)
