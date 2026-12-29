const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/admin/client/main");
const { getPrinterCapabilities } = require("../src/printer/capabilities");

function makeDom() {
  const nodes = new Map();
  // 与真实 DOM 一致：容器的 textContent 聚合子节点；渲染器把旧值附注拆成小号 span 后，
  // 这里读取到的仍是完整可访问文本。
  function withText(target) {
    let own = "";
    Object.defineProperty(target, "textContent", {
      enumerable: true,
      configurable: true,
      get() { return own + (target.children || []).map((child) => child.textContent || "").join(""); },
      set(value) { own = value === undefined || value === null ? "" : String(value); },
    });
    return target;
  }
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, withText({
      id, value: "", hidden: id === "service-warning", disabled: false, readOnly: false,
      dataset: {}, children: [], style: {},
      appendChild(child) { this.children.push(child); },
      removeChild() { this.children.shift(); },
      get firstChild() { return this.children[0]; },
      focus() {}, addEventListener() {}, setAttribute(key, value) { this[key] = value; },
    }));
    return nodes.get(id);
  }
  const document = {
    getElementById: node,
    createElement: (tag) => withText({
      tag, value: "", dataset: {}, style: {}, children: [], open: false,
      setAttribute(key, value) { this[key] = value; },
      appendChild(child) { this.children.push(child); },
    }),
    addEventListener() {},
    hidden: false,
  };
  return { document, node };
}

/** 用模块接口构造后台应用，替代过去对打包产物的源码替换。 */
function page(fetchFn, { hash = "", stored = "" } = {}) {
  const { document, node } = makeDom();
  const storage = {
    value: stored,
    getItem() { return this.value; },
    setItem(_key, value) { this.value = value; },
    removeItem() { this.value = ""; },
  };
  const app = createApp({
    document,
    location: { hash, pathname: "/", search: "" },
    history: { replaceState() {} },
    storage,
    fetchFn,
  });
  app.state.token = app.state.token || "token";
  return {
    ...app,
    node,
    renderStatus(data) {
      // 模拟 runtime 每次状态响应都会按当前机型和状态重算能力。
      if (data.printer) {
        data.printer.capabilities = getPrinterCapabilities(
          data.devices?.find((device) => device.id === data.config?.printerId)?.model,
          data.printer.state,
        );
      }
      app.renderStatus(data);
    },
  };
}
const ok = (data) => ({ status: 200, ok: true, json: async () => data });
const status = (overrides = {}) => ({ auth: { state: "signed-out" }, config: { region: "china" }, devices: [], ...overrides });
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** 读取渲染树文本；假 DOM 的 textContent 与真实 DOM 一样聚合子节点。 */
function textOf(node) {
  return node.textContent || "";
}
const hasClass = (node, name) => String(node.className || "").split(/\s+/).includes(name);
function nodesByClass(root, name) {
  const found = [];
  const visit = (node) => {
    for (const child of node.children || []) {
      if (hasClass(child, name)) found.push(child);
      visit(child);
    }
  };
  visit(root);
  return found;
}
const amsEntries = (ui, name) => ui.node("ams-list").children.filter((item) => hasClass(item, name));
const amsSlots = (ui) => amsEntries(ui, "ams-slot");
function amsParts(slot) {
  const body = slot.children[1];
  const one = (name) => {
    const nodes = nodesByClass(body, name);
    return nodes.length ? textOf(nodes[0]) : "";
  };
  return { body, material: one("ams-material"), remaining: one("ams-remaining"), meta: one("ams-meta"), current: one("ams-current") };
}

test("验证码流程锁定区域账号，取消失败保持锁定，成功后解除", async () => {
  let cancelStatus = "error";
  const calls = [];
  const ui = page(async (url, opts) => {
    if (url === "/api/action") {
      calls.push(JSON.parse(opts.body));
      return ok({ result: { status: cancelStatus } });
    }
    return ok(url === "/api/status" ? status() : {});
  });
  ui.state.status = status();
  ui.renderStatus(ui.state.status);
  ui.handleActionResult("requestCode", { status: "code-sent", message: "邮箱" });
  assert.equal(ui.node("code-label").textContent, "短信验证码");
  assert.match(ui.node("message").textContent, /短信/);
  assert.equal(ui.node("account-input").readOnly, true);
  assert.equal(ui.node("region-select").disabled, true);
  await ui.runAction("cancelCode");
  assert.equal(ui.state.awaitingCode, true);
  cancelStatus = "success";
  ui.node("code-input").value = "123456";
  await ui.runAction("cancelCode");
  assert.equal(ui.node("account-input").readOnly, false);
  assert.equal(ui.node("region-select").disabled, false);
  assert.equal(ui.node("code-input").value, "");
  assert.deepEqual(calls.map((x) => x.action), ["cancelCode", "cancelCode"]);
  ui.state.status = status({ config: { region: "global" } });
  ui.renderStatus(ui.state.status);
  ui.handleActionResult("login", { status: "code-required" });
  assert.equal(ui.node("code-label").textContent, "邮箱验证码");
});

