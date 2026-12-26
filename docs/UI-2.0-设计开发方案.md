# 简账 2.0 · UI 重构设计与开发方案

> 文档状态：待开发  
> 版本：2.0.0  
> 目标设备：华为 P60（CSS 视口约 406×915，兼容 360–430 宽）  
> 技术栈：原生 HTML / CSS / JavaScript，零依赖 PWA，Capacitor 打包 Android APK  
> 数据兼容：存储键、备份格式、示例账单数量均保持不变

---

## 0. 一页摘要

这次重构只改「表现层」和「交互层」，不改数据层。核心变化：

1. **首页以支出为主角**：大金额主卡 + 本月收入/结余 + 「记支出 / 记收入」快捷入口。
2. **记账面板自带数字键盘**：不弹系统键盘，金额、分类、日期、备注一屏完成，保存键固定在底部。
3. **分类改成 2×2 卡片**：图标、金额、占比、笔数、进度条，点击直接进入对应分类明细。
4. **趋势图改为平滑曲线 + 面积渐变**：保留 6 个月、点按月跳转、描线与圆点入场动画。
5. **动效统一**：页面切换、月份切换、面板滑入、键盘按压、进度条、图表描线、左滑删除，全部只用 `transform/opacity`，适配 120Hz。
6. **P60 安全区与单手操作**：顶部避开居中挖孔，底部避开手势条，主操作落在拇指热区。
7. **保留全部数据能力与测试契约**：localStorage、IndexedDB 镜像、JSON 备份、CSV、撤销删除、PWA 离线都不变。

验收底线：现有 73 项 CDP 端到端检查全部通过，新增检查覆盖数字键盘、快捷入口、左滑删除、P60 视口。

---

## 1. 背景与目标

### 1.1 现状问题

- 首页信息层级偏平：月份标题、支出、收入、结余、分类、趋势、最近账单都以相近的字号和间距排列，支出金额不够突出。
- 记账面板使用系统数字键盘：在 P60 上键盘会占掉约半屏，分类和保存键容易被顶出视野。
- 三个 CSS 文件存在跨文件覆盖：`styles.css` 定义移动端，`overview.css` 在其后重新定义桌面端并再次覆盖移动端断点，`trend.css` 又单独处理图表断点。修改一个组件需要同时看三处。
- 面板通过替换 `#entry-form.innerHTML` 在「记账 / 设置 / 导出」之间切换，表单节点被反复销毁重建，状态容易丢失，也不利于做过渡动画。
- 删除按钮常驻在每一行末尾，视觉噪音大；移动端缺少更自然的删除手势。
- 动效零散：只有页面淡入、进度条放大和图表描线，缺少统一的缓动与节奏。

### 1.2 目标

- 一屏之内让用户看懂：本月花了多少、钱花在哪、最近记了什么。
- 记账路径尽量短：打开面板 → 点数字 → 点分类 → 保存，单手可完成。
- 视觉清爽、克制、有质感，但不牺牲信息密度。
- 动效顺滑、有意义，不为了动而动；低端设备与 `prefers-reduced-motion` 下自动降级。
- 代码结构更清晰：一个组件只在一个 CSS 文件里定义；HTML 面板静态化；JS 渲染函数职责单一。
- 保持零依赖、无构建步骤、PWA 离线可用。

### 1.3 非目标（本次不做）

- 深色模式 / 主题切换（令牌结构预留扩展位）。
- 预算、周期账单、账户体系、编辑已有账单、云同步、多用户。
- 自定义确认弹窗（继续使用原生 `window.confirm`，避免破坏导入 API 的同步返回语义）。
- 桌面端信息架构重做（保留顶部标签 + 双栏，只做视觉升级）。

---

## 2. 现状代码地图

### 2.1 文件职责

| 文件 | 现状职责 | 2.0 处理方式 |
| --- | --- | --- |
| `index.html` | 应用外壳、顶部栏、月份行、`#screen`、底部导航、记账面板、Toast | 重写外壳与面板结构，保留关键 ID/类名 |
| `app.js` | 全部数据逻辑 + 全部视图渲染（模板字符串） | 数据层原样保留，展示层重构 |
| `styles.css` | 令牌、重置、移动端基础样式、面板、Toast、560px 断点 | 重写为设计系统 + 外壳 + 面板 + 通用动效 |
| `overview.css` | 桌面端双栏布局、顶部栏、移动端覆盖 | 重写为首页/明细组件 + 桌面双栏 |
| `trend.css` | 趋势图布局与动画 | 重写趋势卡与 SVG 曲线 |
| `sw.js` | PWA 缓存（`jianzhang-v4`） | 缓存名升到 `jianzhang-v5`，资产清单基本不变 |
| `manifest.webmanifest` | PWA 清单 | 更新主题色/背景色 |
| `.test/cdp-test.mjs` | 73 项 CDP 端到端检查 | 保留行为检查，更新 1 处选择器，新增 8–10 项 |
| `README.md` | 功能与构建说明 | 更新为 2.0 |
| `icon.svg` | 应用图标 | 保留，圆角/绿色可微调 |
| `lucide-LICENSE.txt` | Lucide 图标许可 | 保留 |

### 2.2 `app.js` 关键函数

数据层（**不要改行为**）：

- `makeSampleLedger()`：生成 6 个月 × 11 条 = 66 条示例账单，`sampleVersion: 3`。
- `loadLedger()` / `saveLedger()`：localStorage 键 `jianzhang-ledger-v1`；保存失败 Toast「无法保存账单，请检查浏览器的存储空间」。
- `restoreMirrorIfNeeded()` / `mirrorLedger()`：IndexedDB 数据库 `jianzhang-backup`，键 `ledger-mirror`。
- `buildBackup()` / `parseBackup()`：备份信封 `{ app:"jianzhang", format:"backup", version:2, exportedAt, count, records }`。
- `exportCsv()` / `openTextView()` / `openImport()` / `runImport()`。
- `window.__jianzhang`：测试 API（`buildBackupText`、`importBackupText`、`parseBackupText`、`mirrorCount`、`storageUsage`）。

展示层（可重构）：

- `render()` / `renderOverview()` / `renderTransactions()` / `renderChart()` / `transactionMarkup()` / `categoriesSummary()`。
- `openSheet()` / `closeSheet()` / `openEntrySheet()` / `setEntryType()` / `addRecord()` / `deleteRecord()` / `showToast()`。
- `openSettings()` / `resetEntryForm()` / `bindEntryForm()` / `defaultEntryDate()`。
- 月份状态：`monthDate`；标签状态：`activeTab`；筛选：`activeFilter`；类型：`activeType`；分类：`selectedCategory`。

### 2.3 必须保持的数据契约

- localStorage 键：`jianzhang-ledger-v1`。
- IndexedDB：数据库 `jianzhang-backup`，对象仓库 `kv`，键 `ledger-mirror`。
- 账单记录结构：

```js
{
  id: string,
  type: "expense" | "income",
  amount: number,          // 两位小数
  category: string,        // 收入固定为 ""
  date: "YYYY-MM-DD",
  note: string,
  createdAt: string,       // ISO
  sample?: true,
  sampleVersion?: 3
}
```

- 备份格式版本保持 `version: 2`。
- 示例账单总数保持 **66** 条。
- 示例账单在首次打开时自动写入，可在设置中清除。
- 收入记录的 `category` 必须为 `""`。

### 2.4 必须保持的 DOM 契约（测试依赖）

ID：

`#screen`、`#page-heading`、`#today-label`、`#year-name`、`#month-name`、`#previous-month`、`#next-month`、`#desktop-add`、`#add-button`、`#settings-button`、`#entry-sheet`、`#sheet-title`、`#close-sheet`、`#sheet-backdrop`、`#entry-form`、`#amount-input`、`#date-input`、`#note-input`、`#toast`、`#export-data`、`#export-backup`、`#import-backup`、`#clear-sample`、`#clear-all`。

类名 / 选择器：

