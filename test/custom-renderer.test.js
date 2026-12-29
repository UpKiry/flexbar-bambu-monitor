const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDashboardModel } = require("../src/display/dashboard");
const { renderCustomDashboard, COLORS } = require("../src/display/custom-renderer");
const { createDefaultDisplay, cloneDisplay, allocateRail } = require("../src/display/custom-layout");
const ops = require("../src/admin/client/display-draft");
const { buildSampleModel, printingState, markFreshness } = require("../src/admin/client/display-samples");

function fakeCanvas() {
  const calls = [];
  let font = "";
  let fillStyle = "";
  const ctx = {
    get font() { return font; },
    set font(value) { font = value; },
    get fillStyle() { return fillStyle; },
    set fillStyle(value) { fillStyle = value; },
    globalAlpha: 1,
    save() { calls.push(["save"]); },
    restore() { calls.push(["restore"]); },
    scale(...args) { calls.push(["scale", ...args]); },
    fillRect(...args) { calls.push(["fillRect", ...args, fillStyle]); },
    fillText(value, x, y) { calls.push(["fillText", value, x, y, font, fillStyle]); },
    measureText(value) {
      const size = Number((font.match(/ (\d+)px/) || [0, 12])[1]) || 12;
      const used = Array.from(String(value)).reduce((sum, ch) => sum + (/[\u2e80-\uffff]/.test(ch) ? size : ch === " " ? size * 0.28 : size * 0.56), 0);
      return { width: used };
    },
    beginPath() {},
    arc(...args) { calls.push(["arc", ...args]); },
    fill() {},
    rect(...args) { calls.push(["rect", ...args]); },
    clip() { calls.push(["clip"]); },
    _getFont() { return font; },
    _setFont(value) { font = value; },
    _getFillStyle() { return fillStyle; },
    _setFillStyle(value) { fillStyle = value; },
  };
  return {
    calls,
    getContext: (kind) => kind === "2d" ? ctx : null,
    texts: () => calls.filter((c) => c[0] === "fillText"),
    textValues: () => calls.filter((c) => c[0] === "fillText").map((c) => c[1]),
    rects: () => calls.filter((c) => c[0] === "fillRect"),
  };
}

function render(model, display, width) {
  const canvas = fakeCanvas();
  renderCustomDashboard(canvas, model, display, width ? { width } : {});
  return canvas;
}

function onlyAms(display, sizes = {}) {
  display.modules.forEach((mod) => { if (mod.type !== "ams" && mod.type !== "fault") mod.enabled = false; });
  for (const mod of display.modules) if (mod.type === "ams" && sizes[mod.unitId]) mod.size = sizes[mod.unitId];
  return display;
}

const now = Date.UTC(2026, 11, 29, 12);

test("默认模块轨道绘制系统栏、全部内置指标并按实际顺序排布", () => {
  const display = createDefaultDisplay();
  const model = buildSampleModel("printing", now);
  const canvas = render(model, display);
  const texts = canvas.textValues();
  assert.equal(texts[0], "测试设备 X1");
  assert.equal(canvas.texts()[0][2], 22);
  assert.ok(texts.includes("设备在线"));
  assert.ok(texts.includes("当前任务"));
  assert.ok(texts.some((text) => text.startsWith("关节支架") && text.endsWith("…")), "长任务名按实际字宽截断为省略号");
  for (const expected of ["打印中", "层", "42", "%", "预计剩余", "预计 ", " 完成", "1h 1m", "喷嘴 / 目标", "215", "220", "热床 / 目标", "60", "腔温", "38", "部件", "80%", "热端", "55%", "辅助", "45%", "排风", "30%", "AMS 2 Pro · 0", "PLA 橘", "78%", "最近设备上报"]) {
    assert.ok(texts.some((text) => text === expected || text.includes(expected)), `缺少文本 ${expected}`);
  }
  // 进度线按百分比绘制：底部有整段轨道与按 42% 比例的填充。
  const allocated = allocateRail(display);
  assert.equal(canvas.rects().some((c) => c[1] === 0 && c[2] === 0 && c[3] === 3 && c[4] === 60), false, "系统栏最左侧不绘制竖条装饰");
  assert.ok(texts.includes(model.ui.eta.text), "预计完成时间点出现在默认模板");
  assert.equal(model.ui.eta.stale, false);
  const progress = allocated.find((item) => item.id === "print");
  const track = canvas.rects().find((c) => c[2] === 52 && c[4] === 2 && c[5] === COLORS.divider);
  assert.ok(track);
  assert.equal(track[3], progress.width - 22);
  const fill = canvas.rects().find((c) => c[2] === 52 && c[4] === 2 && c[5] === COLORS.accent);
  assert.ok(fill);
  assert.ok(Math.abs(fill[3] - (progress.width - 22) * 0.42) < 0.001);
  const taskLabel = canvas.texts().find((c) => c[1] === "当前任务");
  assert.equal(taskLabel[2], allocated.find((item) => item.id === "job").x + 12);
});