test("设备验证受阻时显示具体原因", () => {
  const ui = page(async () => ok({}));
  const data = status({ auth: { state: "signed-in" }, config: { printerId: "x" }, devices: [{ id: "y" }], monitorBlockMessage: "所选设备不在当前账号的设备列表中" });
  ui.renderStatus(data);
  assert.equal(ui.node("device-hint").textContent, data.monitorBlockMessage);
});

test("设备列表同 ID 的名称、机型、在线状态变化会刷新", () => {
  const ui = page(async () => ok({}));
  const data = status({ auth: { state: "signed-in" }, devices: [{ id: "x", name: "旧名称", model: "A", online: true }] });
  ui.renderStatus(data);
  data.devices = [{ id: "x", name: "新名称", model: "B", online: false }];
  ui.renderStatus(data);
  assert.match(ui.node("printer-select").children[1].textContent, /新名称 · B（离线）/);
});

test("轮询同类请求不并发，两次失败提示并在成功后恢复", async () => {
  let rejectRequest;
  let calls = 0;
  let next = () => new Promise((resolve, reject) => { rejectRequest = reject; });
  const ui = page(() => { calls += 1; return next(); });
  const first = ui.loadStatus({ silent: true });
  const duplicate = ui.loadStatus({ silent: true });
  assert.equal(calls, 1);
  rejectRequest(new Error("offline"));
  await Promise.all([first, duplicate]);
  assert.equal(ui.node("service-warning").hidden, true);
  next = async () => { throw new Error("offline"); };
  await ui.loadStatus({ silent: true });
  assert.match(ui.node("service-warning").textContent, /无法连接本地服务/);
  assert.match(ui.node("service-warning").textContent, /尚未成功读取状态/);
  next = async () => ok(status());
  await ui.loadStatus({ silent: true });
  assert.equal(ui.node("service-warning").hidden, true);
  assert.match(ui.node("message").textContent, /已恢复/);
  next = async () => { throw new Error("offline"); };
  await ui.loadStatus({ silent: true });
  await ui.loadStatus({ silent: true });
  assert.match(ui.node("service-warning").textContent, /最后成功更新/);
});

test("操作后的状态刷新等待旧轮询并忽略其结果", async () => {
  let resolveOld;
  let statusCalls = 0;
  const ui = page((url) => {
    if (url === "/api/action") return Promise.resolve(ok({ result: { status: "success" } }));
    if (url === "/api/diagnostics") return Promise.resolve(ok({}));
    statusCalls += 1;
    if (statusCalls === 1) return new Promise((resolve) => { resolveOld = resolve; });
    return Promise.resolve(ok(status({ config: { region: "global" } })));
  });
  const old = ui.loadStatus({ silent: true });
  const action = ui.runAction("cancelCode");
  await tick();
  assert.equal(statusCalls, 1);
  resolveOld(ok(status()));
  await Promise.all([old, action]);
  assert.equal(statusCalls, 2);
  assert.equal(ui.state.status.config.region, "global");
});

test("诊断导出仅包含白名单，排除任意标识和文本", () => {
  const ui = page(async () => ok({}));
  ui.state.status = status({ auth: { state: "signed-in", userId: "private-user" }, devices: [{ id: "private-device" }], config: { region: "china", printerId: "private-device" }, printer: { state: { taskName: "private-task", lastReportAt: 12 }, link: { lastError: { message: "private-error" } } }, display: { title: "private-task" } });
  ui.state.diagnostics = { logs: [{ message: "private-log" }], requests: [{ path: "/private-device", kind: "private-kind", method: "GET", status: 200, durationMs: 42 }, { kind: "network" }] };
  const text = JSON.stringify(ui.diagnosticExport());
  assert.doesNotMatch(text, /private-/);
  assert.match(text, /"durationMs":42/);
  assert.match(text, /"kind":"network"/);
});

