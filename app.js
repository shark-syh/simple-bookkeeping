const APP_VERSION = "2.4.0";
const STORAGE_KEY = "jianzhang-ledger-v1";
const MIRROR_KEY = "ledger-mirror";
const today = new Date();
const expenseCategories = ["餐饮", "购物", "交通", "娱乐", "其他"];
function categoryIcon(category) {
  const symbols = { 餐饮: "utensils", 购物: "shopping-bag", 交通: "bus-front", 娱乐: "gamepad", 收入: "income" };
  const symbol = Object.prototype.hasOwnProperty.call(symbols, category) ? symbols[category] : "history";
  return `<svg class="category-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><use href="#icon-${symbol}"></use></svg>`;
}
const categoryTones = { 餐饮: "food", 购物: "shopping", 交通: "transport", 娱乐: "leisure", 其他: "other" };
const screen = document.querySelector("#screen");
const monthDate = new Date(today.getFullYear(), today.getMonth(), 1);
let activeTab = "overview";
let activeFilter = "all";
let activeType = "expense";
let selectedCategory = expenseCategories[0];
let toastTimeout;
let undoRecord = null;
let sheetTrigger = null;
let amountRaw = "";
let closeSheetTimeout;
let textPanelTitle = "";
let exportTextValue = "";
let exportFilename = "";
let exportMime = "text/plain;charset=utf-8";

function monthKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`; }
function dateKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function shiftMonth(date, amount) { return new Date(date.getFullYear(), date.getMonth() + amount, 1); }
function formatMoney(amount, decimals = 1) {
  const cents = Math.round(Number(amount) * 100);
  if (decimals === 1 && Number.isSafeInteger(cents)) {
    const sign = cents < 0 ? "-" : "";
    const tenths = Math.floor((Math.abs(cents) + 5) / 10);
    return `${sign}${Math.floor(tenths / 10).toLocaleString("zh-CN")}.${tenths % 10}`;
  }
  return new Intl.NumberFormat("zh-CN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(amount);
}
function money(amount) {
  return `${amount < 0 ? "-" : ""}￥${formatMoney(Math.abs(amount))}`;
}
function uid() { return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`; }

/* ---- IndexedDB mirror: automatic local backup for the ledger ---- */
let mirrorDb = null;
function idbOpen() {
  if (mirrorDb) return Promise.resolve(mirrorDb);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("jianzhang-backup", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("kv");
    request.onsuccess = () => {
      mirrorDb = request.result;
      mirrorDb.onversionchange = () => { mirrorDb.close(); mirrorDb = null; };
      resolve(mirrorDb);
    };
    request.onerror = () => reject(request.error);
  });
}
function idbSet(key, value) {
  return idbOpen().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction("kv", "readwrite");
    transaction.objectStore("kv").put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  }));
}
function idbGet(key) {
  return idbOpen().then(db => new Promise((resolve, reject) => {
    const transaction = db.transaction("kv", "readonly");
    const request = transaction.objectStore("kv").get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}
let mirrorWrite = Promise.resolve();
function mirrorLedger(next) {
  mirrorWrite = mirrorWrite.then(() => idbSet(MIRROR_KEY, next)).catch(() => {});
}

function makeSampleLedger() {
  const sampleAmounts = [
    [40, 25, 18, 8, 800, 32, 20, 38, 10, 42, 150],
    [35, 28, 16, 7, 900, 32, 18, 38, 9, 42, 120],
    [45, 32, 20, 10, 850, 38, 22, 48, 12, 50, 240],
    [38, 26, 22, 9, 800, 30, 17, 44, 8, 48, 100],
    [48, 35, 24, 12, 1000, 38, 22, 50, 13, 55, 160],
    [42, 28, 18, 8, 750, 34, 20, 46, 10, 49, 120]
  ];
  const entries = [
    ["expense", "餐饮", "午餐"], ["expense", "购物", "课程资料"],
    ["expense", "娱乐", "电影票"], ["expense", "交通", "地铁"],
    ["income", "", "生活费"], ["expense", "购物", "日常补给"],
    ["expense", "娱乐", "羽毛球场地"], ["expense", "餐饮", "晚餐"],
    ["expense", "交通", "公交出行"], ["expense", "餐饮", "周末聚餐"],
    ["income", "", "兼职收入"]
  ];
  return sampleAmounts.flatMap((amounts, monthIndex) => {
    const month = shiftMonth(today, -monthIndex);
    const lastDay = monthIndex === 0 ? today.getDate() : new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return entries.map(([type, category, note], index) => {
      const day = Math.max(1, lastDay - Math.floor(index * (lastDay - 1) / (entries.length - 1)));
      return {
        id: uid(), type, category, note, amount: amounts[index],
        date: dateKey(new Date(month.getFullYear(), month.getMonth(), day)),
        sample: true, sampleVersion: 3
      };
    });
  });
}

function loadLedger() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        const outdatedSamples = parsed.some(item => item?.sample && item.sampleVersion !== 3);
        if (!outdatedSamples) return parsed;
        const migrated = [...parsed.filter(item => !item?.sample), ...makeSampleLedger()];
        return saveLedger(migrated) ? migrated : parsed;
      }
    }
  } catch (error) { console.warn("Could not read local ledger", error); }
  const initial = makeSampleLedger();
  saveLedger(initial);
  return initial;
}
let ledger = [];
async function restoreMirrorIfNeeded() {
  try {
    if (localStorage.getItem(STORAGE_KEY) === null) {
      const mirror = await idbGet(MIRROR_KEY);
      if (Array.isArray(mirror)) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(mirror));
        return mirror.length > 0;
      }
    }
  } catch (error) { console.info("Mirror restore unavailable", error); }
  return false;
}
function saveLedger(next = ledger) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    ledger = next;
    mirrorLedger(next);
    return true;
  } catch (error) {
    showToast("无法保存账单，请检查浏览器的存储空间");
    console.error("Could not save local ledger", error);
    return false;
  }
}