test("模块隐藏后后续模块前移并重新分配宽度，排序改变绘制横向位置", () => {
  const base = createDefaultDisplay();
  const hidden = cloneDisplay(base);
  hidden.modules.find((m) => m.id === "job").enabled = false;
  hidden.modules.find((m) => m.id === "fans").enabled = false;
  const canvasHidden = render(buildSampleModel("printing", now), hidden);
  assert.equal(canvasHidden.textValues().includes("当前任务"), false);
  assert.equal(canvasHidden.textValues().includes("部件"), false);
  const layerPos = canvasHidden.texts().find((c) => c[1] === "层")[2];
  const baseCanvas = render(buildSampleModel("printing", now), base);
  const baseLayerPos = baseCanvas.texts().find((c) => c[1] === "层")[2];
  assert.ok(layerPos < baseLayerPos, "隐藏合并后的任务与状态模块后层数应前移");

  const reordered = cloneDisplay(base);
  const order = reordered.modules.map((m) => m.id);
  const from = order.indexOf("remaining");
  const [remaining] = reordered.modules.splice(from, 1);
  reordered.modules.splice(0, 0, remaining);
  const canvasReordered = render(buildSampleModel("printing", now), reordered);
  const first = allocateRail(reordered)[0];
  assert.equal(first.id, "remaining");
  const firstLabel = canvasReordered.texts().find((c) => c[1] === "预计剩余");
  assert.equal(firstLabel[2], first.x + 12);
  assert.equal(first.x, 180);
});

test("允许隐藏全部可选模块，仅保留固定系统栏和触摸反馈", () => {
  const display = createDefaultDisplay();
  display.modules.forEach((mod) => { mod.enabled = false; });
  const model = buildSampleModel("printing", now);
  model.ui.feedback = { text: "已请求完整状态，等待设备上报", level: "success" };
  const canvas = render(model, display);
  const texts = canvas.textValues();
  assert.ok(texts.includes("测试设备 X1"));
  assert.ok(texts.includes("设备在线"));
  assert.equal(texts.includes("当前任务"), false);
  assert.equal(texts.includes("打印中"), false);
  const feedback = canvas.texts().find((c) => c[1] === "已请求完整状态，等待设备上报");
  assert.deepEqual([feedback[2], feedback[3]], [202, 14]);
});

test("离线与旧值不清零：主值降色并保留「旧」附注，连接状态仍强制显示", () => {
  const display = createDefaultDisplay();
  const model = buildSampleModel("offline", now);
  const canvas = render(model, display);
  const texts = canvas.textValues();
  assert.ok(texts.includes("设备离线"));
  for (const value of ["打印中", "42", "36", "100", "1h 1m", "215", "220", "80%", "78%"]) {
    assert.ok(texts.includes(value), `旧值 ${value} 不应消失`);
  }
  assert.ok(texts.some((text) => text.startsWith("PLA")), "AMS 旧材质仍保留（超宽按字宽截断）");
  const oldBadges = canvas.texts().filter((c) => c[1] === "旧");
  assert.ok(oldBadges.length >= 6);
  assert.equal(oldBadges[0][5], COLORS.amber);
  const staleActivity = canvas.texts().find((c) => c[1] === "打印中");
  assert.equal(staleActivity[5], COLORS.stale);
  assert.equal(model.ui.eta.stale, true, "离线时预计完成时刻同样标旧");
  const staleEta = canvas.texts().find((c) => c[1] === model.ui.eta.text);
  assert.ok(staleEta);
  assert.equal(staleEta[5], COLORS.stale);
  const amsMaterial = canvas.texts().find((c) => c[1].startsWith("PLA"));
  assert.equal(amsMaterial[5], COLORS.stale);
});