test("只读状态展示 AMS、任务层数和原始故障并安全处理未知值", () => {
  const ui = page(async () => ok({}));
  const data = status({ auth: { state: "signed-in" }, config: { printerId: "x" }, devices: [{ id: "x" }], printer: {
    link: { state: "reconnecting" }, state: {
      lastReportAt: Date.now(), activity: "unknown", rawActivity: "NEW_STATE", taskName: "<img>", layerNum: 0, totalLayerNum: 20,
      hms: [{ code: "<script>", attr: "7", module: null }], errorCode: "E123",
      ams: { current: { unitId: "0", slotId: "0" }, rawStatus: 3, units: [{ id: "0", slots: [
        { id: "0", color: "FF0011FF", material: "<PLA>", remaining: 0, rawState: 0 },
        { id: "1", color: "red;display:none", material: null, remaining: -1, rawState: null },
      ] }] },
    },
  } });
  ui.renderStatus(data);
  assert.match(ui.node("activity").textContent, /未知（原始值 NEW_STATE）.*更新时间未知/);
  assert.match(ui.node("task-name").textContent, /<img>.*更新时间未知/);
  assert.match(ui.node("layer-text").textContent, /0（更新时间未知） \/ 20（更新时间未知）/);
  assert.match(ui.node("report-freshness").textContent, /旧数据/);
  assert.match(ui.node("hms-list").children[0].textContent, /<script>/);
  const items = amsSlots(ui);
  assert.equal(items.length, 2);
  const notes = amsEntries(ui, "ams-note").map(textOf);
  assert.ok(notes.some((text) => /AMS 状态原始值：3/.test(text)));
  assert.equal(items[0].children[0].style.backgroundColor, "#FF0011FF");
  const first = amsParts(items[0]);
  assert.match(first.current, /当前/);
  assert.match(first.material, /<PLA>/);
  assert.match(first.remaining, /0%/);
  assert.match(first.meta, /耗材：未知.*颜色：#FF0011FF.*状态原始值：0/);
  const second = amsParts(items[1]);
  assert.equal(items[1].children[0].style.backgroundColor, undefined);
  assert.match(second.material, /未知/);
  assert.match(second.remaining, /未知/);
  assert.match(second.meta, /耗材：未知.*颜色：未知.*状态原始值：未知/);
  assert.doesNotMatch(textOf(items[1]), /red;display|余量/);
  data.printer.link.state = "connected";
  data.printer.state.reportStale = true;
  ui.renderStatus(data);
  assert.match(ui.node("report-freshness").textContent, /旧数据/);
  data.printer.state.reportStale = false;
  ui.renderStatus(data);
  assert.match(ui.node("report-freshness").textContent, /较早的数据/);
  data.printer.state.lastReportAt = Date.now() - 6 * 60 * 1000;
  ui.renderStatus(data);
  assert.match(ui.node("report-freshness").textContent, /超过 5 分钟未收到设备报文.*更早的数据/);
  assert.doesNotMatch(ui.node("report-freshness").textContent, /离线/);
  data.printer.state.ams = null;
  data.printer.state.hms = null;
  data.printer.state.lastReportAt = null;
  ui.renderStatus(data);
  assert.equal(ui.node("ams-list").children.length, 0);
  assert.match(ui.node("ams-empty").textContent, /尚无/);
  assert.match(ui.node("hms-empty").textContent, /未知/);
  assert.match(ui.node("report-freshness").textContent, /尚未收到/);
});

test("AMS 显式未知列表和空列表分开显示，其他状态保留", () => {
  const ui = page(async () => ok({}));
  const data = status({ auth: { state: "signed-in" }, config: { printerId: "x" }, printer: {
    link: { state: "connected" }, state: { ams: { units: null, rawStatus: 7, rawTrayNow: "0", current: { unitId: "0", slotId: "0" } } },
  } });
  ui.renderStatus(data);
  assert.equal(ui.node("ams-empty").textContent, "AMS 列表未知");
  let notes = amsEntries(ui, "ams-note").map(textOf);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /AMS 状态原始值：7/);
  assert.match(notes[1], /当前耗材原始值：0/);
  assert.doesNotMatch(notes.join(" "), /空槽/);
  assert.equal(amsSlots(ui).length, 0);
  data.printer.state.ams.units = [{ id: "0", slots: null }, { id: "1", slots: [] }];
  ui.renderStatus(data);
  notes = amsEntries(ui, "ams-note").map(textOf);
  assert.ok(notes.some((text) => /AMS 0（类型未知）：暂无槽位数据，槽位信息未知/.test(text)));
  assert.ok(notes.some((text) => /AMS 1（类型未知）：已上报空槽位列表/.test(text)));
  assert.ok(notes.some((text) => /AMS 状态原始值：7/.test(text)));
  assert.equal(amsSlots(ui).length, 0);
  data.printer.state.ams.units[0].slots = [{ id: "0", material: "PLA", remaining: 0 }];
  ui.renderStatus(data);
  const slot = amsParts(amsSlots(ui)[0]);
  assert.match(slot.material, /PLA/);
  assert.match(slot.remaining, /0%/);
  data.printer.state.ams.units = [];
  ui.renderStatus(data);
  assert.equal(ui.node("ams-empty").textContent, "已上报空 AMS 列表");
});