`.summary`、`.summary-label`、`.summary-foot`、`.main-amount`、`.comparison`、`.metric-value`、`.section`、`.category-list`、`.category-item`、`.recent-list`、`.transaction-row`、`.transaction-symbol`、`.transaction-name`、`.transaction-note`、`.transaction-amount`、`.delete-button`、`.filter-chip`、`.day-group`、`.empty-state`、`.bottom-nav`、`.nav-item[data-tab]`、`.header-tabs`、`.header-tabs .nav-item[data-tab]`、`.trend-month`、`.trend-point`、`.trend-line`、`.chart-wrap`、`.trend-chart`、`.month-row`、`.type-option[data-type]`、`.category-option[data-category]`、`.settings-copy`、`.export-textarea`、`.demo-flag`。

文本契约：

- Toast 保存成功必须为「账单已保存」。
- 撤销后 Toast 必须为「已恢复账单」。
- 删除 Toast 必须包含「撤销」。
- 空状态 `.summary-foot` 必须包含「还没有支出记录」。
- 设置页 `.settings-copy` 必须包含「已用」。
- 设置面板 `#sheet-title` 必须为「数据与设置」。
- 页面标题 `document.title` 必须为「简账 · 每月收支」。

---

## 3. 设计系统

### 3.1 设计关键词

**轻盈、克制、有呼吸感。** 暖白画布 + 纯白卡片 + 薄荷绿点缀 + 珊瑚色支出。圆角大但不夸张，阴影浅但分层明确，数字大且稳定。

### 3.2 颜色令牌

```css
:root {
  color-scheme: light;

  --canvas: #F5F6F3;
  --surface: #FFFFFF;
  --surface-2: #EFF3F0;

  --ink: #16201D;
  --ink-2: #4E5A56;
  --muted: #8A948F;
  --line: rgba(22, 32, 29, .08);

  --brand: #168B70;
  --brand-deep: #0C5545;
  --brand-soft: #E7F4EE;
  --expense: #E2685A;
  --expense-soft: #FFF0ED;
  --gold: #D5A14C;
  --blue: #5B7FB5;
  --blue-soft: #EDF2FA;
  --amber: #C98A35;
  --amber-soft: #FBF2DF;

  --radius-sm: 12px;
  --radius-md: 16px;
  --radius-lg: 22px;
  --radius-xl: 28px;

  --shadow-1: 0 1px 2px rgba(20, 38, 30, .04),
              0 4px 14px rgba(20, 38, 30, .05);
  --shadow-2: 0 2px 8px rgba(20, 38, 30, .06),
              0 16px 40px rgba(20, 38, 30, .10);

  --ease: cubic-bezier(.22, 1, .36, 1);
  --spring: cubic-bezier(.34, 1.35, .64, 1);
  --dur-fast: 140ms;
  --dur: 240ms;
  --dur-slow: 420ms;

  --safe-top: env(safe-area-inset-top, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
}
```

使用规则：

- 品牌绿只用于「收入 / 选中 / 主操作 / 趋势正数」。
- 珊瑚色只用于「支出 / 删除 / 错误 / 趋势负数」。
- 金色用于结余。
- 分类色：餐饮珊瑚、购物蓝、交通绿、娱乐琥珀。
- 页面底色不要用纯白；卡片用纯白形成层次。
- 所有正文对比度 ≥ 4.5:1；大数字接近纯黑。

### 3.3 字体

```css
font-family: -apple-system, BlinkMacSystemFont, "HarmonyOS Sans SC",
  "SF Pro Display", "Noto Sans SC", "Helvetica Neue", sans-serif;
font-variant-numeric: tabular-nums;
```

| 层级 | 字号 | 字重 | 备注 |
| --- | --- | --- | --- |
| 主金额 | `clamp(36px, 10.5vw, 44px)` | 700 | `letter-spacing: -.02em` |
| 页面标题 | 20px | 680 | 可视觉隐藏，仅保留语义 |
| 区块标题 | 16px | 650 | |
| 卡片金额 | 15px | 650 | tabular-nums |
| 正文 | 14px | 450 | |
| 辅助 | 12px | 450 | |
| 说明 | 11px | 450 | |

### 3.4 间距与尺寸

- 4px 基准网格：4 / 8 / 12 / 16 / 20 / 24 / 32。
- 页面左右内边距：P60 宽度下 20px；≥412px 时 22px；≤360px 时 16px。
- 卡片内边距：18–20px。
- 可点击区域最小 44×44px；底部导航项 47px 高；FAB 56px。
- 卡片间距：12–16px；区块之间 24px。

### 3.5 图标

继续内联 Lucide symbol 雪碧图。现有：

`icon-income`、`icon-bus-front`、`icon-gamepad`、`icon-history`、`icon-shopping-bag`、`icon-utensils`。

新增（从 Lucide 复制路径，保留 `lucide-LICENSE.txt`）：

- `icon-calendar`：日期行
- `icon-trash`：删除
- `icon-note`：备注
- `icon-chevron-left` / `icon-chevron-right`：月份切换
- `icon-settings`：设置（也可继续用内联滑杆图标）
- `icon-check`：保存成功态（可选）

图标统一 `stroke-width: 1.7`，`stroke-linecap: round`，`stroke-linejoin: round`，`fill: none`。

---

## 4. 信息架构与页面

### 4.1 导航模型

- 移动端：底部两枚标签（总览 / 账单）+ 中央「记一笔」FAB；设置入口在顶部栏右侧。
- 桌面端（≥960px）：顶部品牌 + 居中标签（收支总览 / 账单明细）+ 右侧「记一笔」按钮 + 设置；底部导航隐藏。
- 记账面板、设置面板、导出/导入面板均为底部弹层，不占用路由。

### 4.2 P60 移动端线框（406×915）

```
┌──────────────────────────────────┐
│ ◉ 简账       ‹ 2026年12月 ›    ⚙ │
├──────────────────────────────────┤
│ ╭──────────────────────────────╮ │
│ │ ● 本月支出          ↑ 12.3%  │ │
│ │ ￥ 3,248.50                  │ │
│ │ [＋ 记支出]      [＋ 记收入]  │ │
│ │ ──────────────────────────── │ │
│ │ ● 收入 ￥5,200.00            │ │
│ │ ● 结余 ￥1,951.50            │ │
│ ╰──────────────────────────────╯ │
│                                  │
│ 钱花在哪                占比 ›   │
│ ╭────────────╮ ╭────────────╮   │
│ │ 🍜 餐饮      │ │ 🛍 购物      │   │
│ │ ￥1,200.00  │ │ ￥820.00    │   │
│ │ 42% · 8笔   │ │ 29% · 5笔   │   │
│ │ ▓▓▓▓▓░░░    │ │ ▓▓▓░░░░░    │   │
│ ╰────────────╯ ╰────────────╯   │
│ ╭────────────╮ ╭────────────╮   │
│ │ 🚌 交通      │ │ 🎮 娱乐      │   │
│ ╰────────────╯ ╰────────────╯   │
│                                  │
│ 收支趋势              近 6 个月   │
│ ╭──────────────────────────────╮ │
│ │        ╱╲     ╱╲             │ │
│ │   ╱╲ ╱  ╲╱╲ ╱  ╲╱╲          │ │
│ │   9月  10月  11月  12月       │ │
│ ╰──────────────────────────────╯ │
│                                  │
│ 最近账单                 查看全部 ›│
│ ╭──────────────────────────────╮ │
│ │ [🍜] 餐饮   午餐 · 今天  −￥42  │ │
│ │ [🛍] 购物   课程资料 · 12-12 −￥25│ │
│ ╰──────────────────────────────╯ │
├──────────────────────────────────┤
│   总览          (＋)          账单 │
└──────────────────────────────────┘
```

### 4.3 桌面端线框（≥960px）

```
┌────────────────────────────────────────────────────────────┐
│ ◉ 简账   收支总览   账单明细              ＋ 记一笔    ⚙    │
├────────────────────────────────────────────────────────────┤
│  ╭──────────────────────────╮  ╭────────────────────────╮  │
│  │ 本月支出                  │  │ 钱花在哪                │  │
│  │ ￥3,248.50                │  │ [餐饮] [购物]           │  │
│  │ [记支出] [记收入]          │  │ [交通] [娱乐]           │  │
│  │ 收入 / 结余                │  │                        │  │
│  ╰──────────────────────────╯  ╰────────────────────────╯  │
│  ╭──────────────────────────╮  ╭────────────────────────╮  │
│  │ 收支趋势                  │  │ 最近账单                │  │
│  │ 平滑曲线 + 面积            │  │ 最近 5 条               │  │
│  ╰──────────────────────────╯  ╰────────────────────────╯  │
└────────────────────────────────────────────────────────────┘
```