function monthRecords(date) { const key = monthKey(date); return ledger.filter(item => item.date.slice(0, 7) === key); }
function centsOf(item) {
  if (Number.isSafeInteger(Number(item.amountFen))) return Number(item.amountFen);
  return Math.round(Number(item.amount) * 100);
}
function totalFor(records, type) {
  const cents = records.reduce((sum, item) => sum + (item.type === type ? centsOf(item) : 0), 0);
  return cents / 100;
}
function byDateDescending(records) { return [...records].sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "")); }
function monthLabel(date) { return `${date.getMonth() + 1}月`; }
function prettyDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (value === dateKey(today)) return "今天";
  if (value === dateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) return "昨天";
  return `${month}月${day}日 ${["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()]}`;
}
function updateMonthHeader() {
  document.querySelector("#month-name").textContent = monthLabel(monthDate);
  document.querySelector("#year-name").textContent = String(monthDate.getFullYear());
  document.querySelector("#page-heading").textContent = activeTab === "overview" ? "收支总览" : "账单明细";
  document.querySelector("#next-month").disabled = monthKey(monthDate) >= monthKey(today);
  document.querySelectorAll(".nav-item[data-tab]").forEach(button => {
    const selected = button.dataset.tab === activeTab;
    button.classList.toggle("selected", selected);
    if (selected) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}
function setTab(tab) {
  if (activeTab === tab) return;
  const previousTab = activeTab;
  activeTab = tab;
  window.scrollTo(0, 0);
  document.querySelectorAll(".nav-item[data-tab]").forEach(button => {
    const selected = button.dataset.tab === tab;
    button.classList.toggle("selected", selected);
    if (selected) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  render({ animate: true, direction: previousTab === "overview" ? "forward" : "back" });
}

function render(options = {}) {
  updateMonthHeader();
  screen.classList.toggle("transactions-view", activeTab === "transactions");
  screen.innerHTML = activeTab === "overview" ? renderOverview() : renderTransactions();
  screen.removeAttribute("data-anim");
  if (options.animate) {
    screen.dataset.anim = options.direction ?? "forward";
    window.setTimeout(() => screen.removeAttribute("data-anim"), 280);
  }

  screen.querySelectorAll("[data-month]").forEach(button => button.addEventListener("click", () => {
    const [year, month] = button.dataset.month.split("-").map(Number);
    monthDate.setFullYear(year, month - 1, 1);
    if (activeTab !== "overview") setTab("overview");
    else render();
  }));
  screen.querySelectorAll("[data-delete]").forEach(button => button.addEventListener("click", () => deleteRecord(button.dataset.delete)));
  screen.querySelectorAll("[data-filter]").forEach(button => button.addEventListener("click", () => { activeFilter = button.dataset.filter; render(); }));
  screen.querySelectorAll("[data-show-transactions]").forEach(button => button.addEventListener("click", () => { activeFilter = "all"; setTab("transactions"); }));
  screen.querySelectorAll("[data-add]").forEach(button => button.addEventListener("click", () => openEntrySheet("expense")));
  screen.querySelectorAll("[data-add-type]").forEach(button => button.addEventListener("click", () => openEntrySheet(button.dataset.addType)));
  screen.querySelectorAll("[data-category-filter]").forEach(button => button.addEventListener("click", () => {
    activeFilter = button.dataset.categoryFilter;
    setTab("transactions");
  }));
  bindSwipeRows();
}

function renderOverview() {
  const records = monthRecords(monthDate);
  const expense = totalFor(records, "expense");
  const income = totalFor(records, "income");
  const balance = income - expense;
  const priorRecords = monthRecords(shiftMonth(monthDate, -1));
  const priorExpense = totalFor(priorRecords, "expense");
  const difference = priorExpense ? (expense - priorExpense) / priorExpense * 100 : null;
  const hasSample = records.some(item => item.sample);
  const categoryTotals = categoriesSummary(records.filter(item => item.type === "expense"));
  const latest = byDateDescending(records).slice(0, 5);
  const delta = difference === null
    ? `<span class="delta neutral">上月无记录</span>`
    : `<span class="delta ${difference < 0 ? "down" : difference === 0 ? "neutral" : "up"}">${difference > 0 ? "↑" : difference < 0 ? "↓" : "－"} ${Math.abs(difference).toFixed(1)}%</span>`;
  const foot = expense === 0
    ? "还没有支出记录"
    : difference === null
      ? "上月无支出记录"
      : `${difference > 0 ? "较上月增加" : difference < 0 ? "较上月减少" : "与上月持平"} ${Math.abs(difference).toFixed(1)}%`;
  const chart = renderChart(monthDate);

  return `
    <section class="summary" aria-label="月度收支">
      <div class="summary-top">
        <div class="summary-label"><span class="dot"></span>本月支出${hasSample ? '<span class="demo-flag">含示例</span>' : ""}</div>
        ${delta}
      </div>
      <div class="main-amount">${money(expense)}</div>
      <div class="summary-foot">${foot}</div>
      <div class="quick-actions">
        <button type="button" data-add-type="expense"><span aria-hidden="true">＋</span>记支出</button>
        <button type="button" data-add-type="income"><span aria-hidden="true">＋</span>记收入</button>
      </div>
      <div class="comparison" aria-label="收入与结余">
        <div class="comparison-cell"><div class="metric-label"><span class="dot income-dot"></span>本月收入</div><div class="metric-value">${money(income)}</div></div>
        <div class="comparison-cell"><div class="metric-label"><span class="dot balance-dot"></span>本月结余</div><div class="metric-value">${money(balance)}</div></div>
      </div>
    </section>
    <section class="section" aria-label="支出分类">
      <div class="section-heading"><h2>钱花在哪</h2><span class="section-action">支出占比</span></div>
      <div class="category-list">${categoryTotals.map(([name, amount, count], index) => {
        const percent = expense ? amount / expense * 100 : 0;
        const percentLabel = expense ? `${Number(percent.toFixed(1))}%` : "0%";
        return `<button type="button" class="category-item ${categoryTones[name]}" data-category-filter="${name}" aria-label="查看${name}账单，共${count}笔，${formatMoney(amount)}元">
          <span class="category-symbol ${categoryTones[name]}">${categoryIcon(name)}</span>
          <span class="category-info">
            <span class="category-topline"><span class="category-name">${name}</span><span class="category-count">${percentLabel} · ${count}笔</span></span>
            <span class="category-value">￥${formatMoney(amount)}</span>
            <span class="category-track"><span class="category-progress" style="--progress:${percent}%; --progress-delay:${index * 60}ms"></span></span>
          </span>
        </button>`;
      }).join("")}</div>
    </section>
    <section class="section" aria-label="收支趋势">
      <div class="section-heading"><h2>收支趋势</h2><span class="section-action">近 6 个月</span></div>
      <div class="trend-legend"><span><i class="trend-swatch balance"></i>月结余</span></div>
      <div class="chart-wrap">${chart}</div>
    </section>
    <section class="section" aria-label="最近账单">
      <div class="section-heading"><h2>最近账单</h2><button class="section-action" data-show-transactions>查看全部　›</button></div>
      ${latest.length ? `<div class="recent-list">${latest.map(item => transactionMarkup(item, false)).join("")}</div>` : emptyState("暂无账单", "记一笔，开始整理你的收支。")}
    </section>`;
}

function smoothPath(points) {
  if (points.length < 2) return "";
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const first = points[index];
    const second = points[index + 1];
    const previous = points[index - 1] ?? first;
    const next = points[index + 2] ?? second;
    const cp1x = first.x + (second.x - previous.x) / 6;
    const cp1y = first.y + (second.y - previous.y) / 6;
    const cp2x = second.x - (next.x - first.x) / 6;
    const cp2y = second.y - (next.y - first.y) / 6;
    path += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${second.x} ${second.y}`;
  }
  return path;
}

function renderChart(selectedMonth) {
  const dates = Array.from({ length: 6 }, (_, index) => shiftMonth(selectedMonth, index - 5));
  const values = dates.map(date => {
    const records = monthRecords(date);
    const balanceCents = records.reduce((sum, item) => {
      const cents = centsOf(item);
      return sum + (item.type === "income" ? cents : -cents);
    }, 0);
    return { date, balance: balanceCents / 100 };
  });
  const maximum = Math.max(0, ...values.map(row => Math.abs(row.balance)));
  const rawStep = maximum > 0 ? Math.max(.01, maximum / 2) : 250;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const fraction = rawStep / magnitude;
  let niceStep = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * magnitude;
  if (niceStep < 1) niceStep = Math.ceil(niceStep * 100 - Number.EPSILON) / 100;
  const ceiling = niceStep * 2;
  const axisFormatter = new Intl.NumberFormat("zh-CN", { notation: ceiling >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 });
  const axisValue = value => value > 0 ? `+${axisFormatter.format(value)}` : value < 0 ? `−${axisFormatter.format(Math.abs(value))}` : "0";
  const ticks = Array.from({ length: 5 }, (_, index) => ({ value: ceiling - niceStep * index, position: index * 25 }));
  const labels = ticks.map(tick => `<span class="trend-y-label" style="--tick-position:${tick.position}%">${axisValue(tick.value)}</span>`).join("");
  const lines = ticks.map(tick => `<i class="trend-gridline${tick.value === 0 ? " zero" : ""}" style="--tick-position:${tick.position}%" aria-hidden="true"></i>`).join("");
  const points = values.map((row, index) => ({ x: (index + .5) * 100, y: (ceiling - row.balance) / (2 * ceiling) * 1000 }));
  const linePath = smoothPath(points);
  const areaPath = `${linePath} L ${points.at(-1).x} 500 L ${points[0].x} 500 Z`;
  const pointPercent = row => (ceiling - row.balance) / (2 * ceiling) * 100;
  const months = values.map((row, index) => {
    const selected = monthKey(row.date) === monthKey(selectedMonth);
    const tone = row.balance < 0 ? "negative" : "positive";
    const balanceLabel = row.balance > 0 ? `+${money(row.balance)}` : money(row.balance);
    return `<button class="trend-month" data-month="${monthKey(row.date)}" aria-pressed="${selected}" aria-label="${row.date.getFullYear()}年${monthLabel(row.date)}，月结余 ${balanceLabel}"><span class="trend-points" aria-hidden="true"><i class="trend-point balance-${tone}" style="--point-y:${pointPercent(row)}%; --trend-delay:${index * 45}ms"></i></span><span class="trend-month-label">${row.date.getMonth() + 1}月</span><span class="trend-tooltip"><strong>${row.date.getFullYear()}年${monthLabel(row.date)}</strong><span><i class="trend-swatch balance"></i>月结余<b>${balanceLabel}</b></span></span></button>`;
  }).join("");
  return `<div class="trend-chart" role="group" aria-label="近六个月月结余趋势，正数表示收入高于支出，负数表示支出高于收入"><div class="trend-y-axis" aria-hidden="true">${labels}</div><div class="trend-plot"><div class="trend-grid">${lines}</div><svg class="trend-lines" viewBox="0 0 600 1000" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="trend-area-gradient" x1="0" y1="0" x2="0" y2="1000" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#168b70" stop-opacity=".18"></stop><stop offset="1" stop-color="#168b70" stop-opacity="0"></stop></linearGradient></defs><path class="trend-area" d="${areaPath}" fill="url(#trend-area-gradient)"></path><path class="trend-line balance" data-points="6" pathLength="1" d="${linePath}"></path></svg><div class="trend-months">${months}</div></div></div>`;
}

function categoriesSummary(records) {
  const grouped = new Map();
  for (const item of records) {
    if (!expenseCategories.includes(item.category)) continue;
    const entry = grouped.get(item.category) ?? { cents: 0, count: 0 };
    entry.cents += centsOf(item);
    entry.count += 1;
    grouped.set(item.category, entry);
  }
  return expenseCategories.map(name => {
    const data = grouped.get(name) ?? { cents: 0, count: 0 };
    return [name, data.cents / 100, data.count];
  }).sort((a, b) => b[1] - a[1]);
}
function transactionMarkup(item, deletable = true) {
  const sign = item.type === "income" ? "+" : "−";
  const category = item.type === "income" ? "收入" : item.category;
  const tone = item.type === "income" ? "income" : categoryTones[category] ?? "";
  const note = item.note ? `${escapeHtml(item.note)} · ` : "";
  return `<div class="transaction-row"><div class="transaction-content"><div class="transaction-symbol ${tone}">${categoryIcon(category)}</div><div class="transaction-copy"><div class="transaction-name">${escapeHtml(category)}</div><div class="transaction-note">${note}${item.date.slice(5)}</div></div><div class="transaction-trailing"><div class="transaction-amount ${item.type}">${sign}￥${formatMoney(item.amount)}</div></div></div>${deletable ? `<button type="button" class="delete-button" data-delete="${escapeHtml(item.id)}" aria-label="删除${escapeHtml(category)}账单" title="删除账单"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-trash"></use></svg></button>` : ""}</div>`;
}
function renderTransactions() {
  const all = byDateDescending(monthRecords(monthDate));
  const filtered = all.filter(item => activeFilter === "all" || item.type === activeFilter || (item.type === "expense" && item.category === activeFilter));
  const groups = new Map();
  for (const item of filtered) { if (!groups.has(item.date)) groups.set(item.date, []); groups.get(item.date).push(item); }
  const groupMarkup = [...groups.entries()].map(([date, items]) => {
    const inTotal = totalFor(items, "income");
    const outTotal = totalFor(items, "expense");
    const summary = [outTotal ? `支出 ￥${formatMoney(outTotal)}` : "", inTotal ? `收入 ￥${formatMoney(inTotal)}` : ""].filter(Boolean).join("　·　");
    return `<section class="day-group"><div class="day-heading"><span>${prettyDate(date)}</span><span class="day-total">${summary}</span></div><div class="recent-list">${items.map(item => transactionMarkup(item)).join("")}</div></section>`;
  }).join("");
  const expense = totalFor(filtered, "expense");
  const income = totalFor(filtered, "income");
  return `<section class="summary" aria-label="本月账单"><div class="summary-label">${monthLabel(monthDate)}账单</div><div class="main-amount">${filtered.length}<span>笔记录</span></div><div class="summary-foot">支出 ￥${formatMoney(expense)}　·　收入 ￥${formatMoney(income)}</div></section><div class="filter-row" role="group" aria-label="筛选账单"><button class="filter-chip ${activeFilter === "all" ? "active" : ""}" data-filter="all">全部</button>${expenseCategories.map(category => `<button class="filter-chip ${activeFilter === category ? "active" : ""}" data-filter="${category}">${category}</button>`).join("")}<button class="filter-chip ${activeFilter === "income" ? "active" : ""}" data-filter="income">收入</button></div>${groupMarkup || emptyState("这个月还没有账单", "记一笔，开始本月记录。", true)}`;
}

function bindSwipeRows() {
  let gesture = null;
  screen.querySelectorAll(".transaction-row").forEach(row => {
    row.addEventListener("pointerdown", event => {
      if (event.target.closest(".delete-button")) return;
      gesture = { row, startX: event.clientX, startY: event.clientY, horizontal: false };
    });
    row.addEventListener("pointermove", event => {
      if (!gesture || gesture.row !== row) return;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (!gesture.horizontal && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) gesture.horizontal = true;
      if (!gesture.horizontal) return;
      row.style.setProperty("--row-offset", `${Math.max(-72, Math.min(0, dx))}px`);
    });
    const finish = event => {
      if (!gesture || gesture.row !== row) return;
      if (gesture.horizontal) {
        const dx = event.clientX - gesture.startX;
        if (dx < -48) {
          screen.querySelectorAll(".transaction-row.revealed").forEach(openRow => openRow.classList.remove("revealed"));
          row.classList.add("revealed");
        } else {
          row.classList.remove("revealed");
        }
        row.style.removeProperty("--row-offset");
      }
      gesture = null;
    };
    row.addEventListener("pointerup", finish);
    row.addEventListener("pointercancel", finish);
  });
}
function emptyState(title, copy, withAction = false) {
  return `<div class="empty-state"><div class="empty-icon">＋</div><p>${escapeHtml(title)}<br>${escapeHtml(copy)}</p>${withAction ? `<button data-add>记一笔</button>` : ""}</div>`;
}
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }

let sheetOpenFrame = 0;
function showPanel(name) {
  const panels = {
    entry: document.querySelector("#entry-panel"),
    settings: document.querySelector("#settings-panel"),
    text: document.querySelector("#text-panel")
  };
  Object.entries(panels).forEach(([panelName, node]) => { node.hidden = panelName !== name; });
  document.querySelector("#sheet-title").textContent = name === "settings" ? "数据与设置" : name === "text" ? textPanelTitle : "记一笔";
}

function openSheet() {
  const sheet = document.querySelector("#entry-sheet");
  const backdrop = document.querySelector("#sheet-backdrop");
  if (sheet.hidden) sheetTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  clearTimeout(closeSheetTimeout);
  sheet.hidden = false;
  backdrop.hidden = false;
  document.body.classList.add("sheet-open");
  cancelAnimationFrame(sheetOpenFrame);
  sheetOpenFrame = requestAnimationFrame(() => { backdrop.classList.add("visible"); sheet.classList.add("open"); });
  document.body.style.overflow = "hidden";
}

function closeSheet() {
  cancelAnimationFrame(sheetOpenFrame);
  const sheet = document.querySelector("#entry-sheet");
  const backdrop = document.querySelector("#sheet-backdrop");
  sheet.classList.remove("open", "dragging");
  sheet.style.removeProperty("transform");
  backdrop.classList.remove("visible");
  document.body.classList.remove("sheet-open");
  document.body.style.overflow = "";
  closeSheetTimeout = window.setTimeout(() => {
    if (sheet.classList.contains("open")) return;
    sheet.hidden = true;
    backdrop.hidden = true;
    showPanel("entry");
    resetEntryForm();
    sheetTrigger?.focus({ preventScroll: true });
    sheetTrigger = null;
  }, 430);
}

function openEntrySheet(type = "expense") {
  showPanel("entry");
  activeType = "expense";
  selectedCategory = expenseCategories[0];
  amountRaw = "";
  document.querySelector("#entry-form").reset();
  document.querySelector("#date-input").value = defaultEntryDate();
  document.querySelector("#amount-input").value = "";
  setEntryType(type);
  updateSaveState();
  openSheet();
  window.setTimeout(() => document.querySelector("#entry-sheet.open #amount-input")?.focus({ preventScroll: true }), 200);
}

function setEntryType(type) {
  activeType = type === "income" ? "income" : "expense";
  const isExpense = activeType === "expense";
  const typeSwitch = document.querySelector(".type-switch");
  typeSwitch.dataset.type = activeType;
  typeSwitch.querySelectorAll(".type-option").forEach(button => {
    const selected = button.dataset.type === activeType;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  if (isExpense && !expenseCategories.includes(selectedCategory)) selectedCategory = expenseCategories[0];
  if (!isExpense) selectedCategory = "";
  document.querySelector(".category-field").hidden = !isExpense;
  document.querySelector("#category-options").innerHTML = (isExpense ? expenseCategories : []).map(category => `<button type="button" class="category-option ${category === selectedCategory ? "selected" : ""}" data-category="${category}" aria-label="${category}" aria-pressed="${category === selectedCategory}"><span class="category-option-mark">${categoryIcon(category)}</span><span>${category}</span></button>`).join("");
}

function sanitizeAmount(value) {
  const cleaned = value.replace(/[^\d.]/g, "");
  const dot = cleaned.indexOf(".");
  const integer = (dot < 0 ? cleaned : cleaned.slice(0, dot)).slice(0, 7);
  const decimals = dot < 0 ? "" : cleaned.slice(dot + 1).replace(/\./g, "").slice(0, 2);
  if (dot < 0) return integer;
  return `${integer || "0"}.${decimals}`;
}

function updateSaveState() {
  const amount = Number(document.querySelector("#amount-input").value);
  document.querySelector(".save-button").classList.toggle("is-empty", !Number.isFinite(amount) || amount <= 0);
}

function pressKey(key) {
  if (key === "back") amountRaw = amountRaw.slice(0, -1);
  else if (key === ".") {
    if (!amountRaw.includes(".")) amountRaw = amountRaw ? `${amountRaw}.` : "0.";
  } else {
    amountRaw = sanitizeAmount(amountRaw === "0" ? key : `${amountRaw}${key}`);
  }
  const input = document.querySelector("#amount-input");
  input.value = amountRaw;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  updateSaveState();
  try { navigator.vibrate?.(6); } catch {}
}

function addRecord(formData) {
  const amount = Number(formData.get("amount"));
  const date = String(formData.get("date") || defaultEntryDate());
  if (!Number.isFinite(amount) || amount <= 0 || !date) {
    const button = document.querySelector(".save-button");
    button.classList.remove("shake");
    requestAnimationFrame(() => button.classList.add("shake"));
    return;
  }
  const amountFen = Math.round(amount * 100);
  const record = { id: uid(), type: activeType, amount: amountFen / 100, amountFen, category: activeType === "income" ? "" : selectedCategory, date, note: String(formData.get("note") ?? "").trim(), createdAt: new Date().toISOString() };
  if (!saveLedger([record, ...ledger])) return;
  monthDate.setFullYear(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, 1);
  closeSheet();
  showToast("账单已保存");
  render();
}
function deleteRecord(id) {
  const record = ledger.find(item => item.id === id);
  if (!record) return;
  if (!saveLedger(ledger.filter(item => item.id !== id))) return;
  undoRecord = record;
  render();
  showToast("账单已删除　撤销", 3400, () => {
    if (undoRecord?.id === id && saveLedger([undoRecord, ...ledger])) { undoRecord = null; render(); showToast("已恢复账单"); }
  });
}
function showToast(message, duration = 1900, onUndo = null) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  toast.onclick = onUndo;
  toast.style.pointerEvents = onUndo ? "auto" : "none";
  clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => { toast.classList.remove("show"); toast.onclick = null; undoRecord = null; }, duration);
}
function openSettings() {
  showPanel("settings");
  document.querySelector(".settings-about span:first-child").textContent = `简账 ${APP_VERSION}`;
  const usage = storageUsage();
  const quotaWarn = usage > 4.5 * 1024 * 1024 ? " 已接近存储上限，建议先导出完整备份。" : "";
  document.querySelector(".settings-copy").textContent = `账单保存在本机（配额约 5 MB，当前已用 ${humanBytes(usage)}）。${quotaWarn}另有自动本地备份：浏览器数据被意外清除时，重新打开可自动恢复。`;
  openSheet();
}

function resetEntryForm() {
  document.querySelector("#entry-form").reset();
  document.querySelector("#date-input").value = defaultEntryDate();
  document.querySelector("#amount-input").value = "";
  document.querySelector("#note-input").value = "";
  amountRaw = "";
  selectedCategory = expenseCategories[0];
  setEntryType("expense");
  updateSaveState();
}

function bindEntryForm() {
  document.querySelector("#entry-form").addEventListener("submit", event => { event.preventDefault(); addRecord(new FormData(event.currentTarget)); });
  document.querySelector("#entry-form").addEventListener("click", event => {
    const typeButton = event.target.closest(".type-option");
    if (typeButton) { setEntryType(typeButton.dataset.type); return; }
    const categoryButton = event.target.closest(".category-option");
    if (categoryButton) {
      selectedCategory = categoryButton.dataset.category;
      document.querySelectorAll(".category-option").forEach(option => {
        const selected = option === categoryButton;
        option.classList.toggle("selected", selected);
        option.setAttribute("aria-pressed", String(selected));
      });
      return;
    }
    const keypadButton = event.target.closest("[data-key]");
    if (keypadButton) pressKey(keypadButton.dataset.key);
  });
}
function defaultEntryDate() {
  const lastDay = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate();
  return dateKey(new Date(monthDate.getFullYear(), monthDate.getMonth(), Math.min(today.getDate(), lastDay)));
}
function exportCsv() {
  const header = ["日期", "类型", "分类", "金额", "备注"];
  const lines = [header, ...byDateDescending(ledger).map(item => [item.date, item.type === "income" ? "收入" : "支出", item.category, item.amount, item.note])];
  const csv = "\uFEFF" + lines.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
  openTextView("导出 CSV", csv, `简账-${monthKey(today)}.csv`, "text/csv;charset=utf-8");
}
function buildBackup() {
  return { app: "jianzhang", format: "backup", version: 2, exportedAt: new Date().toISOString(), count: ledger.length, records: ledger };
}
function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("不是有效的 JSON 文本"); }
  const records = Array.isArray(data) ? data : data?.records;
  if (!Array.isArray(records)) throw new Error("备份内容缺少账单记录");
  const valid = records.filter(item => item && typeof item === "object" && typeof item.id === "string" && (item.type === "expense" || item.type === "income") && Number.isFinite(Number(item.amount)) && Number(item.amount) > 0 && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && typeof (item.category ?? "") === "string" && typeof (item.note ?? "") === "string").map(item => {
    const explicitFen = Number(item.amountFen);
    const amountFen = Number.isSafeInteger(explicitFen) && explicitFen > 0 ? explicitFen : Math.round(Number(item.amount) * 100);
    return {
      id: item.id,
      type: item.type,
      amount: amountFen / 100,
      amountFen,
      category: item.type === "income" ? "" : item.category,
      date: item.date,
      note: String(item.note ?? ""),
      createdAt: item.createdAt ?? new Date().toISOString(),
      ...(item.sample === true ? { sample: true, sampleVersion: item.sampleVersion ?? 3 } : {}),
      ...(item.auto === true ? { auto: true, autoSource: item.autoSource, autoEventId: item.autoEventId, ...(item.autoKind ? { autoKind: item.autoKind } : {}) } : {})
    };
  });
  if (!valid.length) throw new Error("备份中没有有效的账单记录");
  return { records: valid, skipped: records.length - valid.length };
}
function openTextView(title, text, filename, mime) {
  textPanelTitle = title;
  exportTextValue = text;
  exportFilename = filename;
  exportMime = mime;
  showPanel("text");
  document.querySelector(".export-textarea[aria-label='导出内容']").hidden = false;
  document.querySelector(".export-textarea[aria-label='导出内容']").value = text;
  document.querySelector("#export-actions").hidden = false;
  document.querySelector("#import-controls").hidden = true;
  document.querySelector("#text-panel-copy").hidden = true;
  openSheet();
}
function exportBackup() {
  openTextView("导出完整备份", JSON.stringify(buildBackup(), null, 2), `简账备份-${dateKey(today)}.json`, "application/json");
}
function openImport() {
  textPanelTitle = "导入备份";
  showPanel("text");
  document.querySelector(".export-textarea[aria-label='导出内容']").hidden = true;
  document.querySelector("#export-actions").hidden = true;
  document.querySelector("#import-controls").hidden = false;
  document.querySelector("#text-panel-copy").hidden = false;
  document.querySelector("#text-panel-copy").textContent = "粘贴备份 JSON 文本，或选择备份文件。导入将覆盖当前全部账单，建议先导出备份。";
  document.querySelector("#import-text").value = "";
  openSheet();
}
function runImport(text) {
  let parsed;
  try { parsed = parseBackup(text); } catch (error) { showToast(error.message); return false; }
  const { records, skipped } = parsed;
  const proceed = window.confirm(`将导入 ${records.length} 条账单，覆盖当前 ${ledger.length} 条${skipped ? `（跳过 ${skipped} 条无效记录）` : ""}。是否继续？`);
  if (!proceed) return false;
  if (!saveLedger(records)) return false;
  closeSheet();
  render();
  showToast(`已导入 ${records.length} 条账单`);
  return true;
}
function storageUsage() {
  try { return (localStorage.getItem(STORAGE_KEY) ?? "").length * 2; } catch { return 0; }
}
function humanBytes(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/* ---- WeChat payment auto-bookkeeping (Android native plugin) ---- */
const capacitorNative = window.Capacitor;
const isNativePlatform = typeof capacitorNative?.isNativePlatform === "function"
  ? capacitorNative.isNativePlatform()
  : capacitorNative?.isNativePlatform === true;
let autoBookPlugin = null;
if (isNativePlatform) {
  try {
    autoBookPlugin = typeof capacitorNative.registerPlugin === "function"
      ? capacitorNative.registerPlugin("AutoBook")
      : capacitorNative.Plugins?.AutoBook ?? null;
  } catch (error) {
    console.info("AutoBook plugin is unavailable", error);
  }
}
let autoBookStatus = null;
let autoBookSyncTimer = 0;
let autoBookSyncing = false;
let autoBookTestRunning = false;
let lastAutoBookStatusKey = "";
const AUTO_BOOK_TEST_TIMEOUT_MS = 8000;
const AUTO_BOOK_TEST_POLL_MS = 200;

function autoBookDiag(tag, message) {
  const text = typeof message === "string" ? message : JSON.stringify(message);
  console.info(`[AutoBookDiag:${tag}]`, text);
  if (!autoBookPlugin || typeof autoBookPlugin.logDiagnostic !== "function") return Promise.resolve();
  try {
    return Promise.resolve(autoBookPlugin.logDiagnostic({ tag, message: text }))
      .catch(error => console.warn("[AutoBookDiag] native log failed", error));
  } catch (error) {
    console.warn("[AutoBookDiag] native log failed", error);
    return Promise.resolve();
  }
}

function autoBookErrorText(error) {
  if (!error) return "unknown error";
  const code = typeof error.code === "string" && error.code ? `${error.code}: ` : "";
  return `${code}${typeof error.message === "string" ? error.message : String(error)}`;
}

function setAutoBookVisible(visible) {
  const group = document.querySelector("#autobook-group");
  const hint = document.querySelector("#autobook-hint");
  if (group) group.hidden = !visible;
  if (hint) hint.hidden = !visible;
}

async function refreshAutoBookStatus() {
  if (!autoBookPlugin) return;
  const statusNode = document.querySelector("#autobook-status");
  const keepNode = document.querySelector("#autobook-keepalive-status");
  const hintNode = document.querySelector("#autobook-hint");
  try {
    const status = await autoBookPlugin.getStatus();
    autoBookStatus = status;
    const statusKey = `${status.granted === true}|${status.connected === true}|${status.pending ?? 0}|${status.keepAlive === true}`;
    if (statusKey !== lastAutoBookStatusKey) {
      lastAutoBookStatusKey = statusKey;
      autoBookDiag("STATUS", `granted=${status.granted === true} connected=${status.connected === true} pending=${status.pending ?? 0} keepAlive=${status.keepAlive === true} supported=${status.supported}`);
    }
    if (statusNode) {
      if (!status.granted) statusNode.textContent = "未开启 ›";
      else if (!status.connected) statusNode.textContent = "已授权，待连接 ›";
      else statusNode.textContent = status.pending > 0 ? `已连接 · ${status.pending}笔待入账 ›` : "已连接 ›";
    }
    if (keepNode) keepNode.textContent = status.keepAlive ? "已开启 ›" : "未开启 ›";
    if (hintNode) {
      if (!status.granted) {
        hintNode.textContent = "点击上方按钮，在系统“通知使用权”中开启简账。开启后，微信支付和微信收款通知会自动记一笔。";
      } else if (!status.connected) {
        hintNode.textContent = "已授权，系统正在连接监听服务。若长时间未连接，请重新打开简账或检查系统设置。";
      } else if (!status.keepAlive) {
        hintNode.textContent = "监听已连接。华为手机建议开启“后台常驻运行”，并在应用启动管理中允许简账后台活动。";
      } else {
        hintNode.textContent = "监听与后台常驻已开启。请保持微信支付/收款助手通知可见，不要隐藏通知内容。";
      }
    }
  } catch (error) {
    if (statusNode) statusNode.textContent = "状态未知 ›";
    console.warn("Could not read auto-bookkeeping status", error);
    autoBookDiag("ERROR", `getStatus failed: ${autoBookErrorText(error)}`);
  }
}

async function ackAutoBookEvents(ids, when) {
  if (!ids.length) return true;
  try {
    await autoBookPlugin.ack({ ids });
    autoBookDiag("SYNC", `ack ok when=${when} ids=${ids.length}`);
    return true;
  } catch (error) {
    autoBookDiag("ERROR", `ack failed when=${when} ids=${ids.length}: ${autoBookErrorText(error)}`);
    return false;
  }
}

async function syncAutoBook() {
  if (!autoBookPlugin || autoBookSyncing) return 0;
  autoBookSyncing = true;
  try {
    const result = await autoBookPlugin.getPending();
    const events = Array.isArray(result?.events) ? result.events : [];
    if (!events.length) return 0;
    autoBookDiag("SYNC", `pending received events=${events.length} ledgerBefore=${ledger.length} kinds=${events.map(event => `${event?.direction ?? "?"}/${event?.kind ?? "?"}/${event?.amountFen ?? "?"}`).join(",")}`);
    const known = new Set(ledger.map(item => item.autoEventId).filter(Boolean));
    const records = [];
    const ackIds = new Set();
    for (const event of events) {
      const eventId = typeof event?.eventId === "string" ? event.eventId : "";
      if (!eventId) {
        autoBookDiag("SYNC", "skip event without eventId");
        continue;
      }
      if (known.has(eventId)) {
        autoBookDiag("SYNC", `skip alreadySaved event=${eventId.slice(0, 12)}`);
        ackIds.add(eventId);
        continue;
      }
      const amountFen = Number(event.amountFen);
      const timestamp = Number(event.timestamp);
      const date = new Date(timestamp);
      if (!Number.isSafeInteger(amountFen) || amountFen <= 0 || !Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
        autoBookDiag("SYNC", `skip invalid event=${eventId.slice(0, 12)} amountFen=${amountFen} timestamp=${timestamp}`);
        continue;
      }
      const refund = event.kind === "refund";
      const direction = refund || event.direction === "income" ? "income" : "expense";
      const note = refund ? "微信退款" : direction === "income" ? "微信收款" : "微信自动记账";
      records.push({
        id: uid(),
        type: direction,
        amount: amountFen / 100,
        amountFen,
        category: direction === "income" ? "" : "其他",
        date: dateKey(date),
        note,
        createdAt: date.toISOString(),
        auto: true,
        autoSource: "wechat-notification",
        autoEventId: eventId,
        ...(refund ? { autoKind: "refund" } : {})
      });
      known.add(eventId);
      ackIds.add(eventId);
    }

    const ids = [...ackIds];
    if (!records.length) {
      await ackAutoBookEvents(ids, "no-new-records");
      return 0;
    }
    records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const ledgerBefore = ledger.length;
    if (!saveLedger([...records, ...ledger])) {
      autoBookDiag("ERROR", `saveLedger failed records=${records.length}; events left pending for retry`);
      return 0;
    }
    autoBookDiag("SYNC", `saveLedger ok records=${records.length} ledgerBefore=${ledgerBefore} ledgerAfter=${ledger.length} newRecords=${records.map(item => `${item.type}/${item.amountFen}`).join(",")}`);
    await ackAutoBookEvents(ids, "afterSave");
    render();
    showToast(`已自动记账 ${records.length} 笔`);
    return records.length;
  } catch (error) {
    console.warn("Auto-bookkeeping sync failed", error);
    autoBookDiag("ERROR", `syncAutoBook failed: ${autoBookErrorText(error)}`);
    return 0;
  } finally {
    autoBookSyncing = false;
  }
}

function startAutoBookPolling() {
  if (!autoBookPlugin || autoBookSyncTimer) return;
  autoBookSyncTimer = window.setInterval(async () => {
    const added = await syncAutoBook();
    if (added) await refreshAutoBookStatus();
  }, 2500);
}

async function initAutoBook() {
  if (!autoBookPlugin) return;
  setAutoBookVisible(true);
  autoBookDiag("JS", `init version=${APP_VERSION} native=${isNativePlatform} platform=${typeof capacitorNative?.getPlatform === "function" ? capacitorNative.getPlatform() : "unknown"}`);
  if (typeof autoBookPlugin.startDiagnosticServer === "function") {
    try {
      const server = await autoBookPlugin.startDiagnosticServer();
      autoBookDiag("JS", `diagnostic server running=${server?.running === true} port=${server?.port ?? "?"}`);
    } catch (error) {
      autoBookDiag("ERROR", `startDiagnosticServer failed: ${autoBookErrorText(error)}`);
    }
  }
  await refreshAutoBookStatus();
  await syncAutoBook();
  await refreshAutoBookStatus();
  startAutoBookPolling();
}

function setAutoBookTestFeedback(status, message, state) {
  const statusNode = document.querySelector("#autobook-test-status");
  const resultNode = document.querySelector("#autobook-test-result");
  if (statusNode) statusNode.textContent = status;
  if (resultNode) {
    resultNode.textContent = message;
    resultNode.dataset.state = state;
    resultNode.hidden = !message;
  }
}

async function waitForConnectionTestResult(token, timeoutMs = AUTO_BOOK_TEST_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await autoBookPlugin.getConnectionTestStatus({ token });
    if (result?.valid === false) throw new Error("测试状态已失效，请重新点击测试。");
    if (result?.detected === true) return result;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise(resolve => window.setTimeout(resolve, Math.min(AUTO_BOOK_TEST_POLL_MS, remaining)));
  }
  return null;
}

document.querySelector("#autobook-test")?.addEventListener("click", async event => {
  if (!autoBookPlugin || autoBookTestRunning) return;
  const button = event.currentTarget;
  autoBookTestRunning = true;
  button.disabled = true;
  setAutoBookTestFeedback("发送中…", "正在发送一条本地测试通知，不会写入或修改账本。", "pending");
  autoBookDiag("TEST", "button clicked");
  try {
    const started = await autoBookPlugin.startConnectionTest();
    const token = typeof started?.token === "string" ? started.token : "";
    if (!token) throw new Error("未能创建测试通知，请重试。");
    autoBookDiag("TEST", `startConnectionTest returned tokenPrefix=${token.slice(0, 8)}`);
    setAutoBookTestFeedback("等待检测…", "测试通知已发送，正在等待简账的监听服务回执…", "pending");
    const result = await waitForConnectionTestResult(token);
    if (result?.detected === true) {
      const elapsed = Math.max(0, Math.round(Number(result.elapsedMs) || 0));
      autoBookDiag("TEST", `detected elapsedMs=${elapsed}`);
      setAutoBookTestFeedback(
        "已检测到 ›",
        `已检测到测试通知（${elapsed} 毫秒）：系统通知 → 简账监听服务连通。本次测试未写入账本。`,
        "success"
      );
      showToast("已检测到测试通知");
    } else {
      autoBookDiag("TEST", "not detected within 8000ms");
      setAutoBookTestFeedback(
        "未检测到 ›",
        "已发送测试通知，但 8 秒内没有收到监听服务回执。请确认通知使用权已开启、监听显示“已连接”，并检查系统是否允许简账发送通知。",
        "error"
      );
      showToast("未检测到测试通知，请查看说明");
    }
  } catch (error) {
    autoBookDiag("ERROR", `connection test failed: ${autoBookErrorText(error)}`);
    const message = typeof error?.message === "string" && error.message.trim()
      ? error.message.trim()
      : "测试未完成，请重试。";
    setAutoBookTestFeedback("测试未完成 ›", message, "error");
    showToast("测试未完成，请查看说明");
  } finally {
    autoBookDiag("TEST", "button re-enabled");
    autoBookTestRunning = false;
    button.disabled = false;
  }
});

document.querySelector("#open-autobook-settings")?.addEventListener("click", async () => {
  if (!autoBookPlugin) return;
  autoBookDiag("JS", "open notification-listener settings");
  try {
    await autoBookPlugin.openSettings();
    showToast("请在系统列表中开启“简账”的通知使用权");
  } catch (error) {
    autoBookDiag("ERROR", `openSettings failed: ${autoBookErrorText(error)}`);
    showToast(error?.message || "无法打开系统设置");
  }
});

document.querySelector("#autobook-keepalive")?.addEventListener("click", async () => {
  if (!autoBookPlugin) return;
  const enabled = !(autoBookStatus?.keepAlive === true);
  autoBookDiag("KEEPALIVE", `button clicked targetEnabled=${enabled} current=${autoBookStatus?.keepAlive === true}`);
  try {
    const result = await autoBookPlugin.setKeepAlive({ enabled });
    autoBookDiag("KEEPALIVE", `setKeepAlive resolved keepAlive=${result?.keepAlive === true}`);
    showToast(enabled ? "已开启后台常驻" : "已关闭后台常驻");
    window.setTimeout(() => {
      refreshAutoBookStatus().then(() => autoBookDiag("KEEPALIVE", `after refresh running=${autoBookStatus?.keepAlive === true}`));
    }, 400);
  } catch (error) {
    autoBookDiag("ERROR", `setKeepAlive failed: ${autoBookErrorText(error)}`);
    showToast(typeof error?.message === "string" && error.message.trim() ? error.message : "设置失败，请重试");
  }
});

document.addEventListener("visibilitychange", () => {
  if (!autoBookPlugin || document.visibilityState !== "visible") return;
  autoBookDiag("JS", "app became visible: sync + status refresh");
  syncAutoBook().then(() => refreshAutoBookStatus()).catch(() => {});
  startAutoBookPolling();
});

async function collectAutoBookDiagnostics() {
  if (!autoBookPlugin) throw new Error("仅 Android 版支持自动记账诊断");
  const result = await autoBookPlugin.getDiagnostics();
  if (typeof result?.report !== "string") throw new Error("诊断报告格式无效");
  return result.report;
}

async function showAutoBookDiagnostics() {
  try {
    await autoBookDiag("JS", `diagnostics requested version=${APP_VERSION}`);
    const report = await collectAutoBookDiagnostics();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    openTextView("自动记账诊断", report, `简账自动记账诊断-${stamp}.json`, "application/json");
  } catch (error) {
    await autoBookDiag("ERROR", `getDiagnostics failed: ${autoBookErrorText(error)}`);
    showToast("读取诊断失败，请重试");
  }
}

document.querySelector("#autobook-diagnostics")?.addEventListener("click", showAutoBookDiagnostics);

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("zh-CN", { weekday: "long", month: "long", day: "numeric" }).format(today);
document.querySelector("#previous-month").addEventListener("click", () => {
  monthDate.setFullYear(monthDate.getFullYear(), monthDate.getMonth() - 1, 1);
  render({ animate: true, direction: "back" });
});
document.querySelector("#next-month").addEventListener("click", () => {
  if (monthKey(monthDate) < monthKey(today)) {
    monthDate.setFullYear(monthDate.getFullYear(), monthDate.getMonth() + 1, 1);
    render({ animate: true, direction: "forward" });
  }
});
document.querySelectorAll(".nav-item[data-tab]").forEach(button => button.addEventListener("click", () => setTab(button.dataset.tab)));
document.querySelector("#add-button").addEventListener("click", () => openEntrySheet("expense"));
document.querySelector("#desktop-add").addEventListener("click", () => openEntrySheet("expense"));
document.querySelector("#settings-button").addEventListener("click", openSettings);
document.querySelector("#close-sheet").addEventListener("click", closeSheet);
document.querySelector("#sheet-backdrop").addEventListener("click", closeSheet);
bindEntryForm();

document.querySelector("#export-backup").addEventListener("click", exportBackup);
document.querySelector("#import-backup").addEventListener("click", openImport);
document.querySelector("#export-data").addEventListener("click", exportCsv);
document.querySelector("#clear-sample").addEventListener("click", () => {
  if (!saveLedger(ledger.filter(item => !item.sample))) return;
  render();
  closeSheet();
  showToast("示例账单已清除");
});
document.querySelector("#clear-all").addEventListener("click", () => {
  if (!window.confirm("删除此设备上的全部账单？此操作无法撤销。")) return;
  if (!saveLedger([])) return;
  render();
  closeSheet();
  showToast("账单已全部删除");
});
document.querySelector("#copy-text").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(exportTextValue); showToast("已复制到剪贴板"); }
  catch { document.querySelector(".export-textarea[aria-label='导出内容']").select(); showToast("已选中全部，请手动复制"); }
});
document.querySelector("#download-text").addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([exportTextValue], { type: exportMime }));
  link.download = exportFilename;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast("文件已导出");
});
document.querySelector("#pick-file").addEventListener("click", () => document.querySelector("#import-file").click());
document.querySelector("#import-file").addEventListener("change", event => {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => { document.querySelector("#import-text").value = String(reader.result).replace(/^\uFEFF/, ""); };
  reader.readAsText(file);
});
document.querySelector("#run-import").addEventListener("click", () => runImport(document.querySelector("#import-text").value));