test("AMS 耗材存在、空槽及未知分开显示，空槽不暴露旧数据", () => {
  const ui = page(async () => ok({}));
  const data = status({ auth: { state: "signed-in" }, config: { printerId: "x" }, printer: {
    link: { state: "connected" }, state: { ams: { units: [{ id: "<unit>", slots: [
      { id: "0", exists: true, color: "FF0011FF", material: "<PLA>", remaining: 0 },
      { id: "1", exists: false, color: "ABCDEF00", material: "OLD_MATERIAL", remaining: 78, rawState: "OLD_STATE" },
      { id: "2", exists: null, material: "<unknown>" },
      { id: "3" },
    ] }] }, freshness: { ams: { units: { "<unit>": { slots: { "1": { exists: { at: Date.now(), stale: false } } } } } } } },
  } });
  ui.renderStatus(data);
  let items = amsSlots(ui);
  assert.equal(items.length, 4);
  assert.equal(items[0].children[0].style.backgroundColor, "#FF0011FF");
  let slot = amsParts(items[0]);
  assert.match(textOf(nodesByClass(slot.body, "ams-slot-label")[0]), /<unit>.*槽位 0/);
  assert.match(slot.material, /<PLA>/);
  assert.match(slot.meta, /耗材：存在/);
  assert.equal(slot.remaining, "");

  // 已知新鲜空槽只显示空槽，不暴露旧颜色、旧材质或旧余量。
  assert.ok(hasClass(items[1], "is-empty"));
  assert.equal(items[1].children[0].style.backgroundColor, undefined);
  assert.equal(amsParts(items[1]).material, "空槽");
  assert.equal(amsParts(items[1]).meta, "");
  assert.equal(nodesByClass(items[1], "ams-remaining").length, 0);
  assert.doesNotMatch(textOf(items[1]), /OLD_|ABCDEF|78|材质|颜色|余量/);

  slot = amsParts(items[2]);
  assert.match(slot.material, /<unknown>/);
  assert.match(slot.meta, /耗材：未知.*颜色：未知.*状态原始值：未知/);
  slot = amsParts(items[3]);
  assert.match(slot.material, /未知/);
  assert.match(slot.meta, /耗材：未知/);

  // 掩码信息先到，但没有槽位列表时，不能推断为空槽。
  data.printer.state.ams = { units: [{ id: "0", rawTrayExistBits: "1" }] };
  ui.renderStatus(data);
  const notes = amsEntries(ui, "ams-note").map(textOf);
  assert.equal(amsSlots(ui).length, 0);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /暂无槽位数据/);
  assert.doesNotMatch(notes[0], /空槽/);
  data.printer.state.ams = { rawTrayExistBits: "1" };
  ui.renderStatus(data);
  assert.equal(ui.node("ams-list").children.length, 0);
  assert.match(ui.node("ams-empty").textContent, /尚无 AMS 数据/);
});