- 最大宽度 1180px，左右 42px。
- 双栏：左列主卡 + 趋势；右列分类 + 最近账单。
- 卡片之间 24px 间距；所有卡片 `--shadow-1`。
- 桌面端保留 `.header-tabs`；`#desktop-add` 显示；`.bottom-nav` 隐藏。

### 4.4 页面状态

- 有数据：主卡显示金额与环比；分类 4 张卡；趋势 6 个点；最近 5 条。
- 本月无记录：主金额为 `￥0.00`，`.summary-foot` 显示「还没有支出记录」；分类显示 0；趋势照常显示历史 6 个月。
- 全部无记录：明细页显示空状态插画 + 「记一笔」按钮。
- 含示例数据：主卡标签旁显示 `.demo-flag`「含示例」；清除示例后消失。
- 收入筛选：金额前缀为 `+`；支出为 `−`。

---

## 5. 组件规格

### 5.1 顶部栏 `.topbar`

结构：

```html
<header class="topbar">
  <div class="masthead">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>
      <strong>简账</strong>
    </div>

    <div class="month-row">
      <button id="previous-month" class="icon-button small" aria-label="上个月">‹</button>
      <span class="month-title">
        <span id="year-name"></span><span id="month-name"></span>
      </span>
      <button id="next-month" class="icon-button small" aria-label="下个月">›</button>
    </div>

    <nav class="header-tabs" aria-label="页面">
      <button class="nav-item selected" data-tab="overview">收支总览</button>
      <button class="nav-item" data-tab="transactions">账单明细</button>
    </nav>

    <div class="top-actions">
      <button id="desktop-add" class="entry-action">＋ 记一笔</button>
      <button id="settings-button" class="icon-button" aria-label="数据与设置">⚙</button>
    </div>
  </div>
</header>
```

- 高度 56px + `--safe-top`；`position: sticky; top: 0; z-index: 3`。
- 初始背景透明；滚动 > 8px 加 `.scrolled`：`background: rgba(251,252,251,.88); backdrop-filter: blur(20px) saturate(150%); border-bottom: 1px solid var(--line)`。
- 月份药丸：`display:flex; align-items:center; gap:2px; background: var(--surface); border:1px solid var(--line); border-radius:999px; padding:3px 6px; box-shadow: var(--shadow-1)`。
- `#previous-month` / `#next-month` 36px 圆形；`next` 到达当前月后 `disabled` 且透明度 `.35`。
- `#year-name` 12px muted；`#month-name` 15px 650。
- 移动端 `.header-tabs`、`#desktop-add` 隐藏；桌面端显示。
- 品牌方块 23×23，`border-radius:7px`，`background: var(--brand-deep)`，三根白色竖条高度 6/10/13，透明度 .7/.85/1。

### 5.2 首页主卡 `.summary`

结构：

```html
<section class="summary" aria-label="月度收支">
  <div class="summary-top">
    <div class="summary-label"><span class="dot"></span>本月支出 <span class="demo-flag">含示例</span></div>
    <span class="delta up">↑ 12.3%</span>
  </div>
  <div class="main-amount">￥3,248.50</div>
  <div class="summary-foot">较上月增加 12.3%</div>

  <div class="quick-actions">
    <button data-add-type="expense">＋ 记支出</button>
    <button data-add-type="income">＋ 记收入</button>
  </div>

  <div class="comparison" aria-label="收入与结余">
    <div class="comparison-cell">
      <div class="metric-label"><span class="dot income-dot"></span>本月收入</div>
      <div class="metric-value">￥5,200.00</div>
    </div>
    <div class="comparison-cell">
      <div class="metric-label"><span class="dot balance-dot"></span>本月结余</div>
      <div class="metric-value">￥1,951.50</div>
    </div>
  </div>
</section>
```

- 主卡：`background: var(--surface); border-radius: var(--radius-xl); border:1px solid var(--line); box-shadow: var(--shadow-1); padding:20px 20px 16px; position:relative; overflow:hidden`。
- 装饰：`::before` 位于右上角，`radial-gradient(circle at 100% 0, rgba(22,139,112,.08), transparent 60%)`，不遮挡文字。
- 主金额：36–44px，700，`line-height:1.08`，tabular-nums。
- 环比徽章：支出下降用 `--brand-soft/--brand`，上升用 `--expense-soft/--expense`；无上月记录显示「上月无记录」。
- `.summary-foot` 保留文案逻辑；空状态必须包含「还没有支出记录」。
- 快捷操作：两个等高 44px 药丸，`flex:1`，支出浅珊瑚底、收入浅绿底；按下 `scale(.97)`。
- `.comparison`：`display:grid; grid-template-columns:1fr 1fr; margin-top:16px; padding-top:14px; border-top:1px solid var(--line);`；两列之间 1px 竖线。
- `.metric-label` 12px muted；`.metric-value` 19px 620；收入用 `--brand`，结余用 `--gold`。
- 保留 `.comparison .metric-value` 的顺序：**第一个收入，第二个结余**（测试依赖）。

### 5.3 分类卡 `.category-list` / `.category-item`

结构（每张卡）：

```html
<button type="button" class="category-item food" data-category-filter="餐饮">
  <span class="category-symbol food"><svg class="category-icon">...</svg></span>
  <span class="category-info">
    <span class="category-topline">
      <span class="category-name">餐饮</span>
      <span class="category-count">42% · 8 笔</span>
    </span>
    <span class="category-value">￥1,200.00</span>
    <span class="category-track"><span class="category-progress" style="width:42%"></span></span>
  </span>
</button>
```

- 网格：`display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px`。
- 卡片：白底、`border-radius: var(--radius-lg)`、1px 发丝线、`box-shadow: var(--shadow-1)`、`padding:14px`、`min-height:112px`。
- 图标块 34×34，`border-radius:11px`，分类浅底 + 分类色。
- 名称 13px 600；占比 11px muted；金额 15px 650。
- 进度条 3px 高，`border-radius:2px`，底色 `--surface-2`；进度 `transform-origin:left; animation: grow 520ms var(--ease) both`。
- 点击：`button.category-item:active { transform: scale(.98); }`；点击后 `activeFilter = 分类` 并切到明细页。
- 4 张卡始终渲染（即使金额为 0），测试依赖数量为 4。
- 桌面上仍为 2×2，不拉成 4 列。

### 5.4 趋势卡 `.trend-chart`

- 白卡，22px 圆角，内边距 18px；标题「收支趋势」+ 右侧「近 6 个月」。
- 图高：移动端 160px；桌面端 190px。
- 布局沿用：左侧 Y 轴 39px，右侧绘图区；底部 25px 月份标签。
- 折线改为平滑 `<path class="trend-line balance" data-points="6" pathLength="1">`；SVG `viewBox="0 0 600 1000"`、`preserveAspectRatio="none"`。
- 面积：`<path class="trend-area" d="... Z" fill="url(#trend-area-gradient)">`，渐变从 `rgba(22,139,112,.18)` 到透明；负值段不做复杂分色，保持整体绿色，圆点保留正负色。
- 圆点：6 个 `.trend-point`，8px，白边 2px，阴影；选中月份放大 1.35 倍并显示竖向浅色导引线。
- 交互：`.trend-month` 按钮，`aria-pressed` 标记当前月，`data-month="YYYY-MM"`；点击切换月份；hover/focus 显示浮层。
- 浮层：白底、1px 发丝线、`--shadow-2`、11px 文本，显示「2026年12月 / 月结余 +￥1,951.50」。
- 动画：描线 700ms；圆点 45ms 级联；`prefers-reduced-motion` 下直接显示。
- **测试兼容**：保留 `.trend-month` 6 个、`.trend-point` 6 个；`data-points="6"` 供更新后的测试检查。

平滑路径算法（Catmull-Rom → 三次贝塞尔）：

```js
function smoothPath(points) {
  if (points.length < 2) return "";
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}
```