test("纯文本别名与前后缀只作用于允许模块，旧标记仍绑定原始读数", () => {
  const display = cloneDisplay(createDefaultDisplay());
  const job = display.modules.find((m) => m.id === "job");
  job.label = "作业";
  job.prefix = "任";
  job.suffix = "完";
  const remaining = display.modules.find((m) => m.id === "remaining");
  remaining.label = "还剩";
  remaining.suffix = "余";
  const temperature = display.modules.find((m) => m.id === "temperature");
  temperature.nozzleLabel = "喷头 / 目标";
  temperature.bedLabel = "平台 / 目标";
  temperature.chamberLabel = "机舱";
  display.modules.find((m) => m.id === "updated").label = "更新于";
  const print = display.modules.find((m) => m.id === "print");
  print.layerPrefix = "第";
  print.progressSuffix = "成";
  const model = buildSampleModel("printing", now);
  model.ui.task = { text: "样件", stale: true };
  const canvas = render(model, display);
  const texts = canvas.textValues();
  const decoratedTask = canvas.texts().find((c) => c[1] === "任样件完");
  assert.ok(decoratedTask, "别名、前后缀与任务读数一起呈现");
  assert.equal(decoratedTask[5], COLORS.stale);
  assert.ok(texts.includes("旧"));
  assert.ok(texts.includes("作业"));
  assert.ok(texts.includes("打印中"), "状态值不能被任务别名覆盖");
  assert.ok(texts.includes("还剩"));
  assert.ok(texts.includes("1h 1m余"));
  assert.ok(texts.includes("喷头 / 目标"));
  assert.ok(texts.includes("平台 / 目标"));
  assert.ok(texts.includes("机舱"));
  assert.ok(texts.includes("更新于"));
  assert.ok(texts.includes("第"), "层数前缀应显示");
  assert.ok(texts.includes("成"), "进度后缀应显示");
});

test("AMS 逐单元按实际型号显示；Lite 不显示余量，未知类型不猜名称，缺失保留占位", () => {
  let display = onlyAms(cloneDisplay(createDefaultDisplay()));
  display = ops.addAmsModule(display, "1");
  display = ops.addAmsModule(display, "2");
  display = ops.addAmsModule(display, "3");
  display = ops.setModuleSize(display, "ams:1", "compact");
  display = ops.setModuleSize(display, "ams:2", "compact");
  display = ops.setModuleSize(display, "ams:3", "compact");
  const mixed = render(buildSampleModel("ams-mixed", now), display);
  const texts = mixed.textValues();
  for (const heading of ["AMS · 0", "AMS lite · 1", "AMS 2 Pro · 2", "AMS HT · 3"]) {
    assert.ok(texts.includes(heading), `缺少实际型号标题 ${heading}`);
  }
  assert.ok(texts.includes("78%"), "普通 AMS 显示余量");
  assert.ok(texts.includes("56%"), "AMS HT 按实际上报显示余量");
  assert.equal(texts.includes("95%"), false, "AMS Lite 即使上报余量也不展示");
  assert.equal(texts.includes("88%"), false);

  const unknown = render(buildSampleModel("ams-unknown", now), createDefaultDisplay());
  assert.ok(unknown.textValues().includes("AMS（类型未知） · 0"));
  assert.equal(unknown.textValues().some((text) => text.includes("Pro") || text.includes("Lite")), false);
  assert.ok(unknown.textValues().includes("空槽"), "未知类型下显式空槽仍只显示空槽");

  const missing = render(buildSampleModel("ams-disconnected", now), createDefaultDisplay());
  assert.ok(missing.textValues().includes("AMS · 0"));
  assert.ok(missing.textValues().includes("暂无数据"));
});

test("AMS 槽位数随档位显示：紧凑 2、标准 4、宽最多 9，并显示 +N 槽", () => {
  const base = onlyAms(cloneDisplay(createDefaultDisplay()));
  const model = buildSampleModel("ams-nine", now);
  const compact = render(model, ops.setModuleSize(base, "ams:0", "compact"));
  assert.ok(compact.textValues().includes("0:1"));
  assert.equal(compact.textValues().includes("0:2"), false);
  assert.ok(compact.textValues().includes("+7 槽"));

  const standard = render(model, cloneDisplay(base));
  assert.ok(standard.textValues().includes("0:3"));
  assert.equal(standard.textValues().includes("0:4"), false);
  assert.ok(standard.textValues().includes("+5 槽"));

  const wide = render(model, ops.setModuleSize(base, "ams:0", "wide"));
  assert.ok(wide.textValues().includes("0:8"));
  assert.equal(wide.textValues().some((text) => /^\+\d+ 槽$/.test(text)), false);
  assert.ok(wide.textValues().includes("空槽"), "九槽样例中显式空槽只显示空槽");
});

