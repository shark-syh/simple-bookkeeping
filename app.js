const STORAGE_KEY = "jianzhang-ledger-v1";
const MIRROR_KEY = "ledger-mirror";
const today = new Date();
const expenseCategories = ["餐饮", "购物", "交通", "娱乐"];
function categoryIcon(category) {
  const symbols = { 餐饮: "utensils", 购物: "shopping-bag", 交通: "bus-front", 娱乐: "gamepad", 收入: "income" };
  const symbol = Object.prototype.hasOwnProperty.call(symbols, category) ? symbols[category] : "history";
  return `<svg class="category-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><use href="#icon-${symbol}"></use></svg>`;
}
const categoryTones = { 餐饮: "food", 购物: "shopping", 交通: "transport", 娱乐: "leisure" };
const screen = document.querySelector("#screen");
const monthDate = new Date(today.getFullYear(), today.getMonth(), 1);
let activeTab = "overview";
let activeFilter = "all";
let activeType = "expense";
let selectedCategory = expenseCategories[0];
let toastTimeout;
let undoRecord = null;
let sheetTrigger = null;

function monthKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`; }
function dateKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function shiftMonth(date, amount) { return new Date(date.getFullYear(), date.getMonth() + amount, 1); }
function formatMoney(amount, decimals = 2) {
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
function totalFor(records, type) {
  const cents = records.reduce((sum, item) => sum + (item.type === type ? Math.round(item.amount * 100) : 0), 0);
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
  document.querySelector("#next-month").style.opacity = monthKey(monthDate) >= monthKey(today) ? ".35" : "1";
}
function setTab(tab) {
  activeTab = tab;
  window.scrollTo(0, 0);
  document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("selected", button.dataset.tab === tab));
  render();
}
function render() {
  updateMonthHeader();
  screen.classList.toggle("transactions-view", activeTab === "transactions");
  screen.innerHTML = activeTab === "overview" ? renderOverview() : renderTransactions();
  screen.style.animation = "none";
  requestAnimationFrame(() => { screen.style.animation = ""; });
  screen.querySelectorAll("[data-month]").forEach(button => button.addEventListener("click", () => {
    const [year, month] = button.dataset.month.split("-").map(Number);
    monthDate.setFullYear(year, month - 1, 1);
    activeTab = "overview";
    setTab("overview");
  }));
  screen.querySelectorAll("[data-delete]").forEach(button => button.addEventListener("click", () => deleteRecord(button.dataset.delete)));
  screen.querySelectorAll("[data-filter]").forEach(button => button.addEventListener("click", () => { activeFilter = button.dataset.filter; render(); }));
  screen.querySelectorAll("[data-show-transactions]").forEach(button => button.addEventListener("click", () => { activeFilter = "all"; setTab("transactions"); }));
  screen.querySelectorAll("[data-add]").forEach(button => button.addEventListener("click", openEntrySheet));
  screen.querySelectorAll("[data-category-filter]").forEach(button => button.addEventListener("click", () => {
    activeFilter = button.dataset.categoryFilter;
    setTab("transactions");
  }));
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
  const chart = renderChart(monthDate);
  const categoryTotals = categoriesSummary(records.filter(item => item.type === "expense"));
  const latest = byDateDescending(records).slice(0, 5);
  return `
    <section class="summary" aria-label="月度收支">
      <div class="summary-label"><span class="dot"></span>本月支出${hasSample ? '<span class="demo-flag">含示例</span>' : ""}</div>
      <div class="main-amount">${money(expense)}</div>
      <div class="summary-foot">${expense === 0 ? "还没有支出记录" : difference === null ? "上月无支出记录" : `${difference > 0 ? "较上月增加" : difference < 0 ? "较上月减少" : "与上月持平"} ${Math.abs(difference).toFixed(1)}%`}</div>
    </section>
    <section class="comparison" aria-label="收入与结余">
      <div class="comparison-cell"><div class="metric-label"><span class="dot income-dot"></span>本月收入</div><div class="metric-value" style="color:var(--mint)">${money(income)}</div></div>
      <div class="comparison-cell"><div class="metric-label"><span class="dot balance-dot"></span>本月结余</div><div class="metric-value">${money(balance)}</div></div>
    </section>
    <section class="section" aria-label="支出分类">
      <div class="section-heading"><h2>钱花在哪</h2><span class="section-action">支出占比</span></div>
      <div class="category-list">${categoryTotals.map(([name, amount, count]) => `<button type="button" class="category-item ${categoryTones[name]}" data-category-filter="${name}" aria-label="查看${name}账单，共${count}笔，${formatMoney(amount)}元"><span class="category-symbol ${categoryTones[name]}">${categoryIcon(name)}</span><span class="category-info"><span class="category-topline"><span class="category-name">${name}</span><span class="category-count">${expense ? `${Number((amount / expense * 100).toFixed(1))}% · ${count} 笔` : "0% · 0 笔"}</span></span><span class="category-track"><span class="category-progress" style="width:${expense ? amount / expense * 100 : 0}%"></span></span></span><span class="category-value">￥${formatMoney(amount)}</span></button>`).join("")}</div>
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