### 5.5 最近账单与账单明细

行结构保持：

```html
<div class="transaction-row">
  <div class="transaction-symbol expense">图标</div>
  <div class="transaction-copy">
    <div class="transaction-name">餐饮</div>
    <div class="transaction-note">午餐 · 12-14</div>
  </div>
  <div class="transaction-trailing">
    <div class="transaction-amount expense">−￥42.00</div>
    <button class="delete-button" data-delete="id" aria-label="删除餐饮账单">×</button>
  </div>
</div>
```

- 行高 58px；图标块 36×36，`border-radius:12px`；名称 14px；备注 11px muted。
- 行底部 1px 发丝线，最后一行无。
- 删除交互：
  - 移动端：左滑（Pointer Events）露出右侧 64px 删除区；水平位移阈值 12px，`touch-action: pan-y`；一次只展开一行。
  - 桌面端：hover 或键盘 focus 显示删除按钮。
  - `.delete-button` 始终在 DOM 中（测试直接 `.click()`）；默认 `opacity:0; pointer-events:none`，展开/悬停/focus 时显示。
- 最近账单固定 5 条；`data-show-transactions` 跳转明细。
- 明细页：
  - 顶部摘要：`12月 · 12 笔`，下方一行支出/收入合计。
  - 筛选 chips：6 个，横向滚动，不换行；`gap:7px`；高 34px；选中深墨底白字，未选中白底发丝线。
  - 日期分组标题 sticky：`今天 / 昨天 / 12月12日 周五` + 当日支出/收入合计。
  - 空状态：`.empty-state` + `button[data-add]`。

### 5.6 底部导航 `.bottom-nav`

- 固定底部，`height: calc(64px + var(--safe-bottom))`，`padding-bottom: var(--safe-bottom)`。
- `background: rgba(250,252,251,.9); backdrop-filter: blur(22px) saturate(150%); border-top: 1px solid var(--line)`。
- 三列：总览 / FAB / 账单。
- `.nav-item`：47px 高，图标 22px + 10px 标签；选中 `--brand` 600，未选中 `#9AA39F`；选中图标上浮 1px，底部 3px 圆点。
- FAB：56px，`margin-top:-18px`，`background: linear-gradient(145deg,#1A9B7C,#0F7359)`，`box-shadow: 0 8px 20px rgba(22,139,112,.28)`；白边 4px 与页面底色融合；按下 `scale(.9)`。
- 面板打开时给 `body` 加 `.sheet-open`，FAB 旋转 45°。
- 桌面端 `display:none`。

### 5.7 记账面板

结构：

```html
<section id="entry-sheet" class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" hidden>
  <div class="sheet-grab" id="sheet-grab"><span></span></div>

  <div class="sheet-heading">
    <h2 id="sheet-title">记一笔</h2>
    <button id="close-sheet" class="icon-button small" aria-label="关闭">✕</button>
  </div>

  <div class="sheet-body">
    <form id="entry-form" novalidate>
      <div class="entry-scroll">
        <div class="type-switch" role="group" aria-label="账单类型">
          <span class="type-thumb" aria-hidden="true"></span>
          <button type="button" class="type-option active expense" data-type="expense">支出</button>
          <button type="button" class="type-option income" data-type="income">收入</button>
        </div>

        <label class="amount-field">
          <span class="currency">￥</span>
          <input id="amount-input" name="amount" type="text" inputmode="none" readonly
                 placeholder="0.00" aria-label="金额" autocomplete="off" />
        </label>

        <fieldset class="category-field">
          <legend>分类</legend>
          <div id="category-options" class="category-options"></div>
        </fieldset>

        <label class="form-row">
          <span class="form-icon">日历图标</span>
          <span>日期</span>
          <input id="date-input" name="date" type="date" required />
        </label>

        <label class="form-row">
          <span class="form-icon">备注图标</span>
          <span>备注</span>
          <input id="note-input" name="note" type="text" maxlength="40" placeholder="添加备注" />
        </label>
      </div>

      <div class="keypad" role="group" aria-label="数字键盘">
        <button type="button" data-key="1">1</button>
        <button type="button" data-key="2">2</button>
        <button type="button" data-key="3">3</button>
        <button type="button" data-key="4">4</button>
        <button type="button" data-key="5">5</button>
        <button type="button" data-key="6">6</button>
        <button type="button" data-key="7">7</button>
        <button type="button" data-key="8">8</button>
        <button type="button" data-key="9">9</button>
        <button type="button" data-key=".">.</button>
        <button type="button" data-key="0">0</button>
        <button type="button" data-key="back" aria-label="退格">⌫</button>
      </div>

      <button class="save-button" type="submit">保存账单</button>
    </form>

    <div id="settings-panel" hidden>...</div>
    <div id="text-panel" hidden>...</div>
  </div>
</section>
```

尺寸与状态：

- 面板 `width: min(100%, 520px)`，`max-height: min(94dvh, 820px)`，顶部圆角 28px；桌面端居中，`box-shadow: var(--shadow-2)`。
- 内部 flex 列：`.entry-scroll` 可滚动，`.keypad` 与 `.save-button` 固定在底部。
- 类型滑块：两列，背景 `--surface-2`，圆角 12px；`.type-thumb` 绝对定位，宽度 50%，白色背景 + 阴影，切换时 `transform: translateX(100%)`。
- 金额区：`display:flex; align-items:baseline; gap:6px; padding:18px 0 14px; border-bottom:1px solid var(--line)`；`input` 宽 100%，40px，700，tabular-nums，背景透明，无边框；只读，避免系统键盘；`inputmode="none"`。
- 分类选项：4 列，每个 46×46 图标块 + 10px 名称；选中：薄荷浅底 + 绿色描边 + 1.04 缩放 + 右上角小勾。
- 日期/备注行：48px 高，左侧标签，右侧输入；`input[type=date]` 使用原生选择器但去掉边框，右对齐。
- 收入模式：隐藏 `.category-field`；日期与备注保留。
- 保存按钮：52px，`border-radius: var(--radius-md)`，`background: var(--brand)`，白字 15px 600；金额为 0 时 `.is-empty` 透明 40%，点击轻微抖动，不提交。
- 打开时重置：类型按入口传入；金额清空；分类默认「餐饮」；日期 `defaultEntryDate()`；备注清空。
- 保存成功：关闭面板 + Toast「账单已保存」；保存后自动切到账单所在月份并重新渲染。
- 关闭：×、Escape、点击遮罩、把手下拉超过 120px。

### 5.8 数字键盘逻辑

保持 `#amount-input` 为真实表单控件（只读），键盘只负责写入它的 `value`。这样 `FormData`、`requestSubmit()`、测试里的 `document.querySelector('#amount-input').value = '12.34'` 都继续有效。

规则：

- 只允许数字和一个小数点。
- 整数最多 7 位，小数最多 2 位。
- 前导 0 处理：`0` 后输入数字替换，除非已有小数点。
- 退格删除最后一个字符。
- 空值显示占位 `0.00`。
- 输入变化时更新保存按钮状态（`Number(value) > 0`）。
- 按键振动：`navigator.vibrate?.(6)`，异常静默。

参考实现：

```js
let amountRaw = "";

function sanitizeAmount(next) {
  next = next.replace(/[^\d.]/g, "");
  const dot = next.indexOf(".");
  let intPart = dot === -1 ? next : next.slice(0, dot);
  let decPart = dot === -1 ? "" : next.slice(dot + 1).replace(/\./g, "");
  intPart = intPart.slice(0, 7);
  decPart = decPart.slice(0, 2);
  if (dot === -1) return intPart;
  return `${intPart || "0"}.${decPart}`;
}

function pressKey(key) {
  if (key === "back") amountRaw = amountRaw.slice(0, -1);
  else if (key === ".") {
    if (!amountRaw.includes(".")) amountRaw = (amountRaw || "0") + ".";
  } else {
    amountRaw = sanitizeAmount(amountRaw + key);
  }
  const input = document.querySelector("#amount-input");
  input.value = amountRaw;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  updateSaveState();
  navigator.vibrate?.(6);
}
```

注意：