test("新鲜空槽不泄露旧色旧料；旧空槽证据显示旧标记且仍不显示旧料", () => {
  const display = onlyAms(cloneDisplay(createDefaultDisplay()));
  const model = buildSampleModel("printing", now);
  const fresh = render(model, display);
  assert.ok(fresh.textValues().includes("空槽"));
  assert.equal(fresh.textValues().includes("PLA 红"), false);
  assert.equal(fresh.textValues().includes("12%"), false);
  // 空槽色条只使用分隔线颜色，不采用上报的旧颜色 #FF0000。
  const emptyCellColorBars = fresh.rects().filter((c) => c[3] === 5 && c[4] === 22 && c[5] === COLORS.divider);
  assert.ok(emptyCellColorBars.length > 0);
  assert.equal(fresh.rects().some((c) => c[5] === "#FF0000"), false);

  const staleModel = buildSampleModel("printing", now);
  staleModel.ui.amsUnits[0].slots[3].exists = { text: "空", stale: true };
  const stale = render(staleModel, display);
  const empty = stale.texts().find((c) => c[1] === "空槽");
  assert.ok(empty);
  assert.equal(empty[5], COLORS.stale);
  assert.ok(stale.texts().some((c) => c[1] === "旧" && c[2] > empty[2]));
  assert.equal(stale.textValues().includes("PLA 红"), false);
});

test("同型号多台 AMS 按单元 ID 独立展示不同数据", () => {
  let display = onlyAms(cloneDisplay(createDefaultDisplay()));
  display = ops.addAmsModule(display, "1");
  display = ops.setModuleSize(display, "ams:0", "compact");
  display = ops.setModuleSize(display, "ams:1", "compact");
  const canvas = render(buildSampleModel("ams-multi-same", now), display);
  const texts = canvas.textValues();
  assert.ok(texts.includes("AMS 2 Pro · 0"));
  assert.ok(texts.includes("AMS 2 Pro · 1"));
  assert.ok(texts.includes("PLA 橘"), "单元 0 的材质");
  assert.ok(texts.includes("PETG 青"), "单元 1 的材质");
});

test("风扇所有档位都展示机型允许的全部通道，紧凑档不隐藏任何风扇", () => {
  const display = cloneDisplay(createDefaultDisplay());
  display.modules.forEach((mod) => { if (mod.type !== "fans" && mod.type !== "fault") mod.enabled = false; });
  display.modules.find((m) => m.id === "fans").size = "compact";
  const canvas = render(buildSampleModel("printing", now), display);
  for (const label of ["部件", "热端", "辅助", "排风", "80%", "55%", "45%", "30%"]) {
    assert.ok(canvas.textValues().includes(label), `紧凑档缺少风扇 ${label}`);
  }
});

test("故障详情启用时按需接管可选区域；历史故障区分颜色与标题", () => {
  const model = buildSampleModel("fault", now);
  const active = render(model, createDefaultDisplay());
  const texts = active.textValues();
  assert.ok(texts.includes("设备报告故障 · 原始信息"));
  assert.ok(texts.includes("错误 0x12 · 代码 ABCD · HMS H001/A2/M3"));
  assert.equal(texts.includes("当前任务"), false, "接管期间不绘制普通模块");
  assert.equal(texts.includes("部件"), false);
  assert.ok(texts.includes("测试设备 X1"));
  assert.ok(texts.includes("设备在线"));
  const heading = active.texts().find((c) => c[1] === "设备报告故障 · 原始信息");
  assert.equal(heading[5], COLORS.red);

  const historyModel = buildSampleModel("fault", now);
  historyModel.ui.fault = { ...historyModel.ui.fault, stale: true };
  historyModel.ui.tone = "normal";
  const history = render(historyModel, createDefaultDisplay());
  const historyHeading = history.texts().find((c) => c[1] === "历史故障 · 原始信息");
  assert.ok(historyHeading);
  assert.equal(historyHeading[5], COLORS.stale);

  const disabled = cloneDisplay(createDefaultDisplay());
  disabled.modules.find((m) => m.id === "fault").enabled = false;
  const fallback = render(model, disabled);
  assert.equal(fallback.textValues().includes("设备报告故障 · 原始信息"), false);
  assert.ok(fallback.textValues().includes("当前任务"), "关闭故障详情后仍展示普通自定义模块");
  const warning = fallback.texts().find((c) => c[1] === "设备报告故障");
  assert.ok(warning, "活跃故障仍出现不可关闭的紧凑系统警告");
  assert.equal(warning[5], COLORS.red);
  assert.equal(warning[2], 208);
});