let dragStartY = null;
const sheet = document.querySelector("#entry-sheet");
const sheetGrab = document.querySelector("#sheet-grab");
sheetGrab.addEventListener("pointerdown", event => {
  dragStartY = event.clientY;
  sheet.classList.add("dragging");
});
sheetGrab.addEventListener("pointermove", event => {
  if (dragStartY === null) return;
  const offset = Math.max(0, event.clientY - dragStartY);
  sheet.style.transform = `translate(-50%, ${offset}px)`;
  document.querySelector("#sheet-backdrop").style.opacity = String(Math.max(.2, 1 - offset / 280));
});
const finishSheetDrag = event => {
  if (dragStartY === null) return;
  const offset = event.clientY - dragStartY;
  dragStartY = null;
  sheet.classList.remove("dragging");
  sheet.style.removeProperty("transform");
  document.querySelector("#sheet-backdrop").style.removeProperty("opacity");
  if (offset > 120) closeSheet();
};
sheetGrab.addEventListener("pointerup", finishSheetDrag);
sheetGrab.addEventListener("pointercancel", finishSheetDrag);

document.addEventListener("keydown", event => {
  if (sheet.hidden) return;
  if (event.key === "Escape") {
    closeSheet();
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = [...sheet.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])")].filter(node => !node.closest("[hidden]"));
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});

let scrollFrame = 0;
document.addEventListener("scroll", () => {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    document.querySelector(".topbar").classList.toggle("scrolled", window.scrollY > 8);
    scrollFrame = 0;
  });
}, { passive: true });

(async function init() {
  const restored = await restoreMirrorIfNeeded();
  ledger = loadLedger();
  setEntryType("expense");
  render();
  if (restored) showToast("已从本地备份自动恢复数据");
  initAutoBook();
})();

window.__jianzhang = {
  buildBackupText: () => JSON.stringify(buildBackup()),
  importBackupText: text => runImport(text),
  parseBackupText: text => { try { return { ok: true, ...parseBackup(text) }; } catch (error) { return { ok: false, error: error.message }; } },
  mirrorCount: () => idbGet(MIRROR_KEY).then(value => Array.isArray(value) ? value.length : null).catch(() => null),
  syncAutoBook,
  refreshAutoBookStatus,
  waitForConnectionTestResult,
  collectAutoBookDiagnostics,
  storageUsage
};

if (!window.Capacitor?.isNativePlatform && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(error => console.info("Offline caching is unavailable", error)));
}