- 测试会直接给 `#amount-input.value` 赋值，因此 `updateSaveState()` 不能只依赖键盘状态；提交时以 `formData.get("amount")` 为准。
- `form.reset()` 不会清空只读输入的自定义状态？会把 `value` 恢复到默认空值；同时必须手动 `amountRaw = ""`。

### 5.9 设置面板

结构改为静态面板，不再替换 `#entry-form`：

```html
<div id="settings-panel" hidden>
  <p class="settings-copy">账单保存在本机（配额约 5 MB，当前已用 128 KB）。另有自动本地备份……</p>

  <div class="settings-group">
    <button type="button" class="settings-action" id="export-backup">导出完整备份 (JSON)</button>
    <button type="button" class="settings-action" id="import-backup">导入备份</button>
    <button type="button" class="settings-action" id="export-data">导出账单 CSV</button>
  </div>

  <div class="settings-group">
    <button type="button" class="settings-action" id="clear-sample">清除示例账单</button>
    <button type="button" class="settings-action danger" id="clear-all">删除全部账单</button>
  </div>

  <div class="settings-about">
    <span>简账 2.0.0</span>
    <span>本地存储 · 自动镜像备份</span>
  </div>
</div>
```

- 分组卡片：白底、16px 圆角、发丝线；每行 48px，左对齐，右箭头。
- 存储占用：文案 + 3px 进度条（已用 / 5 MB）。
- 危险操作使用 `--expense` 文本色。
- 保留 `.settings-copy` 与「已用」文案，测试依赖。
- 原生 `window.confirm` 继续用于「删除全部」和「导入覆盖」。
- 导出/导入文本面板：`#text-panel` 包含 `.export-textarea`、复制、下载/选择文件按钮；保留现有逻辑。

### 5.10 Toast / 空状态

Toast：

```css
.toast {
  position: fixed;
  z-index: 8;
  left: 50%;
  bottom: calc(84px + var(--safe-bottom));
  transform: translate(-50%, 10px);
  max-width: calc(100vw - 40px);
  padding: 11px 16px;
  border-radius: 999px;
  background: rgba(22, 32, 29, .92);
  color: #fff;
  font-size: 12px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 200ms var(--ease), transform 220ms var(--ease);
}
.toast.show { opacity: 1; transform: translate(-50%, 0); }
```

- 保留单一 `#toast` 文本节点，测试读取 `textContent`。
- 撤销时 `pointer-events: auto`，点击触发撤销。

空状态：

- CSS 绘制的账本/钱包插画（用伪元素或内联 SVG），54px。
- 文案 13px muted；按钮「记一笔」薄荷浅底。
- 保留 `.empty-state` 和 `button[data-add]`。

### 5.11 桌面端

- `@media (min-width: 960px)`：顶部栏 68px，最大宽度 1180px；`#desktop-add` 显示；`.header-tabs` 显示；`.bottom-nav` 隐藏。
- 首页 `.screen` 使用 grid：

```css
@media (min-width: 960px) {
  .screen {
    display: grid;
    grid-template-columns: minmax(360px, .92fr) minmax(460px, 1.08fr);
    gap: 0 28px;
    align-items: start;
  }
  .summary { grid-column: 1; }
  .section[aria-label="支出分类"] { grid-column: 2; grid-row: 1; }
  .section[aria-label="收支趋势"] { grid-column: 1; }
  .section[aria-label="最近账单"] { grid-column: 2; grid-row: 2; }
}
```

- 测试要求：桌面双栏、无横向溢出、shell 居中、6 个点 + 1 条线、无裁切。
- 桌面端卡片 hover 轻微上浮 1px，阴影加深；不要用大面积位移。

---

## 6. 交互与动效

### 6.1 动效表

| 场景 | 效果 | 时长 / 曲线 |
| --- | --- | --- |
| 页面切换（总览↔账单） | 16px 方向位移 + 淡入 | 260ms / `--ease` |
| 月份切换 | 主卡与图表轻微下沉→回弹，图表重绘 | 320ms / `--ease` |
| 首屏区块入场 | 8px 上浮 + 淡入，40ms 级联 | 360ms / `--ease` |
| 分类进度条 | `scaleX(0→1)`，60ms 级联 | 520ms / `--ease` |
| 趋势图 | 描线 + 面积淡入 + 圆点弹入 | 700ms + 45ms 级联 |
| 记账面板 | 底部滑入/滑出，拖拽跟手 | 420ms / `--spring` |
| 类型滑块 | 白色滑块左右移动 | 220ms / `--spring` |
| 键盘按键 | 背景加深 + 0.96 缩放 | 90ms |
| 分类选中 | 1.04 缩放 + 描边 | 160ms |
| 行删除 | 左滑露出 64px → 高度收起 | 180ms / 260ms |
| Toast | 上浮 10px + 淡入 | 220ms |
| FAB | 缩放 / 旋转 45° | 180ms |

### 6.2 页面切换

- `render()` 接受 `{ animate, direction }`。
- 切换标签时给 `#screen` 加 `data-anim="forward|back"`，重启动画：

```css
.screen[data-anim="forward"] { animation: slide-in-right 260ms var(--ease) both; }
.screen[data-anim="back"] { animation: slide-in-left 260ms var(--ease) both; }
@keyframes slide-in-right {
  from { opacity: .4; transform: translateX(14px); }
  to { opacity: 1; transform: translateX(0); }
}
```

- 初次加载与筛选 chip 切换不做整页动画，只更新列表，避免每次都闪。

### 6.3 面板拖拽关闭

- 仅绑定 `.sheet-grab` 和标题区，不绑定整个面板，避免与内部滚动冲突。
- `pointerdown` 记录起点；`pointermove` 计算 `dy`，设置 `--sheet-y`，同时降低遮罩透明度；`pointerup` 时 `dy > 120` 或速度 > 0.5 则关闭，否则回弹到 0。
- `.sheet.dragging { transition: none; }`。
- 关闭后焦点回到触发按钮。

### 6.4 行左滑删除

- 行设置 `touch-action: pan-y`。
- `pointerdown` 记录 `x/y`；`pointermove` 时若 `|dx| > |dy|` 且 `|dx| > 12`，进入水平拖拽，`translateX` 限制在 `[-72, 0]`。
- `pointerup` 时若 `dx < -48`，加 `.revealed`，`translateX(-64px)`；否则回 0。
- 展开一行时收起其他行。
- 删除按钮位于行右侧背后，宽 64px，珊瑚底白字；点击调用现有 `deleteRecord(id)`。

### 6.5 滚动与头部

- 滚动监听用 `requestAnimationFrame` 节流；`scrollY > 8` 时给 `.topbar` 加 `.scrolled`。
- 页面底部 padding 为 `calc(96px + var(--safe-bottom))`，确保最后一行不被底部导航遮挡（测试依赖）。

### 6.6 无障碍与降级

- `:focus-visible { outline: 3px solid #58B59C; outline-offset: 3px; }`。
- 面板打开时焦点陷阱：Tab / Shift+Tab 在面板内循环；Escape 关闭；关闭后恢复焦点。
- 所有图标按钮有 `aria-label`；类型/分类按钮有 `aria-pressed`；导航有 `aria-current="page"`。
- 数字键盘每个按键有 `aria-label`（`1`、`小数点`、`退格`）。
- `#screen` 与 `#toast` 使用 `aria-live="polite"`。
- `prefers-reduced-motion: reduce`：关闭位移、描线、级联、缩放，仅保留透明度；图表直接显示。
- `prefers-reduced-transparency: reduce`：顶部栏与底部导航使用不透明背景。
- `@media (hover: hover)` 才启用 hover 效果。

### 6.7 触感

- 键盘按键、保存、删除、类型切换时 `navigator.vibrate?.(6–10)`；不支持或用户关闭振动时静默。

---

## 7. 华为 P60 适配