test("历史故障关闭详情接管时不出现活跃警告；触摸反馈临时替代紧凑警告", () => {
  const disabled = cloneDisplay(createDefaultDisplay());
  disabled.modules.find((m) => m.id === "fault").enabled = false;
  const historyModel = buildSampleModel("fault", now);
  historyModel.ui.fault = { ...historyModel.ui.fault, stale: true };
  historyModel.ui.faultActive = false;
  historyModel.ui.urgent = true;
  const history = render(historyModel, disabled);
  assert.ok(history.textValues().includes("当前任务"));
  assert.equal(history.textValues().includes("设备报告故障"), false);

  const model = buildSampleModel("fault", now);
  model.ui.feedback = { text: "已请求完整状态，等待设备上报", level: "success" };
  const feedback = render(model, disabled);
  assert.ok(feedback.textValues().includes("已请求完整状态，等待设备上报"));
  assert.equal(feedback.textValues().includes("设备报告故障"), false, "反馈优先，结束后下一帧恢复警告");
});

test("未登录与未选打印机时显示阻断提示，不渲染自定义可选模块或故障面板", () => {
  const display = createDefaultDisplay();
  const signedOut = render(buildSampleModel("signed-out", now), display);
  assert.ok(signedOut.textValues().includes("请登录"));
  assert.ok(signedOut.textValues().includes("在插件设置中登录 Bambu 账号"));
  assert.equal(signedOut.textValues().includes("当前任务"), false);
  const noPrinter = render(buildSampleModel("no-printer", now), display);
  assert.ok(noPrinter.textValues().includes("请选择打印机"));
  assert.equal(noPrinter.textValues().includes("当前任务"), false);
});

test("预计完成只在打印中推算：暂停、空闲、失败不显示，跨天与跨年使用正确日期", () => {
  const display = cloneDisplay(createDefaultDisplay());
  display.modules.forEach((mod) => { if (mod.id !== "remaining" && mod.type !== "fault") mod.enabled = false; });
  const local = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  const at = local(2026, 12, 29, 10, 5);
  const state = printingState(at);
  state.remainingMinutes = 61;
  const sameDay = buildDashboardModel({ state, link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "X1", model: "X1 Carbon", now: at });
  assert.equal(sameDay.ui.eta.text, "11:06");
  assert.equal(sameDay.ui.eta.stale, false);
  const texts = render(sameDay, display).textValues();
  assert.ok(texts.includes("预计 "));
  assert.ok(texts.includes("11:06"));
  assert.ok(texts.includes(" 完成"));
  assert.ok(texts.includes("1h 1m"));

  const late = local(2026, 12, 29, 23, 30);
  const lateState = printingState(late); lateState.remainingMinutes = 45;
  const tomorrow = buildDashboardModel({ state: lateState, link: { state: "connected" }, signedIn: true, hasPrinter: true, model: "X1 Carbon", now: late });
  assert.equal(tomorrow.ui.eta.text, "明天 00:15");
  const daytime = local(2026, 12, 29, 20, 0);
  const longState = printingState(daytime); longState.remainingMinutes = 48 * 60;
  assert.equal(buildDashboardModel({ state: longState, link: { state: "connected" }, signedIn: true, hasPrinter: true, model: "X1 Carbon", now: daytime }).ui.eta.text, "12月31日 20:00");
  const yearEnd = local(2026, 12, 31, 20, 0);
  const nextYearState = printingState(yearEnd); nextYearState.remainingMinutes = 5 * 60;
  assert.equal(buildDashboardModel({ state: nextYearState, link: { state: "connected" }, signedIn: true, hasPrinter: true, model: "X1 Carbon", now: yearEnd }).ui.eta.text, "2027年1月1日 01:00");

  for (const activity of ["paused", "idle", "finished", "failed"]) {
    const paused = printingState(at); paused.activity = activity; paused.remainingMinutes = 61;
    markFreshness(paused, at);
    const model = buildDashboardModel({ state: paused, link: { state: "connected" }, signedIn: true, hasPrinter: true, model: "X1 Carbon", now: at });
    assert.equal(model.ui.eta.text, "—", `${activity} 不应显示预计完成`);
    assert.equal(model.ui.eta.stale, false);
    const canvas = render(model, display).textValues();
    assert.equal(canvas.some((text) => /^\d\d:\d\d$/.test(text) || text.startsWith("明天 ") || text.includes("12月")), false);
  }
});