test("旧或未知空槽观察不会隐藏新上报的耗材字段", () => {
  const ui = page(async () => ok({}));
  const now = Date.now();
  const slot = (id) => ({ id, exists: false, color: "FF0011FF", material: "NEW_PLA", remaining: 0, rawState: 7 });
  const data = status({ auth: { state: "signed-in" }, config: { printerId: "x" }, printer: {
    link: { state: "connected" }, state: {
      ams: { units: [{ id: "0", slots: [slot("0"), slot("1"), slot("2"), slot("3"), slot("4"), slot("5"), slot("6")] }] },
      freshness: { ams: { units: { "0": { slots: {
        "0": { exists: { at: now, stale: false } },
        "1": { exists: { at: now, stale: true }, material: { at: now, stale: false } },
        "2": { exists: { at: now - 301000, stale: false }, material: { at: now, stale: false } },
        "3": { exists: { at: now + 60000, stale: false }, material: { at: now, stale: false } },
        "4": { material: { at: now, stale: false } },
        "5": { exists: { at: now }, material: { at: now, stale: false } },
        "6": { exists: { at: String(now), stale: false }, material: { at: now, stale: false } },
      } } } } },
    },
  } });
  ui.renderStatus(data);
  const items = amsSlots(ui);
  assert.equal(items.length, 7);
  assert.ok(hasClass(items[0], "is-empty"));
  assert.equal(items[0].children[0].style.backgroundColor, undefined);
  assert.equal(amsParts(items[0]).material, "空槽");
  assert.doesNotMatch(textOf(items[0]), /NEW_PLA|FF0011FF/);
  for (const item of items.slice(1)) {
    assert.equal(item.children[0].style.backgroundColor, "#FF0011FF");
    const parts = amsParts(item);
    assert.match(parts.meta, /耗材：空槽（旧数据|更新时间未知）/);
    assert.match(parts.meta, /颜色：#FF0011FF（更新时间未知）/);
    assert.match(parts.meta, /状态原始值：7（更新时间未知）/);
    assert.equal(parts.material, "NEW_PLA");
    assert.equal(parts.remaining, "0%（更新时间未知）");
  }
  assert.match(amsParts(items[1]).meta, /耗材：空槽（旧数据）/);
  assert.match(amsParts(items[2]).meta, /耗材：空槽（旧数据）/);
  assert.match(amsParts(items[3]).meta, /耗材：空槽（更新时间未知）/);
});

test("按字段及 AMS 槽位时间独立标记旧数据与未知时间", () => {
  const ui = page(async () => ok({}));
  const now = Date.now();
  const fresh = { at: now - 1000, stale: false };
  const old = { at: now - 301000, stale: false };
  const stale = { at: now - 1000, stale: true };
  const data = status({ auth: { state: "signed-in" }, config: { printerId: "x" }, printer: {
    link: { state: "connected" }, state: {
      lastReportAt: now, activity: "printing", progressPercent: 12, remainingMinutes: 7,
      nozzle: { current: 200, target: 210 }, hms: [{ code: "E1" }],
      ams: { units: [{ id: "0", slots: [{ id: "1", exists: true, color: "FF0011FF", material: "PLA", remaining: 0 }] }] },
      freshness: { fields: { activity: fresh, progressPercent: old, remainingMinutes: stale, "nozzle.current": fresh, "nozzle.target": old, hms: stale },
        ams: { units: { "0": { slots: { "1": { exists: fresh, color: old, material: stale } } } } } },
    },
  } });
  ui.renderStatus(data);
  assert.equal(ui.node("activity").textContent, "打印中");
  assert.equal(ui.node("progress-text").textContent, "12%（旧数据）");
  assert.equal(ui.node("remaining-text").textContent, "7 分钟（旧数据）");
  assert.equal(ui.node("nozzle-text").textContent, "200℃ → 210℃（旧数据）");
  assert.match(ui.node("hms-list").children[0].textContent, /E1.*旧数据/);
  const slot = amsParts(amsSlots(ui)[0]);
  assert.equal(slot.material, "PLA（旧数据）");
  assert.equal(slot.remaining, "0%（更新时间未知）");
  assert.match(slot.meta, /耗材：存在 · 颜色：#FF0011FF（旧数据） · 状态原始值：未知（更新时间未知）/);
  // 主进度把旧读数降为弱语气，附注小号保留；刷新后恢复主语气且不残留附注。
  assert.equal(textOf(ui.node("hero-progress")), "12%（旧数据）");
  assert.equal(ui.node("hero-progress").dataset.tone, "stale");
  assert.equal(ui.node("hero-progress").children[0].className, "hero-progress-value");
  assert.equal(ui.node("hero-progress").children[0].children[0].className, "freshness-note");
  data.printer.state.freshness.fields.progressPercent = fresh;
  ui.renderStatus(data);
  assert.equal(ui.node("progress-text").textContent, "12%");
  assert.equal(ui.node("remaining-text").textContent, "7 分钟（旧数据）");
  assert.equal(textOf(ui.node("hero-progress")), "12%");
  assert.equal(ui.node("hero-progress").dataset.tone, "ok");
});

test("故障通道分别显示未知、清除、原始值和时效", () => {
  const ui = page(async () => ok({}));
  const now = Date.now();
  const state = { printError: "<old>", printErrorCode: "42", freshness: { fields: {
    printError: { at: now - 1000, stale: true }, printErrorCode: { at: now - 1000, stale: false },
  } } };
  const data = status({ auth: { state: "signed-in" }, config: { region: "china", printerId: "x" }, printer: { link: { state: "connected" }, state } });
  ui.renderStatus(data);
  assert.equal(ui.node("error-code").textContent, "print_error：原始码 <old>（旧数据） · mc_print_error_code：原始码 42");
  state.printError = 0;
  state.printErrorCode = null;
  ui.renderStatus(data);
  assert.equal(ui.node("error-code").textContent, "print_error：已清除（0）（旧数据） · mc_print_error_code：未知");
  delete state.freshness.fields.printError;
  ui.renderStatus(data);
  assert.match(ui.node("error-code").textContent, /已清除（0）（更新时间未知）/);
});

test("完整状态请求区分提交、冷却和断连", () => {
  const ui = page(async () => ok({}));
  ui.handleActionResult("requestFullState", { sent: true });
  assert.match(ui.node("message").textContent, /已提交/);
  ui.handleActionResult("requestFullState", { sent: false, reason: "cooldown", retryInMs: 4200 });
  assert.match(ui.node("message").textContent, /5 秒后重试/);
  ui.handleActionResult("requestFullState", { sent: false, reason: "not-connected" });
  assert.match(ui.node("message").textContent, /未连接云端/);
});

test("风扇卡片保留零值、独立旧数据和未知读数", () => {
  const ui = page(async () => ok({}));
  const at = Date.now();
  ui.renderStatus(status({auth: {state: "signed-in"}, config: {printerId: "x"}, printer: {state: {
    fans: {part: 0, auxiliary: 80, chamber: null, heatbreak: null},
    freshness: {fields: {"fans.part": {at, stale: false}, "fans.auxiliary": {at, stale: true}}},
  }}}));
  assert.equal(ui.node("fan-part").textContent, "0%");
  assert.equal(ui.node("fan-auxiliary").textContent, "80%（旧数据）");
  assert.equal(ui.node("fan-chamber").textContent, "未知");
  assert.equal(ui.node("fan-heatbreak").textContent, "未知");
  ui.renderStatus(status());
  assert.equal(ui.node("fan-part").textContent, "未知");
});

test("A1 热端风扇从有效上报显示百分比，缺失和非法值不刷新，null 或换机后隐藏", () => {
  const { reduceReport, resetForPrinter } = require("../src/printer/state-reducer");
  const ui = page(async () => ok({}));
  const at = Date.now();
  const data = status({auth: {state: "signed-in"}, config: {printerId: "x"},
    devices: [{id: "x", model: "A1"}], printer: {state: resetForPrinter("x")}});
  const report = (raw, receivedAt = at) => {
    data.printer.state = reduceReport(data.printer.state, raw, {receivedAt}).state;
    ui.renderStatus(data);
  };
  ui.renderStatus(data);
  assert.equal(ui.node("sensor-fan-heatbreak").hidden, true);
  report({heatbreak_fan_speed: "8"}, at - 301000);
  assert.equal(ui.node("sensor-fan-heatbreak").hidden, false);
  assert.equal(ui.node("fan-heatbreak").textContent, "53%（旧数据）");
  report({nozzle_temper: 200});
  report({heatbreak_fan_speed: "255"});
  assert.equal(ui.node("fan-heatbreak").textContent, "53%（旧数据）");
  report({heatbreak_fan_speed: "0"});
  assert.equal(ui.node("fan-heatbreak").textContent, "0%");
  report({heatbreak_fan_speed: null});
  assert.equal(ui.node("sensor-fan-heatbreak").hidden, true);
  report({heatbreak_fan_speed: "15"});
  assert.equal(ui.node("fan-heatbreak").textContent, "100%");
  data.config.printerId = "next";
  data.devices = [{id: "next", model: "A1"}];
  data.printer.state = resetForPrinter("next");
  ui.renderStatus(data);
  assert.equal(ui.node("sensor-fan-heatbreak").hidden, true);
});

test("打印机离线与云端断开独立显示，活跃增量保留稳定字段和观测时间", () => {
  const ui = page(async () => ok({}));
  const at = Date.now();
  const data = status({auth: {state: "signed-in"}, config: {printerId: "x"},
    devices: [{id: "x", model: "A1", online: null}], printer: {
      link: {state: "connected"},
      presence: {state: "online", lastMessageAt: at, lastTelemetryAt: at},
      state: {activity: "printing", lastReportAt: at, fans: {heatbreak: 0},
        freshness: {fields: {activity: {at: at - 600000, stale: false}, "fans.heatbreak": {at: at - 600000, stale: false}}}},
    }});
  ui.renderStatus(data);
  assert.equal(ui.node("printer-presence").textContent, "打印机在线");
  assert.equal(ui.node("printer-presence").dataset.tone, "ok");
  assert.equal(ui.node("fan-heatbreak").textContent, "0%");
  assert.equal(ui.node("hero-state").textContent, "打印中");
  assert.equal(ui.node("hero-state").dataset.tone, "ok");
  assert.equal(data.printer.state.freshness.fields["fans.heatbreak"].at, at - 600000);
  data.printer.presence.state = "offline";
  ui.renderStatus(data);
  assert.equal(ui.node("hero-state").textContent, "打印机离线");
  assert.equal(ui.node("hero-state").dataset.tone, "warn");
  assert.equal(ui.node("printer-presence").dataset.tone, "warn");
  assert.equal(ui.node("fan-heatbreak").textContent, "0%（旧数据）");
  data.printer.link.state = "reconnecting";
  ui.renderStatus(data);
  assert.match(ui.node("printer-presence").textContent, /云端连接中断.*未知/);
  assert.equal(ui.node("hero-state").dataset.tone, "muted");
  assert.equal(ui.node("printer-presence").dataset.tone, "muted");
  data.printer.link.state = "connected";
  data.printer.presence.state = "syncing";
  ui.renderStatus(data);
  assert.equal(ui.node("hero-state").textContent, "等待设备同步");
  assert.equal(ui.node("hero-state").dataset.tone, "muted");
  data.printer.presence.state = "unresponsive";
  ui.renderStatus(data);
  assert.equal(ui.node("hero-state").textContent, "设备无响应");
  assert.equal(ui.node("hero-state").dataset.tone, "warn");
  data.printer.presence.state = "online";
  data.printer.state.freshness.fields["fans.heatbreak"].stale = true;
  ui.renderStatus(data);
  assert.equal(ui.node("fan-heatbreak").textContent, "0%（旧数据）");
});

test("调试Tab按协议与文本过滤，安全显示报文并保留展开状态", () => {
  const ui = page(async () => ok({}));
  ui.selectTab("debug");
  assert.equal(ui.node("panel-debug").hidden, false);
  assert.equal(ui.node("panel-overview").hidden, true);
  assert.equal(ui.node("tab-debug")["aria-selected"], "true");
  const frames = [
    {id: 2, at: Date.now(), protocol: "mqtt", source: "report", payload: {print: {nozzle_temper: 220, text: "<script>"}}},
    {id: 1, at: Date.now(), protocol: "http", source: "/bind", payload: {devices: []}},
  ];
  ui.renderDiagnostics({frames});
  const list = ui.node("debug-frames");
  assert.equal(list.children.length, 2);
  assert.match(list.children[0].children[1].textContent, /<script>/);
  list.children[0].open = true;
  ui.renderDiagnostics({frames: [{id: 3, protocol: "mqtt"}, ...frames]});
  assert.equal(list.children[1].open, true);
  ui.node("debug-protocol").value = "http";
  ui.renderDebugFrames();
  assert.equal(list.children.length, 1);
  ui.node("debug-search").value = "nozzle_temper";
  ui.renderDebugFrames();
  assert.equal(list.children.length, 0);
  assert.match(ui.node("debug-empty").textContent, /没有匹配/);
  ui.state.debugPaused = true;
  ui.renderDiagnostics({frames: []});
  assert.equal(ui.state.debugFrames.length, 3);
});

test("腔温区分有效读数、零值、旧数据和未知，不借用 AMS 温度", () => {
  const ui = page(async () => ok({}));
  const at = Date.now();
  const data = status({auth: {state: "signed-in"}, config: {printerId: "x"}, printer: {state: {
    chamber: {current: 0}, freshness: {fields: {"chamber.current": {at, stale: false}}},
  }}});
  ui.renderStatus(data);
  assert.equal(ui.node("chamber-text").textContent, "0℃");
  data.printer.state.chamber.current = 35.6;
  data.printer.state.freshness.fields["chamber.current"].stale = true;
  ui.renderStatus(data);
  assert.equal(ui.node("chamber-text").textContent, "36℃（旧数据）");
  data.printer.state.freshness.fields["chamber.current"] = {at: at - 301000, stale: false};
  ui.renderStatus(data);
  assert.match(ui.node("chamber-text").textContent, /旧数据/);
  data.printer.state.chamber.current = null;
  ui.renderStatus(data);
  assert.equal(ui.node("chamber-text").textContent, "未知");
  delete data.printer.state.chamber;
  data.printer.state.ams = {units: [{id: "0", temp: 40}]};
  ui.renderStatus(data);
  assert.equal(ui.node("chamber-text").textContent, "未知");
  ui.state.status = data;
  assert.equal(ui.diagnosticExport().status.printerState.chamber.current, null);
});

test("后台按当前机型隐藏不存在的传感器，切换机型恢复对应行", () => {
  const ui = page(async () => ok({}));
  const data = status({auth: {state: "signed-in"}, config: {printerId: "x"},
    devices: [{id: "x", model: "A1"}], printer: {state: {
      nozzle: {current: 0}, bed: {current: 0}, chamber: {current: 0},
      fans: {part: 0, auxiliary: 0, chamber: 0, heatbreak: 0},
      ams: {units: [{id: "0", slots: [{id: "0", remaining: 50, material: "PLA"}]}]},
    }}});
  ui.renderStatus(data);
  assert.equal(ui.node("sensor-nozzle").hidden, false);
  assert.equal(ui.node("sensor-bed").hidden, false);
  assert.equal(ui.node("sensor-fan-part").hidden, false);
  assert.equal(ui.node("sensor-fan-heatbreak").hidden, false);
  for (const key of ["chamber", "fan-auxiliary", "fan-chamber"])
    assert.equal(ui.node(`sensor-${key}`).hidden, true);
  let slot = amsSlots(ui)[0];
  assert.match(textOf(slot), /AMS lite/);
  assert.equal(nodesByClass(slot, "ams-remaining").length, 0);
  assert.doesNotMatch(textOf(slot), /50%/);
  data.devices[0].model = "X1 Carbon";
  ui.renderStatus(data);
  assert.equal(ui.node("sensor-chamber").hidden, false);
  assert.equal(ui.node("sensor-fan-auxiliary").hidden, false);
  slot = amsSlots(ui)[0];
  assert.match(amsParts(slot).remaining, /^50%/);
  assert.match(amsParts(slot).material, /^PLA/);
  data.printer.state = {};
  data.devices[0].model = "未知新机型";
  ui.renderStatus(data);
  assert.equal(ui.node("temperature-card").hidden, true);
  assert.equal(ui.node("fan-card").hidden, true);
  assert.equal(ui.node("ams-section").hidden, true);
});

test("AMS 按各单元型号独立展示，未知类型不套用已知名称", () => {
  const ui = page(async () => ok({}));
  const data = status({auth: {state: "signed-in"}, config: {printerId: "x"},
    devices: [{id: "x", model: "X1 Carbon"}], printer: {state: {ams: {units:
      ["1", "2", "3", "4", "f"].map((rawInfo, id) => ({id: String(id), rawInfo,
        slots: [{id: "0", material: "PLA", remaining: 0}]}))
    }}}});
  ui.renderStatus(data);
  const slots = amsSlots(ui);
  assert.equal(slots.length, 5);
  const texts = slots.map(textOf);
  assert.match(texts[0], /AMS 0.*PLA.*0%/);
  assert.match(texts[1], /AMS lite 1/);
  assert.equal(amsParts(slots[1]).remaining, "");
  assert.doesNotMatch(texts[1], /0%/);
  assert.match(texts[2], /AMS 2 Pro 2/);
  assert.match(amsParts(slots[2]).remaining, /^0%/);
  assert.match(texts[3], /AMS HT 3/);
  assert.match(texts[4], /AMS 4（类型未知）/);
});

test("AMS 3H shows nine reported slots and separate zone sensors without cabinet readings", () => {
  const ui = page(async () => ok({}));
  const at = Date.now();
  const data = status({auth: {state: "signed-in"}, config: {printerId: "x"},
    devices: [{id: "x", model: "H3C"}], printer: {state: {ams: {units: [{id: "0", model: "AMS 3H", rawInfo: "7",
      temperature: 99, humidity: 99,
      zones: [{id: "0", temperature: 0, humidity: 0, dryingMinutes: 0}, {id: "1", temperature: 45.5, humidity: null}],
      slots: Array.from({length: 9}, (_, id) => ({id: String(id), material: "PLA", remaining: id})),
    }]}, freshness: {ams: {units: {0: {zones: {0: {temperature: {at, stale: false}, humidity: {at, stale: true}, dryingMinutes: {at, stale: false}}}}}}}}}});
  ui.renderStatus(data);
  const zones = amsEntries(ui, "ams-zone");
  const slots = amsSlots(ui);
  assert.equal(ui.node("ams-list").children.length, 11);
  assert.equal(zones.length, 2);
  assert.equal(slots.length, 9);
  assert.match(textOf(zones[0]), /AMS 3H 0.*分区 1.*温度：0℃.*湿度：0%（旧数据）/);
  assert.match(textOf(zones[1]), /分区 2.*温度：46℃/);
  assert.doesNotMatch(textOf(zones[1]), /湿度/);
  assert.match(textOf(slots[8]), /AMS 3H 0.*槽位 8/);
  assert.ok(!ui.node("ams-list").children.some((item) => textOf(item).includes("99℃")));
  data.printer.state.ams.units[0].zones = null;
  data.printer.state.ams.units[0].slots = [{id: "8", material: "PLA"}];
  ui.renderStatus(data);
  assert.equal(ui.node("ams-list").children.length, 1);
});