- CSS 视口约 406×915；设计基准 390，重点验证 406×915、390×844、360×800。
- `viewport-fit=cover` + `env(safe-area-inset-top/bottom)`；顶部内容避开居中挖孔，底部操作避开手势条。
- 主设计宽度下，页面左右内边距 20px；卡片宽度约为 366px，2×2 分类卡每张约 178px。
- 底部导航与 FAB 是主要单手操作区；记账面板保存键固定在底部。
- 字体栈加入 `"HarmonyOS Sans SC"`，P60 上优先系统字体。
- 只用 `transform/opacity` 动画，适配 120Hz LTPO；避免大面积 `box-shadow` 动画与布局抖动。
- `theme-color` 更新为 `#F5F6F3`；manifest 的 `background_color/theme_color` 同步。
- 不实现深色模式；`color-scheme: light` 固定，避免系统强制反色。
- 禁止横向溢出：所有 `min-width:0`、`max-width:100%`、`overflow-wrap` 检查；金额使用 tabular-nums，不换行。

---

## 8. 技术实现方案

### 8.1 HTML 结构

`index.html` 重写为：

```
<svg class="icon-definitions">…</svg>
<header class="topbar">…</header>
<main class="app-shell" id="app">
  <div id="screen" class="screen" aria-live="polite"></div>
  <nav class="bottom-nav">…</nav>
</main>
<div class="sheet-backdrop" id="sheet-backdrop" hidden></div>
<section class="sheet" id="entry-sheet" … hidden>
  <div class="sheet-grab" id="sheet-grab">…</div>
  <div class="sheet-heading">…</div>
  <div class="sheet-body">
    <form id="entry-form" novalidate>…</form>
    <div id="settings-panel" hidden>…</div>
    <div id="text-panel" hidden>…</div>
  </div>
</section>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
```

要点：

- `#page-heading` 放在顶部栏内，视觉可隐藏（`.sr-only`），但必须存在且文本切换。
- `#today-label` 保留，显示「12月14日 星期一」。
- 月份行 `.month-row` 保留类名（测试的溢出检查会查它）。
- 桌面端 `.header-tabs` 与 `#desktop-add` 保留。
- 移动端 `.bottom-nav` 保留。
- 面板内三个区域静态存在，切换用 `hidden`，不销毁节点。

### 8.2 `app.js` 重构

保持数据层函数原样。展示层建议结构：

```js
const APP_VERSION = "2.0.0";

/* 状态 */
let monthDate = new Date(today.getFullYear(), today.getMonth(), 1);
let activeTab = "overview";
let activeFilter = "all";
let activeType = "expense";
let selectedCategory = "餐饮";
let amountRaw = "";
let sheetTrigger = null;
let undoRecord = null;

/* 面板 */
function showPanel(name) { /* entry | settings | text */ }
function openSheet(panel = "entry", type = "expense") { … }
function closeSheet() { … }

/* 渲染 */
function render({ animate = false, direction = "forward" } = {}) { … }
function renderOverview() { … }
function renderTransactions() { … }
function renderChart(selectedMonth) { … }
function transactionMarkup(item, deletable = true) { … }

/* 记账 */
function openEntrySheet(type = "expense") { … }
function setEntryType(type) { … }
function pressKey(key) { … }
function updateSaveState() { … }
function addRecord(formData) { … }

/* 设置 / 导出 */
function openSettings() { … }
function showTextView(title, text, filename, mime) { … }
function exportCsv() { … }
function exportBackup() { … }
function openImport() { … }
function runImport(text) { … }

/* 手势 / 其他 */
function initSheetDrag() { … }
function initRowSwipe() { … }
function initHeaderScroll() { … }
```

关键改动：

- `openEntrySheet(type)`：先 `showPanel("entry")`，重置表单，设置类型，打开面板。
- `setEntryType(type)`：
  - 切换 `.type-option.active`；
  - 移动 `.type-thumb`；
  - 收入模式隐藏分类，但**不再隐藏日期/备注**；
  - 收入 `selectedCategory = ""`。
- `addRecord(formData)`：
  - `amount = Number(formData.get("amount"))`；
  - `date = String(formData.get("date"))`（收入也读取日期）；
  - `category = activeType === "income" ? "" : selectedCategory`；
  - `note = activeType === "income" ? "" : trim(...)`（可选：收入也保留备注，但测试只检查收入 `category === ""` 与日期，保留备注不影响）。
  - 保存后切到记录所在月份，关闭面板，Toast「账单已保存」，`render()`。
- `openSettings()`：`showPanel("settings")`，更新存储占用文案与进度条；不再重建 `#entry-form`。
- `showTextView()`：`showPanel("text")`，设置 `#sheet-title`、`.export-textarea.value`、复制/下载按钮行为。
- `deleteRecord(id)` / `showToast()`：行为与文案保持不变。
- `init()`：`restoreMirrorIfNeeded()` → `loadLedger()` → `setEntryType("expense")` → `render()`；恢复成功 Toast「已从本地备份自动恢复数据」。
- `window.__jianzhang` 保持原样。

### 8.3 CSS 文件职责

**`styles.css`**

- `:root` 令牌、reset、`html/body`、`button/input`、焦点样式。
- `.app-shell`、`.topbar`、`.masthead`、`.brand`、`.month-row`、`.icon-button`、`.entry-action`、`.header-tabs`。
- `.bottom-nav`、`.nav-item`、`.add-button`。
- `.sheet-backdrop`、`.sheet`、`.sheet-grab`、`.sheet-heading`、`.sheet-body`。
- `.type-switch`、`.amount-field`、`.category-field`、`.form-row`、`.keypad`、`.save-button`。
- `.toast`、`.sr-only`。
- 通用动画 keyframes、`prefers-reduced-motion`、`prefers-reduced-transparency`。

**`overview.css`**

- `.summary`、`.summary-top`、`.summary-label`、`.delta`、`.main-amount`、`.summary-foot`、`.quick-actions`、`.comparison`。
- `.section`、`.section-heading`、`.category-list`、`.category-item`、`.category-symbol`、`.category-info`、`.category-track`、`.category-progress`。
- `.recent-list`、`.transaction-row`、`.transaction-symbol`、`.transaction-copy`、`.transaction-amount`、`.delete-button`。
- `.filter-row`、`.filter-chip`、`.day-group`、`.empty-state`。
- `.settings-content`、`.settings-group`、`.settings-action`、`.settings-about`、`.export-content`、`.export-textarea`。
- 桌面端 `@media (min-width: 960px)` 双栏与卡片布局。
- 560–960px 单栏 + 底部导航；≤360px 细节。

**`trend.css`**

- `.trend-chart`、`.trend-y-axis`、`.trend-y-label`、`.trend-plot`、`.trend-grid`、`.trend-gridline`。
- `.trend-lines`、`.trend-line`、`.trend-area`、`.trend-points`、`.trend-point`、`.trend-months`、`.trend-month`、`.trend-month-label`、`.trend-tooltip`。
- 描线 / 圆点 keyframes、reduced-motion。

要求：

- 一个组件只在一个文件定义；不要再用后加载文件覆盖前一个文件。
- 不使用 `!important`。
- 断点统一：`360px`、`560px`、`960px`。
- 颜色、圆角、阴影、时长全部用令牌。

### 8.4 面板切换

```js
const panels = {
  entry: document.querySelector("#entry-form"),
  settings: document.querySelector("#settings-panel"),
  text: document.querySelector("#text-panel"),
};

function showPanel(name) {
  for (const [key, node] of Object.entries(panels)) node.hidden = key !== name;
  document.querySelector("#sheet-title").textContent =
    name === "settings" ? "数据与设置" :
    name === "text" ? textPanelTitle :
    "记一笔";
}
```

- `textPanelTitle` 由 `showTextView` 设置。
- `openEntrySheet` 必须 `showPanel("entry")`，确保从设置返回后表单可用。
- 关闭面板后重置到 entry，供下次打开。

### 8.5 图表渲染

- 计算 6 个月的月结余（收入 − 支出）。
- 对称域：`ceiling = niceStep * 2`，`y = (ceiling - value) / (2 * ceiling) * 1000`。
- 保留现有 nice step 算法，避免 Y 轴标签出现小数过长。
- 生成平滑路径 + 面积路径。
- 保留月份按钮与圆点，`data-month`、`aria-pressed`。
- 选中月份可点击跳转，行为与现在一致。

### 8.6 服务端缓存