test("预览样例覆盖暂停不推算与次日预计完成", () => {
  const at = new Date(2026, 11, 29, 23, 30, 0, 0).getTime();
  const display = cloneDisplay(createDefaultDisplay());
  const paused = buildSampleModel("paused", at);
  assert.equal(paused.ui.activity.text, "已暂停");
  assert.equal(paused.ui.eta.text, "—");
  const pausedTexts = render(paused, display).textValues();
  assert.ok(pausedTexts.includes("1h 1m"), "暂停仍显示真实剩余时长");
  assert.equal(pausedTexts.some((value) => /^预计 /.test(value)), false);

  const nextDay = buildSampleModel("eta-tomorrow", at);
  assert.equal(nextDay.ui.activity.text, "打印中");
  assert.equal(nextDay.ui.eta.text, "明天 09:30");
  assert.equal(nextDay.ui.eta.stale, false);
  const texts = render(nextDay, display).textValues();
  assert.ok(texts.includes("明天 09:30"));
  assert.ok(texts.includes("10h 0m"));
});

test("剩余与完成可独立显隐；仅预计完成时放大时间点，紧凑档为时间留出空间", () => {
  const model = buildSampleModel("printing", now);
  const etaOnly = cloneDisplay(createDefaultDisplay());
  etaOnly.modules.forEach((mod) => { if (mod.id !== "remaining" && mod.type !== "fault") mod.enabled = false; });
  const remaining = etaOnly.modules.find((m) => m.id === "remaining");
  remaining.showRemaining = false;
  remaining.showEta = true;
  const etaCanvas = render(model, etaOnly);
  assert.ok(etaCanvas.textValues().includes("预计完成"));
  assert.ok(etaCanvas.textValues().includes(model.ui.eta.text));
  assert.equal(etaCanvas.textValues().includes("1h 1m"), false);
  const topEta = etaCanvas.texts().find((c) => c[1] === model.ui.eta.text);
  assert.equal(topEta[5], COLORS.accent, "完成时刻作为主读数时使用 Mauve 强调");
  const compactEta = render(model, ops.setModuleSize(etaOnly, "remaining", "compact")).texts().find((c) => c[1] === model.ui.eta.text);
  assert.ok(compactEta, "紧凑档时间点完整保留");
  assert.ok(Number((compactEta[4].match(/ (\d+)px/) || [])[1]) >= 16);

  const durationOnly = cloneDisplay(etaOnly);
  const duration = durationOnly.modules.find((m) => m.id === "remaining");
  duration.showRemaining = true; duration.showEta = false;
  const durationCanvas = render(model, durationOnly).textValues();
  assert.ok(durationCanvas.includes("1h 1m"));
  assert.ok(durationCanvas.includes("预计剩余"));
  assert.equal(durationCanvas.includes("预计完成"), false);
  assert.equal(durationCanvas.includes(model.ui.eta.text), false);
  assert.equal(durationCanvas.some((text) => text === " 完成"), false);
});

test("任务与状态、层数与进度可分别显隐；进度条是独立设置且过长时按字宽截断", () => {
  const model = buildSampleModel("printing", now);
  const statusOnly = cloneDisplay(createDefaultDisplay());
  statusOnly.modules.find((m) => m.id === "job").showTask = false;
  statusOnly.modules.find((m) => m.id === "job").showStatus = true;
  const statusCanvas = render(model, statusOnly);
  assert.ok(statusCanvas.textValues().includes("打印中"));
  assert.equal(statusCanvas.textValues().includes("当前任务"), false);
  assert.equal(statusCanvas.textValues().some((text) => text.startsWith("关节支架")), false);
  const status = statusCanvas.texts().find((c) => c[1] === "打印中");
  assert.equal(status[5], COLORS.green, "打印状态保持正常语义绿");

  const taskOnly = cloneDisplay(createDefaultDisplay());
  taskOnly.modules.find((m) => m.id === "job").showStatus = false;
  const taskCanvas = render(model, taskOnly);
  assert.ok(taskCanvas.textValues().includes("当前任务"));
  assert.ok(taskCanvas.textValues().some((text) => text.startsWith("关节支架")));
  assert.equal(taskCanvas.textValues().includes("打印中"), false);

  const progressOnly = cloneDisplay(createDefaultDisplay());
  progressOnly.modules.find((m) => m.id === "print").showLayers = false;
  progressOnly.modules.find((m) => m.id === "print").showProgress = true;
  const pCanvas = render(model, progressOnly);
  assert.ok(pCanvas.textValues().includes("42"));
  assert.equal(pCanvas.textValues().includes("层"), false);
  assert.ok(pCanvas.rects().some((c) => c[2] === 52 && c[4] === 2 && c[5] === COLORS.accent), "仅进度仍显示进度条");

  const layersAndBar = cloneDisplay(createDefaultDisplay());
  const print = layersAndBar.modules.find((m) => m.id === "print");
  print.showLayers = true; print.showProgress = false; print.showBar = true;
  const layerBar = render(model, layersAndBar);
  assert.ok(layerBar.textValues().includes("层"));
  assert.equal(layerBar.textValues().includes("42"), false);
  assert.ok(layerBar.rects().some((c) => c[2] === 52 && c[4] === 2 && c[5] === COLORS.accent), "关闭进度数字仍可独立保留进度条");

  const noBar = cloneDisplay(layersAndBar);
  noBar.modules.find((m) => m.id === "print").showBar = false;
  const plain = render(model, noBar);
  assert.equal(plain.rects().some((c) => c[2] === 52 && c[4] === 2), false);
  assert.ok(plain.textValues().includes("层"));
});

