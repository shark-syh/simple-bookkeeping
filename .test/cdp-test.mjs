// CDP-driven end-to-end verification for the 简账 bookkeeping PWA.
// Usage: node cdp-test.mjs <cdpPort> <appUrl>
const cdpPort = Number(process.argv[2] ?? 9223);
const appUrl = process.argv[3] ?? "http://localhost:8765/";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const shotsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "shots");
fs.mkdirSync(shotsDir, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));

class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.events = []; }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("ws error"));
    });
    this.ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
      } else {
        this.events.push(msg);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

const results = [];
let consoleErrors = [];
let pageExceptions = [];
let netFailures = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}
async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const page = targets.find(t => t.type === "page") ?? targets[0];
  if (!page) throw new Error("no page target");
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.connect();

  const rawPush = cdp.events.push.bind(cdp.events);
  cdp.events.push = function (msg) { // intercept console/exception events
    if (msg.method === "Runtime.consoleAPICalled" && (msg.params.type === "error" || msg.params.type === "warning")) {
      consoleErrors.push(msg.params.args.map(a => a.value ?? a.description ?? "").join(" "));
    }
    if (msg.method === "Runtime.exceptionThrown") {
      pageExceptions.push(msg.params.exceptionDetails?.exception?.description ?? JSON.stringify(msg.params.exceptionDetails));
    }
    if (msg.method === "Network.loadingFailed" && !msg.params.canceled) {
      netFailures.push(`${msg.params.errorText} ${msg.params.blockedReason ?? ""}`);
    }
    return rawPush(msg);
  };

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Log.enable");

  const evalJS = async (expression, awaitPromise = true) => {
    const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
    if (r.exceptionDetails) throw new Error("eval threw: " + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result.value;
  };
  const waitFor = async (expression, timeout = 8000, label = "") => {
    const start = Date.now();
    for (;;) {
      if (await evalJS(expression)) return true;
      if (Date.now() - start > timeout) { check(`waitFor ${label || expression.slice(0, 60)}`, false, "timed out"); return false; }
      await sleep(120);
    }
  };

  // ---- load ----
  await cdp.send("Page.navigate", { url: appUrl });
  await waitFor(`document.readyState === "complete" && !!document.querySelector("#screen .summary")`, 10000, "initial render");
  // ensure a clean slate for repeatable runs
  await evalJS(`new Promise(res => { const req = indexedDB.deleteDatabase('jianzhang-backup'); req.onsuccess = () => res(true); req.onerror = () => res(true); req.onblocked = () => res(true); })`);
  await evalJS(`localStorage.removeItem('jianzhang-ledger-v1'); location.reload()`);
  await waitFor(`document.readyState === "complete" && !!document.querySelector("#screen .summary")`, 10000, "fresh reload");
  consoleErrors.length = 0;
  pageExceptions.length = 0;
  await sleep(400);

  check("page title", (await evalJS("document.title")) === "简账 · 每月收支");
  check("no page exceptions on load", pageExceptions.length === 0, pageExceptions.join(" | "));
  check("no console errors on load", consoleErrors.length === 0, consoleErrors.join(" | "));

  // ---- overview initial state ----
  const ledgerLen = await evalJS("JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length");
  check("sample ledger seeded", ledgerLen === 66, `ledger=${ledgerLen}`);
  const mirrorOK = await waitFor(`window.__jianzhang.mirrorCount().then(c => c === ${ledgerLen})`, 4000, "indexeddb mirror written");
  check("indexeddb mirror backs up ledger", mirrorOK);
  const curMonth = await evalJS("document.querySelector('#year-name').textContent + '-' + document.querySelector('#month-name').textContent");
  check("month header rendered", /\d{4}-1?\d月/.test(curMonth), curMonth);
  const monthRecords = await evalJS(`(() => {
    const d = document.querySelector('#year-name').textContent + '-' + document.querySelector('#month-name').textContent.replace('月','');
    const [y, m] = d.split('-').map(Number);
    const key = y + '-' + String(m).padStart(2, '0');
    const l = JSON.parse(localStorage.getItem('jianzhang-ledger-v1'));
    const rs = l.filter(i => i.date.slice(0, 7) === key);
    return { expense: rs.filter(i => i.type === 'expense').reduce((s, i) => s + i.amount, 0),
             income: rs.filter(i => i.type === 'income').reduce((s, i) => s + i.amount, 0) };
  })()`);
  const mainAmount = await evalJS("document.querySelector('#screen .summary .main-amount').textContent");
  check("overview expense matches data", mainAmount === `￥${monthRecords.expense.toFixed(2)}`, `${mainAmount} vs ${monthRecords.expense}`);
  const metricIncome = await evalJS("document.querySelector('#screen .comparison .metric-value').textContent");
  check("overview income matches data", metricIncome === `￥${monthRecords.income.toFixed(2)}`, `${metricIncome} vs ${monthRecords.income}`);
  const balance = await evalJS("document.querySelectorAll('#screen .comparison .metric-value')[1].textContent");
  check("overview balance matches data", balance === `￥${(monthRecords.income - monthRecords.expense).toFixed(2)}`, balance);
  check("trend chart has 6 months", (await evalJS("document.querySelectorAll('#screen .trend-month').length")) === 6);
  check("category list has 4 rows", (await evalJS("document.querySelectorAll('#screen .category-item').length")) === 4);
  const recentRows = await evalJS("document.querySelectorAll('#screen .recent-list .transaction-row').length");
  check("recent list shows latest 5", recentRows === 5, `rows=${recentRows}`);

  await evalJS(`document.querySelector('#screen [data-add-type="income"]').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "income shortcut opens entry sheet");
  check("income shortcut selects income", await evalJS(`document.querySelector('.type-option[data-type="income"]').getAttribute('aria-pressed') === 'true'`));
  await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "close shortcut test sheet");
  await evalJS(`document.querySelector('#screen [data-add-type="expense"]').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "expense shortcut opens entry sheet");
  check("expense shortcut selects expense", await evalJS(`document.querySelector('.type-option[data-type="expense"]').getAttribute('aria-pressed') === 'true'`));
  await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "close expense shortcut test sheet");

  // ---- add expense ----
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "entry sheet opens");
  await evalJS(`
    for (const key of ['1', '2', '.', '3', '4']) [...document.querySelectorAll('#entry-form [data-key]')].find(button => button.dataset.key === key).click();
    document.querySelector('.category-option[data-category="交通"]').click();
  `);
  check("numeric keypad enters decimal amount", await evalJS(`document.querySelector('#amount-input').value === '12.34'`));
  await evalJS(`document.querySelector('#entry-form').requestSubmit()`);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === 67`, 3000, "expense saved");
  const savedRecord = await evalJS(`(() => { const l = JSON.parse(localStorage.getItem('jianzhang-ledger-v1')); return l[0]; })()`);
  check("expense record persisted correctly", savedRecord.amount === 12.34 && savedRecord.category === "交通" && savedRecord.type === "expense" && !!savedRecord.id && !!savedRecord.createdAt, JSON.stringify(savedRecord).slice(0, 120));
  check("toast after save", (await evalJS(`document.querySelector('#toast').textContent`)) === "账单已保存");
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "sheet closes after save");
  check("sheet closed after save", (await evalJS(`document.querySelector('#entry-sheet').hidden`)) === true);

  // ---- add income ----
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "entry sheet reopens");
  await evalJS(`
    document.querySelector('.type-option[data-type="income"]').click();
    document.querySelector('#amount-input').value = '1000';
    document.querySelector('#note-input').value = '奖金';
    document.querySelector('#entry-form').requestSubmit();
  `);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === 68`, 3000, "income saved");
  const incomeRecord = await evalJS(`(() => { const l = JSON.parse(localStorage.getItem('jianzhang-ledger-v1')); return l.find(i => i.type === 'income' && i.amount === 1000); })()`);
  check("income record persisted (no category, today's date)", !!incomeRecord && incomeRecord.category === "" && incomeRecord.date === new Date().toISOString().slice(0, 10), JSON.stringify(incomeRecord).slice(0, 120));
  check("income note is retained", incomeRecord?.note === "奖金", incomeRecord?.note ?? "missing");

  // ---- transactions tab + filters ----
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="transactions"]').click()`);
  await waitFor(`document.querySelector('#screen').classList.contains('transactions-view')`, 3000, "transactions view");
  check("transactions heading", (await evalJS(`document.querySelector('#page-heading').textContent`)) === "账单明细");
  const chipCount = await evalJS(`document.querySelectorAll('#screen .filter-chip').length`);
  check("filter chips: 全部 + 4 categories + 收入", chipCount === 6, `chips=${chipCount}`);
  await evalJS(`document.querySelector('#screen .filter-chip[data-filter="income"]').click()`);
  await sleep(150);
  const allIncome = await evalJS(`[...document.querySelectorAll('#screen .transaction-amount')].every(el => el.textContent.startsWith('+'))`);
  check("income filter shows only income", allIncome);
  const incomeRows = await evalJS(`document.querySelectorAll('#screen .transaction-row').length`);
  check("income filter row count", incomeRows === 3, `rows=${incomeRows}`);
  await evalJS(`document.querySelector('#screen .filter-chip[data-filter="餐饮"]').click()`);
  await sleep(150);
  const allFood = await evalJS(`[...document.querySelectorAll('#screen .transaction-name')].every(el => el.textContent === '餐饮')`);
  check("category filter shows only that category", allFood);
  await evalJS(`document.querySelector('#screen .filter-chip[data-filter="all"]').click()`);
  await sleep(150);

  // ---- delete + undo ----
  const beforeDel = await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`);
  await evalJS(`(() => {
    const row = document.querySelector('#screen .transaction-row');
    row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 220, clientY: 80 }));
    row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 130, clientY: 82 }));
    row.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: 130, clientY: 82 }));
  })()`);
  check("left swipe reveals delete action", await evalJS(`document.querySelector('#screen .transaction-row').classList.contains('revealed')`));
  await evalJS(`document.querySelector('#screen .delete-button').click()`);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === ${beforeDel - 1}`, 3000, "delete persists");
  check("delete toast offers undo", (await evalJS(`document.querySelector('#toast').textContent`)).includes("撤销"));
  await evalJS(`document.querySelector('#toast').click()`);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === ${beforeDel}`, 3000, "undo restores");
  check("undo restored record", (await evalJS(`document.querySelector('#toast').textContent`)) === "已恢复账单");

  // ---- month navigation ----
  await evalJS(`document.querySelector('#previous-month').click()`);
  await sleep(150);
  const prevKey = await evalJS(`(() => {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  })()`);
  const headerKey = await evalJS(`(() => {
    const [y, m] = [document.querySelector('#year-name').textContent, document.querySelector('#month-name').textContent.replace('月','')].map(Number);
    return y + '-' + String(m).padStart(2, '0');
  })()`);
  check("previous month navigation", headerKey === prevKey, `${headerKey} vs ${prevKey}`);
  const nextEnabled = await evalJS(`!document.querySelector('#next-month').disabled`);
  check("next-month enabled in past month", nextEnabled);

  // ---- trend chart month click ----
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="overview"]').click()`);
  await sleep(200);
  const selectedMarked = await evalJS(`(() => {
    const pressed = document.querySelector('#screen .trend-month[aria-pressed="true"]');
    return pressed ? pressed.dataset.month : null;
  })()`);
  check("trend chart marks selected month", selectedMarked === headerKey, `${selectedMarked} vs ${headerKey}`);
  const targetMonth = await evalJS(`document.querySelectorAll('#screen .trend-month')[0].dataset.month`);
  await evalJS(`document.querySelectorAll('#screen .trend-month')[0].click()`);
  await sleep(200);
  const backKey = await evalJS(`(() => {
    const [y, m] = [document.querySelector('#year-name').textContent, document.querySelector('#month-name').textContent.replace('月','')].map(Number);
    return y + '-' + String(m).padStart(2, '0');
  })()`);
  const todayKey = await evalJS(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); })()`);
  check("trend chart click jumps to month", backKey === targetMonth, `${backKey} vs ${targetMonth}`);
  check("trend click returns to overview tab", (await evalJS(`document.querySelector('#page-heading').textContent`)) === "收支总览");

  // ---- CSV export via text view ----
  await evalJS(`document.querySelector('#settings-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden && document.querySelector('#export-data')`, 3000, "settings sheet opens");
  check("settings heading", (await evalJS(`document.querySelector('#sheet-title').textContent`)) === "数据与设置");
  check("settings shows storage usage", (await evalJS(`document.querySelector('.settings-copy').textContent`)).includes("已用"));
  check("settings shows app version", (await evalJS(`document.querySelector('#settings-panel').textContent`)).includes("2.0.0"));
  await evalJS(`document.querySelector('#export-data').click()`);
  await sleep(300);
  const csvText = (await evalJS(`document.querySelector('.export-textarea').value`)).replace(/\r\n/g, "\n");
  const csvLines = csvText.split("\n").filter(Boolean);
  check("CSV has BOM + header", csvText.charCodeAt(0) === 65279 && csvLines[0].replace(/^\uFEFF/, "").startsWith('"日期","类型"'), csvLines[0]?.slice(0, 40) ?? "empty");
  check("CSV line count = records + header", csvLines.length === (await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`)) + 1, `lines=${csvLines.length}`);

  // ---- JSON backup export / import ----
  await evalJS(`document.querySelector('#close-sheet').click()`);
  await sleep(500);
  await evalJS(`document.querySelector('#settings-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden && document.querySelector('#export-backup')`, 3000, "settings reopens for backup export");
  await evalJS(`document.querySelector('#export-backup').click()`);
  await sleep(300);
  const backupText = await evalJS(`document.querySelector('.export-textarea').value`);
  const backupData = JSON.parse(backupText);
  const backupCount = await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`);
  check("JSON backup envelope", backupData.app === "jianzhang" && backupData.format === "backup" && backupData.version === 2, JSON.stringify({ app: backupData.app, format: backupData.format, version: backupData.version }));
  check("JSON backup record count matches ledger", backupData.count === backupCount && backupData.records.length === backupCount, `count=${backupData.count} records=${backupData.records.length}`);
  const parserReject = await evalJS(`window.__jianzhang.parseBackupText('{"nonsense":true}')`);
  check("backup parser rejects invalid text", parserReject.ok === false, JSON.stringify(parserReject));
  const garbageImport = await evalJS(`window.confirm = () => true; window.__jianzhang.importBackupText('not json')`);
  check("garbage import rejected", garbageImport === false);
  await evalJS(`document.querySelector('#close-sheet').click()`);
  await sleep(500);
  await evalJS(`document.querySelector('#settings-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden && document.querySelector('#import-backup')`, 3000, "settings reopens for import");
  await evalJS(`document.querySelector('#import-backup').click()`);
  await sleep(200);
  const roundtripOK = await evalJS(`window.confirm = () => true; window.__jianzhang.importBackupText(${JSON.stringify(backupText)})`);
  const afterImport = await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`);
  check("JSON backup roundtrip import", roundtripOK === true && afterImport === backupCount, `imported=${roundtripOK} count=${afterImport}`);
  await sleep(500);

  // ---- clear samples ----
  await evalJS(`document.querySelector('#settings-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden && document.querySelector('#clear-sample')`, 3000, "settings reopens");
  await evalJS(`document.querySelector('#clear-sample').click()`);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === 2`, 3000, "samples cleared");
  check("ledger keeps user records after clearing samples", (await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`)) === 2);
  await sleep(400);
  const hasDemoFlag = await evalJS(`!!document.querySelector('#screen .demo-flag')`);
  check("demo flag removed after clearing samples", !hasDemoFlag);
  await evalJS(`document.querySelector('#close-sheet').click()`);
  await sleep(500);

  // ---- delete all (confirm stubbed) ----
  await evalJS(`window.confirm = () => true; document.querySelector('#settings-button').click();`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden && document.querySelector('#clear-all')`, 3000, "settings opens again");
  await evalJS(`document.querySelector('#clear-all').click()`);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === 0`, 3000, "all cleared");
  check("delete all empties ledger", true);
  await sleep(400);
  check("empty overview state", await evalJS(`document.querySelector('#screen .summary-foot').textContent.includes('还没有支出记录')`));
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="transactions"]').click()`);
  await sleep(200);
  check("empty transactions state with add button", await evalJS(`!!document.querySelector('#screen .empty-state button[data-add]')`));
  await evalJS(`document.querySelector('#screen .empty-state button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "empty state opens entry sheet");

  // ---- add record from empty state ----
  await evalJS(`
    document.querySelector('#amount-input').value = '88.88';
    document.querySelector('#entry-form').requestSubmit();
  `);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === 1`, 3000, "record added from empty state");
  check("record added from empty state", true);

  // ---- negative balance + thousand separators ----
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "sheet opens for big expense");
  await evalJS(`
    document.querySelector('#amount-input').value = '2000';
    document.querySelector('#entry-form').requestSubmit();
  `);
  await waitFor(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length === 2`, 3000, "big expense saved");
  await evalJS(`document.querySelector('.header-tabs .nav-item[data-tab="overview"]').click()`);
  await sleep(200);
  const negativeBalance = await evalJS(`document.querySelectorAll('#screen .comparison .metric-value')[1].textContent`);
  check("negative balance shows minus + thousand separators", negativeBalance === "-￥2,088.88", negativeBalance);

  // ---- desktop header tabs ----
  await evalJS(`document.querySelector('.header-tabs .nav-item[data-tab="overview"]').click()`);
  await sleep(150);
  check("header tab switches to overview", (await evalJS(`document.querySelector('#page-heading').textContent`)) === "收支总览");
  await evalJS(`document.querySelector('.header-tabs .nav-item[data-tab="transactions"]').click()`);
  await sleep(150);
  check("header tab switches to transactions", (await evalJS(`document.querySelector('#page-heading').textContent`)) === "账单明细");
  await evalJS(`document.querySelector('.header-tabs .nav-item[data-tab="overview"]').click()`);
  await sleep(150);

  // ---- escape key closes sheet ----
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "sheet opens for escape test");
  await sleep(500);
  await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "escape closes sheet");
  check("escape key closes sheet", true);

  // ---- backdrop click closes sheet ----
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "sheet opens for backdrop test");
  await evalJS(`document.querySelector('#sheet-backdrop').click()`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "backdrop closes sheet");
  check("backdrop click closes sheet", true);

  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "sheet opens for drag test");
  await evalJS(`(() => {
    const grab = document.querySelector('#sheet-grab');
    grab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientY: 100 }));
    grab.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientY: 260 }));
    grab.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientY: 260 }));
  })()`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "drag closes sheet");
  check("sheet closes on downward drag", true);

  // ---- reseed samples for screenshots ----
  await evalJS(`new Promise(res => { const req = indexedDB.deleteDatabase('jianzhang-backup'); req.onsuccess = () => res(true); req.onerror = () => res(true); req.onblocked = () => res(true); })`);
  await evalJS(`localStorage.removeItem('jianzhang-ledger-v1'); location.reload()`);
  await waitFor(`document.querySelectorAll('#screen .recent-list .transaction-row').length > 0`, 10000, "samples reseeded");

  async function shot(name, beyond = true) {
    const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: beyond });
    fs.writeFileSync(path.join(shotsDir, name + ".png"), Buffer.from(r.data, "base64"));
    const bytes = fs.statSync(path.join(shotsDir, name + ".png")).size;
    check(`screenshot ${name} non-blank`, bytes > 30000, `${bytes} bytes`);
  }
  await sleep(600);
  check("desktop hides bottom nav", (await evalJS(`getComputedStyle(document.querySelector('.bottom-nav')).display`)) === "none");
  await shot("desktop-overview");
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="transactions"]').click()`);
  await sleep(200);
  await shot("desktop-transactions");
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "sheet opens for screenshot");
  await sleep(500);
  await shot("desktop-entry-sheet", false);
  await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 3000, "close sheet after screenshot");

  // ---- mobile layout ----
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check("mobile shows bottom nav", (await evalJS(`getComputedStyle(document.querySelector('.bottom-nav')).display`)) === "grid");
  check("mobile hides header tabs", (await evalJS(`getComputedStyle(document.querySelector('.header-tabs')).display`)) === "none");
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="overview"]').click()`);
  await sleep(200);
  await shot("mobile-overview");
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="transactions"]').click()`);
  await sleep(200);
  await shot("mobile-transactions");
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await sleep(300);

  // ---- layout sanity (desktop) ----
  await evalJS(`document.querySelector('.header-tabs .nav-item[data-tab="overview"]').click()`);
  await sleep(200);
  const desktopLayout = await evalJS(`(() => {
    const de = document.documentElement;
    const shell = document.querySelector('.app-shell').getBoundingClientRect();
    const summary = document.querySelector('#screen .summary').getBoundingClientRect();
    const cats = document.querySelector('#screen .section[aria-label="支出分类"]').getBoundingClientRect();
    const points = [...document.querySelectorAll('.trend-point')].map(p => p.offsetHeight);
    const polylines = [...document.querySelectorAll('.trend-line')].map(l => l.getAttribute("data-points"));
    const overflowSel = ['#screen .summary', '#screen .comparison', '.chart-wrap', '.trend-chart', '#screen .recent-list', '#screen .category-list', '.day-group', '.month-row']
      .filter(sel => { const el = document.querySelector(sel); return el && el.scrollWidth > el.clientWidth + 1; });
    return {
      overflowX: de.scrollWidth - de.clientWidth,
      shellCentered: Math.abs((shell.left + shell.width / 2) - de.clientWidth / 2) < 2,
      shellLeft: shell.left, shellWidth: shell.width, clientWidth: de.clientWidth,
      twoColumns: cats.left > summary.right - 1,
      pointCount: points.length,
      maxPoint: Math.max(...points),
      linePointCounts: polylines.join(","),
      overflowSel,
    };
  })()`);
  check("desktop: no horizontal overflow", desktopLayout.overflowX <= 0, `overflowX=${desktopLayout.overflowX}`);
  check("desktop: shell centered", desktopLayout.shellCentered, `left=${desktopLayout.shellLeft} w=${desktopLayout.shellWidth} cw=${desktopLayout.clientWidth}`);
  check("desktop: two-column overview grid", desktopLayout.twoColumns);
  check("desktop: 6 net-balance points + 1 line x 6 points", desktopLayout.pointCount === 6 && desktopLayout.maxPoint > 0 && desktopLayout.linePointCounts === "6", `points=${desktopLayout.pointCount} max=${desktopLayout.maxPoint} lines=${desktopLayout.linePointCounts}`);
  check("desktop: no clipped text containers", desktopLayout.overflowSel.length === 0, desktopLayout.overflowSel.join(","));

  // ---- layout sanity (mobile) ----
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="overview"]').click()`);
  await sleep(200);
  const mobileLayout = await evalJS(`(async () => {
    const de = document.documentElement;
    const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
    const summary = document.querySelector('#screen .summary').getBoundingClientRect();
    const cats = document.querySelector('#screen .section[aria-label="支出分类"]').getBoundingClientRect();
    const trend = document.querySelector('#screen .section[aria-label="收支趋势"]').getBoundingClientRect();
    const overflowSel = ['#screen .summary', '#screen .comparison', '.chart-wrap', '.trend-chart', '#screen .recent-list', '#screen .category-list', '.day-group', '.month-row']
      .filter(sel => { const el = document.querySelector(sel); return el && el.scrollWidth > el.clientWidth + 1; });
    window.scrollTo(0, de.scrollHeight);
    const scrolled = new Promise(r => setTimeout(() => {
      const lastRow = [...document.querySelectorAll('#screen .transaction-row')].pop().getBoundingClientRect();
      r({ lastRowBottom: lastRow.bottom, navTop: nav.top });
    }, 150));
    return { overflowX: de.scrollWidth - de.clientWidth, singleColumn: cats.top >= summary.bottom - 1, catsTop: cats.top, summaryBottom: summary.bottom, trendAfterCats: trend.top >= cats.bottom - 1, trendTop: trend.top, catsBottom: cats.bottom, navWithin: nav.left >= 0 && nav.right <= innerWidth, navLeft: nav.left, navRight: nav.right, overflowSel, scrolled: await scrolled };
  })()`);
  check("mobile: no horizontal overflow", mobileLayout.overflowX <= 0, `overflowX=${mobileLayout.overflowX}`);
  check("mobile: single-column layout", mobileLayout.singleColumn, `catsTop=${mobileLayout.catsTop} summaryBottom=${mobileLayout.summaryBottom}`);
  check("mobile: sections stack in order", mobileLayout.trendAfterCats, `trendTop=${mobileLayout.trendTop} catsBottom=${mobileLayout.catsBottom}`);
  check("mobile: bottom nav within viewport", mobileLayout.navWithin, `nav ${mobileLayout.navLeft}..${mobileLayout.navRight}`);
  check("mobile: last row not hidden under nav", mobileLayout.scrolled.lastRowBottom <= mobileLayout.scrolled.navTop + 1, `${mobileLayout.scrolled.lastRowBottom} vs ${mobileLayout.scrolled.navTop}`);
  check("mobile: no clipped text containers", mobileLayout.overflowSel.length === 0, mobileLayout.overflowSel.join(","));
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await sleep(300);

  // ---- P60 viewport ----
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 406, height: 915, deviceScaleFactor: 3, mobile: true });
  await sleep(300);
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="overview"]').click()`);
  await sleep(200);
  const p60Layout = await evalJS(`(() => {
    const de = document.documentElement;
    const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
    return { overflowX: de.scrollWidth - de.clientWidth, navVisible: nav.top < innerHeight && nav.bottom > 0 };
  })()`);
  check("P60 406x915 has no horizontal overflow", p60Layout.overflowX <= 0, `overflowX=${p60Layout.overflowX}`);
  check("P60 bottom navigation stays in viewport", p60Layout.navVisible);
  await shot("p60-overview", false);
  await evalJS(`document.querySelector('.bottom-nav .nav-item[data-tab="transactions"]').click()`);
  await sleep(200);
  await shot("p60-transactions", false);
  await evalJS(`document.querySelector('#add-button').click()`);
  await waitFor(`!document.querySelector('#entry-sheet').hidden`, 3000, "P60 entry sheet opens");
  await sleep(300);
  await shot("p60-entry-sheet", false);
  await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await waitFor(`document.querySelector('#entry-sheet').hidden`, 6000, "close P60 entry sheet");
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await sleep(300);

  // ---- compact mobile viewport ----
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 2, mobile: true });
  await sleep(250);
  const compactOverflow = await evalJS(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  check("360x800 has no horizontal overflow", compactOverflow <= 0, `overflowX=${compactOverflow}`);
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await sleep(250);

  // ---- simulated data loss: auto-restore from IndexedDB mirror ----
  const beforeLoss = await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`);
  await evalJS(`localStorage.removeItem('jianzhang-ledger-v1'); location.reload()`);
  await waitFor(`document.readyState === "complete" && !!document.querySelector("#screen .summary")`, 10000, "reload after simulated loss");
  const afterLoss = await evalJS(`JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length`);
  check("auto-restore from IndexedDB mirror", afterLoss === beforeLoss, `before=${beforeLoss} after=${afterLoss}`);
  check("auto-restore toast shown", (await evalJS(`document.querySelector('#toast').textContent`)).includes("自动恢复"));
  await sleep(400);

  // ---- service worker (PWA) ----
  const swState = await evalJS(`navigator.serviceWorker ? navigator.serviceWorker.ready.then(r => r.active ? 'active' : 'none').catch(e => 'error:' + e.message) : 'unsupported'`);
  check("service worker registers on localhost", swState === "active", swState);

  // ---- offline reload (best effort) ----
  await evalJS(`localStorage.setItem('offline-probe', '1')`);
  const offlineOK = await (async () => {
    try {
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await cdp.send("Page.navigate", { url: appUrl });
      await sleep(2500);
      const ok = await evalJS(`!!document.querySelector('#screen .summary')`);
      return ok;
    } catch (e) { return "exception: " + e.message; }
    finally {
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await cdp.send("Page.navigate", { url: appUrl });
      await waitFor(`!!document.querySelector('#screen .summary')`, 10000, "online reload");
    }
  })();
  check("offline reload works from SW cache", offlineOK === true, String(offlineOK));

  check("no console errors across whole session", consoleErrors.length === 0, consoleErrors.join(" | "));
  check("no page exceptions across whole session", pageExceptions.length === 0, pageExceptions.join(" | "));

  const fails = results.filter(r => !r.ok);
  console.log(`\n=== ${results.length - fails.length}/${results.length} checks passed ===`);
  cdp.close();
  process.exit(fails.length ? 1 : 0);
}
main().catch(err => { console.error("HARNESS ERROR:", err.message); process.exit(2); });