- `sw.js` 的 `CACHE_NAME` 改为 `jianzhang-v5`。
- 资源清单保持：`./`、`index.html`、`styles.css`、`overview.css`、`trend.css`、`app.js`、`manifest.webmanifest`、`icon.svg`。
- 若新增独立 CSS/JS，必须同步加入清单。
- 开发时如果看到旧样式，先注销 Service Worker 或硬刷新；测试套件在 localhost 下会注册 SW。

### 8.7 版本与文档

- `app.js` 顶部 `APP_VERSION = "2.0.0"`。
- 设置面板「关于」显示 `简账 2.0.0`。
- `manifest.webmanifest`：`theme_color` / `background_color` → `#F5F6F3`。
- `README.md`：标题「简账 2.0」，更新功能列表、设计说明、测试数量。
- 新建 `CHANGELOG.txt`，首条记录 `2.0.0`：UI 重构、数字键盘、P60 适配、动效、测试更新。
- APK：验证通过后同步 `www/`，`cap sync android`，`assembleRelease`，产物命名 `简账-v2.0.0.apk`。

---

## 9. 测试契约与更新

### 9.1 现有检查分组（73 项）

1. 加载：标题、无异常、无 console error、示例 66 条、IndexedDB 镜像。
2. 总览：月份头、支出/收入/结余金额、6 个月趋势、4 个分类、最近 5 条。
3. 记账：新增支出/收入、Toast、面板关闭。
4. 明细：筛选 chips 数量、收入筛选、分类筛选。
5. 删除与撤销。
6. 月份切换、趋势点跳转。
7. CSV 导出（BOM、表头、行数）。
8. JSON 备份导出/导入、非法备份拒绝、往返恢复。
9. 清除示例、删除全部、空状态、空状态记账。
10. 负结余格式、桌面标签切换。
11. Escape / 遮罩关闭。
12. 桌面布局：无溢出、居中、双栏、6 点 1 线、无裁切。
13. 移动布局：无溢出、单栏、区块顺序、底部导航、最后一行不被遮挡、无裁切。
14. IndexedDB 自动恢复、Service Worker、离线刷新、全程无错误。

### 9.2 只改一处

原检查：

```js
const polylines = [...document.querySelectorAll('.trend-line')]
  .map(l => l.getAttribute("points").trim().split(" ").length);
```

改为：

```js
const lines = [...document.querySelectorAll('.trend-line')]
  .map(l => l.getAttribute("data-points"));
```

并断言 `lines.join(",") === "6"`。

### 9.3 新增检查

- **数字键盘**：打开面板，依次点击 `[data-key="1"]`、`[data-key="2"]`、`[data-key="."]`、`[data-key="3"]`、`[data-key="4"]`，断言 `#amount-input.value === "12.34"`，保存后记录金额 12.34。
- **快捷入口**：点击主卡 `[data-add-type="income"]`，断言收入类型选中；点击 `[data-add-type="expense"]`，断言支出类型选中。
- **左滑删除**：对 `.transaction-row` 派发 pointerdown/move/up，断言 `.revealed` 出现，点击 `.delete-button` 后记录减少，Toast 含「撤销」，点击 Toast 恢复。
- **面板下拉关闭**：对 `#sheet-grab` 派发 pointerdown/move（dy=160）/up，断言 `#entry-sheet.hidden === true`。
- **P60 视口**：`Emulation.setDeviceMetricsOverride { width: 406, height: 915, deviceScaleFactor: 3, mobile: true }`，断言：
  - `document.documentElement.scrollWidth - clientWidth <= 0`；
  - `.bottom-nav` 在视口内；
  - 滚到底部后最后一行不被导航遮挡；
  - 截图 `p60-overview`、`p60-transactions`、`p60-entry-sheet`。
- **360×800**：无横向溢出。
- **版本号**：设置面板文本包含 `2.0.0`。
- **收入日期/备注**：新增一条带备注的收入，断言 `category === ""`、日期正确、备注保存。

### 9.4 测试兼容注意事项

- 测试在页面加载后等待 `#screen .summary` 出现；初始渲染必须立即产出 `.summary`，不要延迟到动画结束。
- 测试读取 `.main-amount` / `.metric-value` 的 `textContent`，必须是最终金额，不要做数字滚动动画。
- 测试直接设置 `#amount-input.value` 并调用 `#entry-form.requestSubmit()`；输入必须可写、表单必须可提交。
- 测试通过 `.click()` 点击隐藏的 `.delete-button`；按钮必须在 DOM 中，不要 `display:none` 到被移除。
- 测试等待面板 `hidden` 为 true；关闭动画结束后再设置 `hidden`，总时长不要超过 6 秒。
- 测试会 stub `window.confirm = () => true`；继续使用原生 confirm 可保持兼容。
- 测试用 `new Date().toISOString().slice(0, 10)` 比较收入日期；默认日期必须是今天（当前查看月份为当月时）。
- 测试要求 `.summary-foot` 空状态包含「还没有支出记录」；文案不要改。
- 测试要求负结余格式 `-￥2,088.88`；`money()` 保持现有格式。
- 测试要求 `.filter-chip` 数量为 6；不要合并「全部」或删掉分类。
- 测试要求 `.trend-month` 数量为 6；不要改成 12 个月。
- 测试要求 `.recent-list .transaction-row` 数量为 5；最近账单固定 5 条。
- 测试要求 `.category-item` 数量为 4；空分类也渲染。

---

## 10. 分步实施清单

### Step 0 · 基线

- 阅读 `README.md`、`index.html`、`app.js`、三个 CSS、`.test/cdp-test.mjs`。
- 启动测试服务器与 Chrome，先跑一遍现有 73 项，确认基线全绿。
- 截图保存当前版本，作为对比。

### Step 1 · 设计系统与外壳

- 重写 `styles.css`：令牌、reset、字体、焦点、`.app-shell`、`.topbar`、`.bottom-nav`、`.sheet`、`.toast`、`.sr-only`。
- 重写 `index.html` 外壳与底部导航。
- 保留所有关键 ID/类名。
- 完成标准：页面能加载，`#screen` 正常渲染，顶部/底部布局在 390 与 406 下无溢出。

### Step 2 · 首页主卡

- 重写 `renderOverview()` 的 `.summary` 部分。
- 加 `.summary-top`、`.delta`、`.quick-actions`、`.comparison`。
- 快捷入口接 `openEntrySheet(type)`。
- 完成标准：金额、环比、收入、结余正确；空状态文案正确；测试 1–3 组通过。

### Step 3 · 分类卡与趋势卡

- 重写 `.category-list` 为 2×2 卡片，保留 `.category-item` 4 个。
- 重写 `renderChart()`：平滑路径 + 面积 + 圆点；加 `data-points="6"`。
- 重写 `trend.css`。
- 完成标准：4 张分类卡、6 个趋势点、点击分类/月份跳转正确；桌面双栏不溢出。

### Step 4 · 最近账单与明细

- 重写 `transactionMarkup()` 与 `renderTransactions()` 的视觉。
- 保留 `.recent-list`、`.transaction-row`、`.filter-chip`、`.day-group`、`.empty-state`。
- 加左滑删除。
- 完成标准：最近 5 条、筛选 6 个、删除/撤销、空状态全部通过。

### Step 5 · 记账面板与数字键盘

- 重写 `index.html` 的面板结构：`#entry-form` + `#settings-panel` + `#text-panel`。
- 实现 `showPanel()`、`openEntrySheet(type)`、`setEntryType()`。
- 实现 `pressKey()`、`updateSaveState()`、金额清洗。
- 收入保留日期/备注。
- 完成标准：键盘可输入 12.34；保存支出/收入正确；面板关闭；设置/导出/导入面板可切换。

### Step 6 · 设置面板与版本

- 重写设置面板视觉：分组、存储条、关于。
- `APP_VERSION`、manifest、sw 缓存版本。
- 保留 `.settings-copy`「已用」、所有按钮 ID。
- 完成标准：CSV/备份/导入/清空全部通过；设置页显示 2.0.0。

### Step 7 · 动效、手势、无障碍

- 页面切换、月份切换、区块入场、进度条、图表、面板、键盘、Toast、FAB。
- 把手下拉关闭、行左滑、头部滚动阴影。
- 焦点陷阱、Escape、aria、reduced-motion。
- 完成标准：在 390/406 宽度下手动滑动顺畅；键盘操作可用；无布局抖动。