test("温度按设备能力自动显隐三个传感器并支持目标温度开关，风扇同样按能力与设置过滤", () => {
  const model = buildSampleModel("printing", now);
  const full = render(model, createDefaultDisplay()).textValues();
  for (const value of ["喷嘴 / 目标", "215", "220", "热床 / 目标", "60", "腔温", "38"]) assert.ok(full.includes(value), `完整温度缺少 ${value}`);

  const reduced = cloneDisplay(createDefaultDisplay());
  const temperature = reduced.modules.find((m) => m.id === "temperature");
  temperature.showNozzle = false; temperature.showBed = false; temperature.showChamber = true;
  temperature.chamberLabel = "机舱";
  const chamberOnly = render(model, reduced).textValues();
  assert.ok(chamberOnly.includes("机舱"));
  assert.ok(chamberOnly.includes("38"));
  assert.equal(chamberOnly.includes("喷嘴 / 目标"), false);
  assert.equal(chamberOnly.includes("热床 / 目标"), false);
  assert.equal(chamberOnly.includes("215"), false);

  const noTargets = cloneDisplay(createDefaultDisplay());
  noTargets.modules.find((m) => m.id === "temperature").showTargets = false;
  const noTargetModel = buildSampleModel("printing", now);
  noTargetModel.ui.nozzle.target = { text: "999", stale: false };
  const currentOnly = render(noTargetModel, noTargets).textValues();
  assert.ok(currentOnly.includes("喷嘴"));
  assert.ok(currentOnly.includes("热床"));
  assert.ok(currentOnly.includes("215"));
  assert.equal(currentOnly.includes("999"), false);
  assert.equal(currentOnly.includes("喷嘴 / 目标"), false);

  // A1 能力表没有腔温、辅助与腔体排风；即使样例状态里有这些键也不应显示。
  const a1State = printingState(now);
  const a1 = buildDashboardModel({ state: a1State, link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "A1", model: "A1", now });
  const a1Texts = render(a1, createDefaultDisplay()).textValues();
  assert.ok(a1Texts.includes("喷嘴 / 目标"));
  assert.ok(a1Texts.includes("热床 / 目标"));
  assert.equal(a1Texts.includes("腔温"), false);
  assert.ok(a1Texts.includes("部件"));
  assert.equal(a1Texts.includes("辅助"), false);
  assert.equal(a1Texts.includes("排风"), false);

  const fansReduced = cloneDisplay(createDefaultDisplay());
  const fanMod = fansReduced.modules.find((m) => m.id === "fans");
  fanMod.showPart = false; fanMod.showHeatbreak = false;
  const remainingFans = render(model, fansReduced).textValues();
  assert.ok(remainingFans.includes("辅助"));
  assert.ok(remainingFans.includes("排风"));
  assert.ok(remainingFans.includes("45%"));
  assert.ok(remainingFans.includes("30%"));
  assert.equal(remainingFans.includes("部件"), false);
  assert.equal(remainingFans.includes("热端"), false);
  assert.equal(remainingFans.includes("80%"), false);
  assert.equal(remainingFans.includes("55%"), false);

  const fansDisabledAllOnA1 = cloneDisplay(createDefaultDisplay());
  const a1Fans = fansDisabledAllOnA1.modules.find((m) => m.id === "fans");
  a1Fans.showPart = false; a1Fans.showHeatbreak = false;
  const placeholder = render(a1, fansDisabledAllOnA1).textValues();
  assert.ok(placeholder.includes("风扇"));
  assert.equal(placeholder.includes("部件"), false);
});