function renderChart(selectedMonth) {
  const dates = Array.from({ length: 6 }, (_, index) => shiftMonth(selectedMonth, index - 5));
  const values = dates.map(date => {
    const records = monthRecords(date);
    const balanceCents = records.reduce((sum, item) => {
      const cents = Math.round(Number(item.amount) * 100);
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
  const axisFormatter = new Intl.NumberFormat("zh-CN", { notation: ceiling >= 10000 ? "compact" : "standard", maximumFractionDigits: 2 });
  const axisValue = value => value > 0 ? `+${axisFormatter.format(value)}` : value < 0 ? `−${axisFormatter.format(Math.abs(value))}` : "0";
  const ticks = Array.from({ length: 5 }, (_, index) => {
    const value = ceiling - niceStep * index;
    const position = index * 25;
    return { value, position };
  });
  const labels = ticks.map(tick => `<span class="trend-y-label" style="--tick-position:${tick.position}%">${axisValue(tick.value)}</span>`).join("");
  const lines = ticks.map(tick => `<i class="trend-gridline${tick.value === 0 ? " zero" : ""}" style="--tick-position:${tick.position}%" aria-hidden="true"></i>`).join("");
  const x = index => (index + .5) / 6 * 100;
  const y = amount => (ceiling - amount) / (2 * ceiling) * 100;
  const polyline = values.map((row, index) => `${x(index)},${y(row.balance)}`).join(" ");
  const months = values.map((row, index) => {
    const selected = monthKey(row.date) === monthKey(selectedMonth);
    const tone = row.balance < 0 ? "negative" : "positive";
    const balanceLabel = row.balance > 0 ? `+${money(row.balance)}` : money(row.balance);
    return `<button class="trend-month" data-month="${monthKey(row.date)}" aria-pressed="${selected}" aria-label="${row.date.getFullYear()}年${monthLabel(row.date)}，月结余 ${balanceLabel}"><span class="trend-points" aria-hidden="true"><i class="trend-point balance-${tone}" style="--point-y:${y(row.balance)}%; --trend-delay:${index * 45}ms"></i></span><span class="trend-month-label">${row.date.getMonth() + 1}月</span><span class="trend-tooltip"><strong>${row.date.getFullYear()}年${monthLabel(row.date)}</strong><span><i class="trend-swatch balance"></i>月结余<b>${balanceLabel}</b></span></span></button>`;
  }).join("");
  return `<div class="trend-chart" role="group" aria-label="近六个月月结余趋势，正数表示收入高于支出，负数表示支出高于收入"><div class="trend-y-axis" aria-hidden="true">${labels}</div><div class="trend-plot"><div class="trend-grid">${lines}</div><svg class="trend-lines" viewBox="0 0 600 1000" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="trend-balance-gradient" x1="0" y1="0" x2="0" y2="1000" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#168b70"></stop><stop offset=".499" stop-color="#168b70"></stop><stop offset=".501" stop-color="#d7824c"></stop><stop offset="1" stop-color="#d7824c"></stop></linearGradient></defs><polyline class="trend-line balance" pathLength="1" points="${polyline}"></polyline></svg><div class="trend-months">${months}</div></div></div>`;
}

function categoriesSummary(records) {
  const grouped = new Map();
  for (const item of records) {
    if (!expenseCategories.includes(item.category)) continue;
    const entry = grouped.get(item.category) ?? { cents: 0, count: 0 };
    entry.cents += Math.round(Number(item.amount) * 100);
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
  const note = item.note ? `${escapeHtml(item.note)} · ` : "";
  return `<div class="transaction-row"><div class="transaction-symbol ${item.type}">${categoryIcon(category)}</div><div class="transaction-copy"><div class="transaction-name">${escapeHtml(category)}</div><div class="transaction-note">${note}${item.date.slice(5)}</div></div><div class="transaction-trailing"><div class="transaction-amount ${item.type}">${sign}￥${formatMoney(item.amount)}</div>${deletable ? `<button class="delete-button" data-delete="${escapeHtml(item.id)}" aria-label="删除${escapeHtml(category)}账单" title="删除账单">×</button>` : ""}</div></div>`;
}
function renderTransactions() {
  const all = byDateDescending(monthRecords(monthDate));
  const filtered = all.filter(item => activeFilter === "all" || item.type === activeFilter || (item.type === "expense" && item.category === activeFilter));
  const groups = new Map();
  for (const item of filtered) { if (!groups.has(item.date)) groups.set(item.date, []); groups.get(item.date).push(item); }
  const groupMarkup = [...groups.entries()].map(([date, items]) => {
    const inTotal = totalFor(items, "income");
    const outTotal = totalFor(items, "expense");
    const summary = [outTotal ? `支出 ￥${formatMoney(outTotal)}` : "", inTotal ? `收入 ￥${formatMoney(inTotal)}` : ""].filter(Boolean).join("　");
    return `<section class="day-group"><div class="day-heading"><span>${prettyDate(date)}</span><span class="day-total">${summary}</span></div><div class="recent-list">${items.map(item => transactionMarkup(item)).join("")}</div></section>`;
  }).join("");
  return `<section class="summary" style="padding-bottom:12px"><div class="summary-label">${monthLabel(monthDate)}账单</div><div class="main-amount" style="font-size:30px">${filtered.length}<span style="margin-left:7px;font-size:15px;font-weight:500;color:var(--muted)">笔记录</span></div></section><div class="filter-row" role="group" aria-label="筛选账单"><button class="filter-chip ${activeFilter === "all" ? "active" : ""}" data-filter="all">全部</button>${expenseCategories.map(category => `<button class="filter-chip ${activeFilter === category ? "active" : ""}" data-filter="${category}">${category}</button>`).join("")}<button class="filter-chip ${activeFilter === "income" ? "active" : ""}" data-filter="income">收入</button></div>${groupMarkup || emptyState("这个月还没有账单", "记一笔，开始本月记录。", true)}`;
}
function emptyState(title, copy, withAction = false) {
  return `<div class="empty-state"><div class="empty-icon">＋</div><p>${escapeHtml(title)}<br>${escapeHtml(copy)}</p>${withAction ? `<button data-add>记一笔</button>` : ""}</div>`;
}
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }

let sheetOpenFrame = 0;
function openSheet() {
  const sheet = document.querySelector("#entry-sheet");
  const backdrop = document.querySelector("#sheet-backdrop");
  sheetTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  sheet.hidden = false;
  backdrop.hidden = false;
  cancelAnimationFrame(sheetOpenFrame);
  sheetOpenFrame = requestAnimationFrame(() => { backdrop.classList.add("visible"); sheet.classList.add("open"); });
  document.body.style.overflow = "hidden";
}
function closeSheet() {
  cancelAnimationFrame(sheetOpenFrame);
  const sheet = document.querySelector("#entry-sheet");
  const backdrop = document.querySelector("#sheet-backdrop");
  sheet.classList.remove("open");
  backdrop.classList.remove("visible");
  document.body.style.overflow = "";
  window.setTimeout(() => {
    if (!sheet.classList.contains("open")) {
      sheet.hidden = true;
      backdrop.hidden = true;
      sheetTrigger?.focus({ preventScroll: true });
      sheetTrigger = null;
    }
  }, 370);
}
function openEntrySheet() {
  activeType = "expense";
  selectedCategory = expenseCategories[0];
  if (!document.querySelector("#amount-input")) resetEntryForm();
  document.querySelector("#entry-form").reset();
  document.querySelector("#date-input").value = defaultEntryDate();
  document.querySelector("#amount-input").value = "";
  setEntryType("expense");
  openSheet();
  window.setTimeout(() => document.querySelector("#entry-sheet.open #amount-input")?.focus({ preventScroll: true }), 200);
}
function setEntryType(type) {
  activeType = type;
  const sheet = document.querySelector("#entry-sheet");
  sheet.querySelectorAll(".type-option").forEach(button => button.classList.toggle("active", button.dataset.type === type));
  const isExpense = type === "expense";
  const entryCategories = isExpense ? expenseCategories : [];
  if (isExpense && !entryCategories.includes(selectedCategory)) selectedCategory = entryCategories[0];
  if (!isExpense) selectedCategory = "";
  document.querySelector(".category-field").hidden = !isExpense;
  document.querySelector('input[name="date"]').closest(".form-row").hidden = !isExpense;
  document.querySelector('input[name="date"]').disabled = !isExpense;
  document.querySelector('input[name="note"]').closest(".form-row").hidden = !isExpense;
  document.querySelector("#category-options").innerHTML = entryCategories.map(category => `<button type="button" class="category-option ${category === selectedCategory ? "selected" : ""}" data-category="${category}" aria-label="${category}" aria-pressed="${category === selectedCategory}"><span class="category-option-mark">${categoryIcon(category)}</span></button>`).join("");
  document.querySelectorAll(".category-option").forEach(button => button.addEventListener("click", () => {
    selectedCategory = button.dataset.category;
    document.querySelectorAll(".category-option").forEach(option => { const selected = option === button; option.classList.toggle("selected", selected); option.setAttribute("aria-pressed", String(selected)); });
  }));
}
function addRecord(formData) {
  const amount = Number(formData.get("amount"));
  const date = activeType === "income" ? defaultEntryDate() : String(formData.get("date"));
  if (!Number.isFinite(amount) || amount <= 0 || !date) return;
  const record = { id: uid(), type: activeType, amount: Math.round(amount * 100) / 100, category: activeType === "income" ? "" : selectedCategory, date, note: activeType === "income" ? "" : String(formData.get("note") ?? "").trim(), createdAt: new Date().toISOString() };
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
  document.querySelector("#sheet-title").textContent = "数据与设置";
  const usage = storageUsage();
  const quotaWarn = usage > 4.5 * 1024 * 1024 ? " 已接近存储上限，建议先导出完整备份。" : "";
  document.querySelector("#entry-form").innerHTML = `<div class="settings-content"><p class="settings-copy">账单保存在本机（配额约 5 MB，当前已用 ${humanBytes(usage)}）。${quotaWarn}另有自动本地备份：浏览器数据被意外清除时，重新打开可自动恢复。</p><button type="button" class="settings-action" id="export-backup">导出完整备份 (JSON)</button><button type="button" class="settings-action" id="import-backup">导入备份</button><button type="button" class="settings-action" id="export-data">导出账单 CSV</button><button type="button" class="settings-action" id="clear-sample">清除示例账单</button><button type="button" class="settings-action danger" id="clear-all">删除全部账单</button></div>`;
  openSheet();
  document.querySelector("#export-backup").addEventListener("click", exportBackup);
  document.querySelector("#import-backup").addEventListener("click", openImport);
  document.querySelector("#export-data").addEventListener("click", exportCsv);
  document.querySelector("#clear-sample").addEventListener("click", () => {
    if (!saveLedger(ledger.filter(item => !item.sample))) return;
    resetEntryForm(); render(); closeSheet(); showToast("示例账单已清除");
  });
  document.querySelector("#clear-all").addEventListener("click", () => {
    if (!window.confirm("删除此设备上的全部账单？此操作无法撤销。")) return;
    if (!saveLedger([])) return;
    resetEntryForm(); render(); closeSheet(); showToast("账单已全部删除");
  });
}
function resetEntryForm() {
  document.querySelector("#sheet-title").textContent = "记一笔";
  document.querySelector("#entry-form").innerHTML = `<div class="type-switch" role="group" aria-label="账单类型"><button type="button" class="type-option active expense" data-type="expense">支出</button><button type="button" class="type-option income" data-type="income">收入</button></div><label class="amount-field"><span>金额</span><span class="amount-input-wrap"><span>￥</span><input id="amount-input" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="0.00" required /></span></label><fieldset class="category-field"><legend>分类</legend><div id="category-options" class="category-options"></div></fieldset><label class="form-row"><span>日期</span><input id="date-input" name="date" type="date" required /></label><label class="form-row"><span>备注</span><input id="note-input" name="note" type="text" maxlength="40" placeholder="添加备注" /></label><button class="save-button" type="submit">保存账单</button>`;
  bindEntryForm();
}
function bindEntryForm() {
  document.querySelectorAll(".type-option").forEach(button => button.addEventListener("click", () => setEntryType(button.dataset.type)));
  setEntryType(activeType);
  document.querySelector("#date-input").value = defaultEntryDate();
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
  const valid = records.filter(item => item && typeof item === "object" && typeof item.id === "string" && (item.type === "expense" || item.type === "income") && Number.isFinite(Number(item.amount)) && Number(item.amount) > 0 && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && typeof (item.category ?? "") === "string" && typeof (item.note ?? "") === "string").map(item => ({
    id: item.id,
    type: item.type,
    amount: Math.round(Number(item.amount) * 100) / 100,
    category: item.type === "income" ? "" : item.category,
    date: item.date,
    note: String(item.note ?? ""),
    createdAt: item.createdAt ?? new Date().toISOString(),
    ...(item.sample === true ? { sample: true, sampleVersion: item.sampleVersion ?? 3 } : {})
  }));
  if (!valid.length) throw new Error("备份中没有有效的账单记录");
  return { records: valid, skipped: records.length - valid.length };
}
function openTextView(title, text, filename, mime) {
  document.querySelector("#sheet-title").textContent = title;
  document.querySelector("#entry-form").innerHTML = `<div class="export-content"><textarea class="export-textarea" readonly aria-label="导出内容"></textarea><div class="export-actions"><button type="button" class="settings-action" id="copy-text">复制全部</button><button type="button" class="settings-action" id="download-text">下载文件</button></div></div>`;
  document.querySelector(".export-textarea").value = text;
  openSheet();
  document.querySelector("#copy-text").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); showToast("已复制到剪贴板"); }
    catch { document.querySelector(".export-textarea").select(); showToast("已选中全部，请手动复制"); }
  });
  document.querySelector("#download-text").addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: mime }));
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast("文件已导出");
  });
}
function exportBackup() {
  openTextView("导出完整备份", JSON.stringify(buildBackup(), null, 2), `简账备份-${dateKey(today)}.json`, "application/json");
}
function openImport() {
  document.querySelector("#sheet-title").textContent = "导入备份";
  document.querySelector("#entry-form").innerHTML = `<div class="export-content"><p class="settings-copy">粘贴备份 JSON 文本，或选择备份文件。导入将覆盖当前全部账单，建议先导出备份。</p><textarea class="export-textarea" id="import-text" placeholder='粘贴 {"app":"jianzhang", ...} 备份内容'></textarea><input type="file" id="import-file" accept=".json,application/json,text/plain" hidden /><div class="export-actions"><button type="button" class="settings-action" id="pick-file">选择文件</button><button type="button" class="settings-action primary" id="run-import">导入账单</button></div></div>`;
  openSheet();
  document.querySelector("#pick-file").addEventListener("click", () => document.querySelector("#import-file").click());
  document.querySelector("#import-file").addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { document.querySelector("#import-text").value = String(reader.result).replace(/^\uFEFF/, ""); };
    reader.readAsText(file);
  });
  document.querySelector("#run-import").addEventListener("click", () => runImport(document.querySelector("#import-text").value));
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

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("zh-CN", { weekday: "long", month: "long", day: "numeric" }).format(today);
document.querySelector("#previous-month").addEventListener("click", () => { monthDate.setFullYear(monthDate.getFullYear(), monthDate.getMonth() - 1, 1); render(); });
document.querySelector("#next-month").addEventListener("click", () => { if (monthKey(monthDate) < monthKey(today)) { monthDate.setFullYear(monthDate.getFullYear(), monthDate.getMonth() + 1, 1); render(); } });
document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => setTab(button.dataset.tab)));
document.querySelector("#add-button").addEventListener("click", openEntrySheet);
document.querySelector("#desktop-add").addEventListener("click", openEntrySheet);
document.querySelector("#settings-button").addEventListener("click", openSettings);
document.querySelector("#close-sheet").addEventListener("click", closeSheet);
document.querySelector("#sheet-backdrop").addEventListener("click", closeSheet);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !document.querySelector("#entry-sheet").hidden) closeSheet();
});
document.querySelectorAll(".type-option").forEach(button => button.addEventListener("click", () => setEntryType(button.dataset.type)));
document.querySelector("#entry-form").addEventListener("submit", event => { event.preventDefault(); addRecord(new FormData(event.currentTarget)); });
(async function init() {
  const restored = await restoreMirrorIfNeeded();
  ledger = loadLedger();
  setEntryType("expense");
  render();
  if (restored) showToast("已从本地备份自动恢复数据");
})();

window.__jianzhang = {
  buildBackupText: () => JSON.stringify(buildBackup()),
  importBackupText: text => runImport(text),
  parseBackupText: text => { try { return { ok: true, ...parseBackup(text) }; } catch (error) { return { ok: false, error: error.message }; } },
  mirrorCount: () => idbGet(MIRROR_KEY).then(value => Array.isArray(value) ? value.length : null).catch(() => null),
  storageUsage
};

if (!window.Capacitor?.isNativePlatform && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(error => console.info("Offline caching is unavailable", error)));
}