### Step 8 · 测试更新

- 更新 `.test/cdp-test.mjs` 的图表选择器。
- 新增第 9.3 节检查。
- 跑全量，修到全绿。
- 检查 `.test/shots/` 截图。

### Step 9 · 文档与 APK

- 更新 `README.md`、新建 `CHANGELOG.txt`。
- 可选：同步 `www/`，构建 `简账-v2.0.0.apk`。
- 交付说明：修改文件清单、测试结果、截图路径。

---

## 11. 验收清单

### 视觉

- [ ] 首页第一眼看到的是本月支出大数字，其次是收入/结余、分类、趋势、最近账单。
- [ ] P60 406×915 下无横向溢出、无文字裁切、最后一行不被底部导航遮挡。
- [ ] 卡片圆角、阴影、间距统一；颜色只用令牌。
- [ ] 分类 4 张卡颜色区分明显，进度条与金额对齐。
- [ ] 趋势曲线平滑，面积渐变自然，选中月份有明确标记。
- [ ] 记账面板一屏完成金额、分类、日期、备注、保存；保存键始终可见。
- [ ] 设置面板分组清晰，危险操作有颜色区分。

### 功能

- [ ] 新增支出/收入、金额校验、日期/备注保存正确。
- [ ] 收入 `category === ""`，日期可为今天或自定义。
- [ ] 筛选、删除、撤销、月份切换、趋势跳转正常。
- [ ] CSV、JSON 备份导出/导入、清除示例、删除全部正常。
- [ ] 数据镜像自动恢复、PWA 离线可用。
- [ ] 版本号显示 2.0.0。

### 动效

- [ ] 页面切换、面板滑入、键盘按压、进度条、图表描线、左滑删除都有明确但不过度的动画。
- [ ] 动画只用 `transform/opacity`，120Hz 下无明显掉帧。
- [ ] `prefers-reduced-motion` 下不播放位移与描线。

### 无障碍

- [ ] 所有按钮有可读标签；图标按钮有 `aria-label`。
- [ ] 面板焦点陷阱、Escape 关闭、焦点恢复。
- [ ] 正文对比度 ≥ 4.5:1；点击区域 ≥ 44px。
- [ ] 键盘可完成记账、切换标签、关闭面板。

### 代码

- [ ] 零依赖、无构建步骤。
- [ ] 数据层键名、备份格式、示例数量未变。
- [ ] 一个组件只在一个 CSS 文件定义；无 `!important`。
- [ ] `window.__jianzhang` API 未变。
- [ ] Service Worker 缓存版本已升级。

---

## 12. 风险与注意事项

1. **CSS 级联**：`overview.css` 在 `styles.css` 之后加载。2.0 必须把组件规则归位，避免再出现「移动端规则被桌面端文件覆盖」。建议每个选择器只出现一次。
2. **测试时序**：不要给主金额做数字滚动；初始渲染直接给最终文本。面板关闭动画结束后再设 `hidden`，但总时长 < 6 秒。
3. **只读金额输入**：`#amount-input` 必须保留 `name="amount"`，`FormData` 才能取到；`readonly` 不影响提交。测试直接赋值时不要被 `input` 监听覆盖。
4. **表单校验**：加 `novalidate`，避免原生校验气泡破坏视觉；提交时自行校验 `amount > 0`。
5. **收入日期/备注**：旧版收入强制今天、无备注；新版允许编辑，但默认值仍是今天，确保测试 `incomeRecord.date === today` 通过。
6. **左滑与滚动**：行设置 `touch-action: pan-y`，只有水平位移明显时才进入拖拽；否则用户纵向滚动会被卡住。
7. **面板拖拽与内部滚动**：只绑定把手/标题区，避免与 `.entry-scroll` 冲突。
8. **安全区**：顶部用 `max(14px, env(safe-area-inset-top))`；底部导航高度加 `env(safe-area-inset-bottom)`；不要写死 `100vh`，用 `100dvh`。
9. **Service Worker 缓存**：开发时旧 CSS 可能被缓存；升级 `CACHE_NAME` 并在测试前清理缓存/硬刷新。
10. **原生 confirm**：导入与删除全部继续用 `window.confirm`；如果改成自定义弹窗，必须同步修改测试与 `window.__jianzhang.importBackupText` 的返回语义。
11. **Toast 文案**：测试精确匹配「账单已保存」「已恢复账单」，不要加图标文本或额外空格。
12. **图表测试**：`.trend-line` 从 `polyline` 改为 `path` 后，必须加 `data-points="6"` 并同步更新测试，否则桌面布局检查会失败。
13. **桌面双栏**：测试要求分类区在主卡右侧、趋势在分类下方；不要为了移动端美观把区块顺序改乱。
14. **示例数据**：`makeSampleLedger()` 必须保持 66 条、`sampleVersion: 3`；不要改金额数组长度。
15. **版本号**：备份信封仍是 `version: 2`，不要和 APP 版本 2.0.0 混淆。

---

## 附录 A · 建议的 HTML 骨架

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#F5F6F3" />
  <meta name="format-detection" content="telephone=no" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <meta name="description" content="简洁的个人收支记录与月度分析" />
  <title>简账 · 每月收支</title>
  <link rel="manifest" href="manifest.webmanifest" />
  <link rel="icon" href="icon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="overview.css" />
  <link rel="stylesheet" href="trend.css" />
</head>
<body>
  <svg class="icon-definitions" aria-hidden="true" focusable="false" width="0" height="0">
    <!-- 现有 + 新增 Lucide symbols -->
  </svg>

  <header class="topbar">
    <div class="masthead">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>
        <strong>简账</strong>
        <span class="wordmark">Folio</span>
        <h1 id="page-heading" class="sr-only">收支总览</h1>
      </div>

      <div class="month-row">
        <button class="icon-button small" id="previous-month" aria-label="上个月">‹</button>
        <span class="month-title"><span id="year-name"></span><span id="month-name"></span></span>
        <button class="icon-button small" id="next-month" aria-label="下个月">›</button>
      </div>

      <nav class="header-tabs" aria-label="页面">
        <button class="nav-item selected" data-tab="overview">收支总览</button>
        <button class="nav-item" data-tab="transactions">账单明细</button>
      </nav>

      <div class="top-actions">
        <button id="desktop-add" class="entry-action">＋ 记一笔</button>
        <button id="settings-button" class="icon-button" aria-label="数据与设置">⚙</button>
      </div>
    </div>
  </header>

  <main class="app-shell" id="app">
    <div id="screen" class="screen" aria-live="polite"></div>

    <nav class="bottom-nav" aria-label="主要导航">
      <button class="nav-item selected" data-tab="overview" aria-label="总览">…</button>
      <button class="add-button" id="add-button" aria-label="记一笔">＋</button>
      <button class="nav-item" data-tab="transactions" aria-label="账单">…</button>
    </nav>
  </main>

  <div class="sheet-backdrop" id="sheet-backdrop" hidden></div>

  <section class="sheet" id="entry-sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" hidden>
    …
  </section>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script src="app.js" defer></script>
</body>
</html>
```

---

## 附录 B · 测试运行

```bash
# 1. 静态服务器
node .test/server.mjs . 8765

# 2. 另开终端，启动可远程调试的 Chrome
chrome.exe --headless=new --remote-debugging-port=9223 --remote-allow-origins=* \
  --user-data-dir=<临时目录> about:blank

# 3. 运行端到端检查
node .test/cdp-test.mjs 9223 http://localhost:8765/
```

全绿输出示例：

```
=== 83/83 checks passed ===
```

截图目录：`.test/shots/`。

---

## 附录 C · 交接提示

给负责实现的智能体：

1. 先读本文件、`README.md`、`app.js`、`index.html`、三个 CSS、`.test/cdp-test.mjs`。
2. 不要修改第 2.3 节的数据契约与第 2.4 节的关键选择器。
3. 按第 10 节顺序实施，每完成一步运行测试。
4. 遇到测试与设计冲突，以「数据正确 + 测试契约 + P60 布局」三者同时满足为准，优先调整视觉而不是改数据行为。
5. 完成后更新 `README.md` 与 `CHANGELOG.txt`，并附上测试结果与 P60 截图路径。