test("最近上报可隐藏秒与故障摘要；AMS 可独立隐藏材质和余量且不泄露空槽旧料", () => {
  const model = buildSampleModel("printing", now);
  model.ui.updated = { text: "20:00:07", stale: false };
  model.ui.updatedShort = { text: "20:00", stale: false };
  model.ui.fault = { text: "故障摘要示例", stale: false };
  const display = cloneDisplay(createDefaultDisplay());
  const updated = display.modules.find((m) => m.id === "updated");
  assert.ok(render(model, display).textValues().includes("20:00:07"));
  assert.ok(render(model, display).textValues().includes("故障摘要示例"));
  updated.showSeconds = false;
  const short = render(model, display).textValues();
  assert.ok(short.includes("20:00"));
  assert.equal(short.includes("20:00:07"), false);
  updated.showFault = false;
  assert.equal(render(model, display).textValues().includes("故障摘要示例"), false);

  let amsDisplay = onlyAms(cloneDisplay(createDefaultDisplay()));
  const ams = amsDisplay.modules.find((m) => m.id === "ams:0");
  ams.showMaterial = false; ams.showRemaining = true;
  const remainingOnly = render(buildSampleModel("printing", now), amsDisplay).textValues();
  assert.ok(remainingOnly.includes("78%"));
  assert.equal(remainingOnly.some((text) => text.startsWith("PLA")), false);
  ams.showMaterial = true; ams.showRemaining = false;
  const materialOnly = render(buildSampleModel("printing", now), amsDisplay).textValues();
  assert.ok(materialOnly.some((text) => text.startsWith("PLA")));
  assert.equal(materialOnly.includes("78%"), false);
  ams.showMaterial = false; ams.showRemaining = false;
  const chromeOnly = render(buildSampleModel("printing", now), amsDisplay).textValues();
  assert.ok(chromeOnly.includes("AMS 2 Pro · 0"));
  assert.ok(chromeOnly.includes("有"));
  assert.equal(chromeOnly.some((text) => text.startsWith("PLA") || text === "78%"), false);
  // 空槽始终只显示空槽，即使关闭材质与余量也保持原有空槽规则。
  amsDisplay = onlyAms(cloneDisplay(createDefaultDisplay()));
  const emptyAms = amsDisplay.modules.find((m) => m.id === "ams:0");
  emptyAms.showMaterial = false; emptyAms.showRemaining = false;
  const empty = render(buildSampleModel("ams-empty", now), amsDisplay).textValues();
  assert.ok(empty.includes("空槽"));
  assert.equal(empty.some((text) => text.includes("旧料")), false);
});

test("关闭历史故障接管只影响历史记录，活跃故障仍接管、关闭模块仍保留紧凑警告", () => {
  const historyModel = buildSampleModel("fault", now);
  historyModel.ui.fault = { ...historyModel.ui.fault, stale: true };
  historyModel.ui.tone = "normal";
  const display = cloneDisplay(createDefaultDisplay());
  display.modules.find((m) => m.id === "fault").takeHistorical = false;
  const history = render(historyModel, display).textValues();
  assert.equal(history.includes("历史故障 · 原始信息"), false);
  assert.ok(history.includes("当前任务"));
  assert.equal(history.includes("设备报告故障"), false, "历史记录不弹活跃警告");

  const active = render(buildSampleModel("fault", now), display).textValues();
  assert.ok(active.includes("设备报告故障 · 原始信息"));
  assert.equal(active.includes("当前任务"), false);
});

test("自定义渲染输出仍按传入宽度缩放，非法配置在渲染入口整体回退默认", () => {
  const canvas = render(buildSampleModel("printing", now), createDefaultDisplay(), 1085);
  assert.ok(canvas.calls.some((c) => c[0] === "scale" && c[1] === 0.5 && c[2] === 1));
  const broken = { version: 1, revision: 0, modules: [{ type: "unknown" }] };
  const fallback = render(buildSampleModel("printing", now), broken);
  assert.ok(fallback.textValues().includes("当前任务"));
  assert.ok(fallback.textValues().includes("AMS 2 Pro · 0"));
  assert.throws(() => renderCustomDashboard(fakeCanvas(), buildDashboardModel({}), createDefaultDisplay(), { width: 0 }), /width/);
  assert.throws(() => renderCustomDashboard({ getContext: () => null }, buildDashboardModel({}), createDefaultDisplay()), /Canvas 2D/);
});
