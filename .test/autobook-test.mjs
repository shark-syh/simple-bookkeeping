// CDP-driven verification for the AutoBook web/native bridge using a mock plugin.
// Usage: node autobook-test.mjs <cdpPort> <appUrl>
const cdpPort = Number(process.argv[2] ?? 9223);
const appUrl = process.argv[3] ?? "http://localhost:8765/";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];

class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("websocket error"));
    });
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.id === undefined) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error(JSON.stringify(message.error))) : pending.resolve(message.result);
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

function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const page = targets.find(target => target.type === "page");
  if (!page) throw new Error("no page target");
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  const evalJS = async expression => {
    const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  };
  const waitFor = async (expression, timeout = 8000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evalJS(`Boolean(${expression})`)) return;
      await sleep(120);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  };

  await cdp.send("Page.navigate", { url: appUrl });
  await waitFor("window.__jianzhang && JSON.parse(localStorage.getItem('jianzhang-ledger-v1') || '[]').length > 0");
  await evalJS(`new Promise(resolve => {
    localStorage.clear();
    const request = indexedDB.deleteDatabase('jianzhang-backup');
    request.onsuccess = request.onerror = request.onblocked = () => resolve(true);
  })`);

  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    (() => {
      const now = Date.now();
      const initialEvents = [
        { eventId: "test-expense-1", direction: "expense", kind: "payment", amountFen: 1234, count: 1, timestamp: now - 5000, source: "wechat-notification" },
        { eventId: "test-income-1", direction: "income", kind: "receipt", amountFen: 1, count: 1, timestamp: now - 4000, source: "wechat-notification" }
      ];
      const state = {
        events: initialEvents.slice(), initialEvents, acked: [], keepAlive: false,
        testMode: "success", testRequests: 0, testToken: "", testPollCount: 0
      };
      window.__mockAutoBook = state;
      window.Capacitor = {
        isNativePlatform: () => true,
        registerPlugin: () => ({
          getStatus: async () => ({
            supported: true,
            granted: true,
            connected: true,
            pending: state.events.length,
            keepAlive: state.keepAlive
          }),
          getPending: async () => ({ events: state.events.slice() }),
          ack: async ({ ids }) => {
            state.acked.push(...ids);
            state.events = state.events.filter(event => !ids.includes(event.eventId));
            return {};
          },
          openSettings: async () => ({}),
          setKeepAlive: async ({ enabled }) => {
            state.keepAlive = enabled;
            return { keepAlive: enabled };
          },
          startConnectionTest: async () => {
            state.testRequests += 1;
            if (state.testMode === "access_required") {
              const error = new Error("尚未开启通知使用权。请先点击“微信支付自动记账”，在系统设置中允许简账使用通知使用权。");
              error.code = "NOTIFICATION_ACCESS_REQUIRED";
              throw error;
            }
            state.testToken = \`diagnostic-token-\${state.testRequests}\`;
            state.testPollCount = 0;
            return { token: state.testToken };
          },
          getConnectionTestStatus: async ({ token }) => {
            if (!token || token !== state.testToken) {
              return { valid: false, detected: false, elapsedMs: -1 };
            }
            state.testPollCount += 1;
            const detected = state.testMode === "success"
              || (state.testMode === "delayed" && state.testPollCount >= 2);
            return detected
              ? { valid: true, detected: true, elapsedMs: 37 }
              : { valid: true, detected: false, elapsedMs: -1 };
          }
        })
      };
    })();
  ` });
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitFor("window.__jianzhang && window.__mockAutoBook");
  await waitFor("JSON.parse(localStorage.getItem('jianzhang-ledger-v1') || '[]').filter(item => item.auto === true).length === 2");
  await waitFor("window.__mockAutoBook.events.length === 0");

  const initial = await evalJS(`(() => {
    const ledger = JSON.parse(localStorage.getItem('jianzhang-ledger-v1'));
    const auto = ledger.filter(item => item.auto === true);
    return {
      total: ledger.length,
      count: auto.length,
      expense: auto.find(item => item.type === 'expense'),
      income: auto.find(item => item.type === 'income'),
      acked: window.__mockAutoBook.acked.slice(),
      groupHidden: document.querySelector('#autobook-group').hidden,
      status: document.querySelector('#autobook-status').textContent,
      keepStatus: document.querySelector('#autobook-keepalive-status').textContent
    };
  })()`);
  check("mock native plugin exposes auto-bookkeeping settings", initial.groupHidden === false, `hidden=${initial.groupHidden}`);
  check("both pending WeChat events are saved exactly once", initial.total === 68 && initial.count === 2, `total=${initial.total}, auto=${initial.count}`);
  check("WeChat payment uses integer cents and 1-decimal-compatible amount", initial.expense?.amountFen === 1234 && initial.expense?.amount === 12.34 && initial.expense?.category === "其他" && initial.expense?.note === "微信自动记账", JSON.stringify(initial.expense));
  check("WeChat receipt creates an income record", initial.income?.amountFen === 1 && initial.income?.amount === 0.01 && initial.income?.category === "" && initial.income?.note === "微信收款", JSON.stringify(initial.income));
  check("processed events are acknowledged", initial.acked.includes("test-expense-1") && initial.acked.includes("test-income-1"), initial.acked.join(","));
  check("settings reflect connected listener and pending count", initial.status === "已连接 ›", initial.status);
  check("keep-alive toggle starts disabled", initial.keepStatus === "未开启 ›", initial.keepStatus);

  await evalJS(`document.querySelector('#autobook-keepalive').click()`);
  await waitFor("window.__mockAutoBook.keepAlive === true");
  await waitFor("document.querySelector('#autobook-keepalive-status').textContent === '已开启 ›'");
  check("keep-alive toggle calls native plugin and updates status", true);

  const initialTestControl = await evalJS(`(() => {
    const button = document.querySelector('#autobook-test');
    const result = document.querySelector('#autobook-test-result');
    return {
      buttonExists: !!button,
      label: button?.querySelector('.settings-label')?.textContent,
      status: button?.querySelector('#autobook-test-status')?.textContent,
      disabled: button?.disabled,
      resultHidden: result?.hidden,
      panelHidden: document.querySelector('#settings-panel').hidden
    };
  })()`);
  await evalJS(`document.querySelector('#settings-button').click()`);
  await waitFor("!document.querySelector('#settings-panel').hidden && !document.querySelector('#autobook-test').hidden");
  const testControlVisible = await evalJS(`(() => {
    const button = document.querySelector('#autobook-test');
    return { hidden: button.hidden, width: button.getBoundingClientRect().width, status: button.querySelector('#autobook-test-status').textContent };
  })()`);
  check("native settings expose the connection-test control with a clear initial label",
    initialTestControl.buttonExists && initialTestControl.label === "测试通知联通"
      && initialTestControl.status === "发一次通知 ›" && initialTestControl.disabled === false
      && initialTestControl.resultHidden === true && testControlVisible.hidden === false
      && testControlVisible.width > 150 && testControlVisible.status === "发一次通知 ›",
    JSON.stringify({ initialTestControl, testControlVisible }));

  const beforeTest = await evalJS(`({
    ledger: localStorage.getItem('jianzhang-ledger-v1'),
    pendingIds: window.__mockAutoBook.events.map(event => event.eventId),
    acked: window.__mockAutoBook.acked.slice(),
    requests: window.__mockAutoBook.testRequests
  })`);
  const clicked = await evalJS(`(() => {
    window.__mockAutoBook.testMode = 'delayed';
    const button = document.querySelector('#autobook-test');
    button.click();
    button.click();
    return { disabled: button.disabled, status: document.querySelector('#autobook-test-status').textContent };
  })()`);
  check("click immediately locks the button and ignores a second click while one test is running",
    clicked.disabled === true && clicked.status === "发送中…"
      && await evalJS("window.__mockAutoBook.testRequests === 1"),
    JSON.stringify(clicked));
  await waitFor("document.querySelector('#autobook-test-status').textContent === '等待检测…'", 2000).catch(() => {});
  await waitFor(`document.querySelector('#autobook-test-status').textContent === '已检测到 ›'
    && document.querySelector('#autobook-test').disabled === false`, 4000);
  const passedTest = await evalJS(`(() => {
    const button = document.querySelector('#autobook-test');
    const result = document.querySelector('#autobook-test-result');
    return {
      status: button.querySelector('#autobook-test-status').textContent,
      disabled: button.disabled,
      resultHidden: result.hidden,
      message: result.textContent,
      state: result.dataset.state,
      toast: document.querySelector('#toast').textContent,
      requests: window.__mockAutoBook.testRequests,
      polls: window.__mockAutoBook.testPollCount,
      ledger: localStorage.getItem('jianzhang-ledger-v1'),
      pendingIds: window.__mockAutoBook.events.map(event => event.eventId),
      acked: window.__mockAutoBook.acked.slice()
    };
  })()`);
  check("successful loopback reports detection latency and the true scope of the test",
    passedTest.status === "已检测到 ›" && passedTest.disabled === false && passedTest.resultHidden === false
      && passedTest.state === "success" && passedTest.message.includes("已检测到测试通知（37 毫秒）")
      && passedTest.message.includes("系统通知 → 简账监听服务连通") && passedTest.message.includes("未写入账本")
      && passedTest.toast.includes("已检测到测试通知") && passedTest.polls >= 2,
    JSON.stringify(passedTest));
  check("a successful connection test leaves ledger, pending queue and acknowledgements untouched",
    passedTest.ledger === beforeTest.ledger && passedTest.requests === beforeTest.requests + 1
      && JSON.stringify(passedTest.pendingIds) === JSON.stringify(beforeTest.pendingIds)
      && JSON.stringify(passedTest.acked) === JSON.stringify(beforeTest.acked),
    JSON.stringify({ beforeTest, after: { requests: passedTest.requests, polls: passedTest.polls, pendingIds: passedTest.pendingIds } }));

  await evalJS(`(() => {
    window.__mockAutoBook.testMode = 'access_required';
    document.querySelector('#autobook-test').click();
  })()`);
  await waitFor(`document.querySelector('#autobook-test-status').textContent === '测试未完成 ›'
    && document.querySelector('#autobook-test').disabled === false`, 2000);
  const deniedTest = await evalJS(`(() => {
    const result = document.querySelector('#autobook-test-result');
    return {
      status: document.querySelector('#autobook-test-status').textContent,
      disabled: document.querySelector('#autobook-test').disabled,
      message: result.textContent,
      state: result.dataset.state,
      requests: window.__mockAutoBook.testRequests,
      ledger: localStorage.getItem('jianzhang-ledger-v1'),
      pendingIds: window.__mockAutoBook.events.map(event => event.eventId),
      acked: window.__mockAutoBook.acked.slice()
    };
  })()`);
  check("missing notification access shows the native guidance inline and re-enables the button",
    deniedTest.status === "测试未完成 ›" && deniedTest.disabled === false && deniedTest.state === "error"
      && deniedTest.message.includes("尚未开启通知使用权") && deniedTest.requests === 2,
    JSON.stringify(deniedTest));
  check("a rejected connection test also leaves all bookkeeping state untouched",
    deniedTest.ledger === beforeTest.ledger
      && JSON.stringify(deniedTest.pendingIds) === JSON.stringify(beforeTest.pendingIds)
      && JSON.stringify(deniedTest.acked) === JSON.stringify(beforeTest.acked),
    JSON.stringify({ pendingIds: deniedTest.pendingIds, acked: deniedTest.acked }));

  const timeoutStarted = Date.now();
  await evalJS(`(() => {
    window.__mockAutoBook.testMode = 'no_receipt';
    document.querySelector('#autobook-test').click();
  })()`);
  await waitFor(`document.querySelector('#autobook-test-status').textContent === '未检测到 ›'
    && document.querySelector('#autobook-test').disabled === false`, 11000);
  const timedOutTest = await evalJS(`(() => {
    const result = document.querySelector('#autobook-test-result');
    const button = document.querySelector('#autobook-test');
    return {
      status: button.querySelector('#autobook-test-status').textContent,
      disabled: button.disabled,
      message: result.textContent,
      state: result.dataset.state,
      toast: document.querySelector('#toast').textContent,
      ledger: localStorage.getItem('jianzhang-ledger-v1')
    };
  })()`);
  const timeoutElapsed = Date.now() - timeoutStarted;
  check("a missing listener receipt times out with actionable guidance and never reports success",
    timedOutTest.status === "未检测到 ›" && timedOutTest.disabled === false && timedOutTest.state === "error"
      && timedOutTest.message.includes("8 秒内没有收到监听服务回执")
      && timedOutTest.message.includes("微信支付自动记账") === false
      && timedOutTest.toast.includes("未检测到测试通知")
      && timeoutElapsed >= 8000 && timeoutElapsed < 10500
      && timedOutTest.ledger === beforeTest.ledger,
    JSON.stringify({ ...timedOutTest, timeoutElapsed }));

  const dedup = await evalJS(`(async () => {
    const before = JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length;
    window.__mockAutoBook.events.push(window.__mockAutoBook.initialEvents[0]);
    const added = await window.__jianzhang.syncAutoBook();
    const after = JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length;
    await new Promise(resolve => setTimeout(resolve, 100));
    return { before, after, added, pending: window.__mockAutoBook.events.length };
  })()`);
  check("the same event id is never booked twice", dedup.added === 0 && dedup.after === dedup.before && dedup.pending === 0, JSON.stringify(dedup));

  const newEvent = await evalJS(`(async () => {
    window.__mockAutoBook.events.push({
      eventId: "test-expense-2", direction: "expense", kind: "payment", amountFen: 5, count: 1,
      timestamp: Date.now(), source: "wechat-notification"
    });
    const added = await window.__jianzhang.syncAutoBook();
    await new Promise(resolve => setTimeout(resolve, 100));
    const ledger = JSON.parse(localStorage.getItem('jianzhang-ledger-v1'));
    const record = ledger.find(item => item.autoEventId === 'test-expense-2');
    const shown = document.querySelector('.recent-list .transaction-amount')?.textContent ?? '';
    return { added, record, shown, pending: window.__mockAutoBook.events.length };
  })()`);
  check("a later payment is booked on demand and shown to one decimal", newEvent.added === 1 && newEvent.record?.amountFen === 5 && newEvent.pending === 0 && newEvent.shown.includes("￥0.1"), JSON.stringify(newEvent));

  const invalidPending = await evalJS(`(async () => {
    const before = JSON.parse(localStorage.getItem('jianzhang-ledger-v1')).length;
    window.__mockAutoBook.events.push({
      eventId: "test-invalid-amount", direction: "expense", kind: "payment",
      amountFen: 0, timestamp: Date.now(), source: "wechat-notification"
    });
    const added = await window.__jianzhang.syncAutoBook();
    await new Promise(resolve => setTimeout(resolve, 100));
    const ledger = JSON.parse(localStorage.getItem('jianzhang-ledger-v1'));
    return {
      before, after: ledger.length, added,
      pendingIds: window.__mockAutoBook.events.map(event => event.eventId),
      acked: window.__mockAutoBook.acked.slice()
    };
  })()`);
  check("an invalid event is neither booked nor acknowledged", invalidPending.added === 0 && invalidPending.after === invalidPending.before && invalidPending.pendingIds.includes("test-invalid-amount") && !invalidPending.acked.includes("test-invalid-amount"), JSON.stringify(invalidPending));

  const mixedPending = await evalJS(`(async () => {
    window.__mockAutoBook.events.push({
      eventId: "test-expense-3", direction: "expense", kind: "payment",
      amountFen: 7, timestamp: Date.now(), source: "wechat-notification"
    });
    const added = await window.__jianzhang.syncAutoBook();
    await new Promise(resolve => setTimeout(resolve, 100));
    const ledger = JSON.parse(localStorage.getItem('jianzhang-ledger-v1'));
    return {
      added,
      saved: ledger.some(item => item.autoEventId === "test-expense-3" && item.amountFen === 7),
      pendingIds: window.__mockAutoBook.events.map(event => event.eventId),
      acked: window.__mockAutoBook.acked.slice()
    };
  })()`);
  check("only valid booked events are acknowledged from a mixed batch", mixedPending.added === 1 && mixedPending.saved && !mixedPending.pendingIds.includes("test-expense-3") && mixedPending.pendingIds.includes("test-invalid-amount") && mixedPending.acked.includes("test-expense-3") && !mixedPending.acked.includes("test-invalid-amount"), JSON.stringify(mixedPending));

  const failed = results.filter(result => !result.ok);
  console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`);
  cdp.close();
  if (failed.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
