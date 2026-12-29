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
  const progress42 = canvas.texts().find((c) => c[1] === "42");
  const layer36 = canvas.texts().find((c) => c[1] === "36");
  assert.ok(progress42[2] < layer36[2], "进度百分比在层数左侧");
  assert.ok(canvas.texts().find((c) => c[1] === "%")[2] < canvas.texts().find((c) => c[1] === "层")[2]);
  const allocatedPrint = allocateRail(display).find((item) => item.id === "print");
  assert.equal(progress42[2], allocatedPrint.x + 12, "进度复用原层数位置作为左半区起点");
  assert.ok(texts.includes("设备在线"));
  assert.ok(texts.includes("当前任务"));
  assert.ok(texts.some((text) => text.startsWith("关节支架") && text.endsWith("…")), "长任务名按实际字宽截断为省略号");
  for (const expected of ["打印中", "层", "42", "%", "预计完成", "预计剩余", "1h 1m", "喷嘴", "215", "220°", "热床", "60", "60°", "腔温", "38", "45°", "部件", "80%", "热端", "55%", "辅助", "45%", "排风", "30%", "AMS 2 Pro · 0", "PLA", "PETG", "78%", "最近设备上报"]) {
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
  const firstTitle = canvasReordered.texts().find((c) => c[1] === "预计完成");
  assert.equal(firstTitle[2], first.x + 12, "排序后首个模块的主标题位于模块内左起点");
  const firstSecondary = canvasReordered.texts().find((c) => c[1] === "预计剩余");
  assert.ok(firstSecondary[2] > firstTitle[2], "辅助剩余时长与标签仍在同一模块右侧，不越出模块");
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
  for (const value of ["打印中", "42", "36", "100", "1h 1m", "215", "220°", "80%", "78%"]) {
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
  const customNozzle = canvas.texts().find((c) => c[1].startsWith("喷头"));
  const customBed = canvas.texts().find((c) => c[1].startsWith("平台"));
  assert.ok(customNozzle && customNozzle[1].endsWith("…"), "长标题按实际字宽截断，仍为原别名开头");
  assert.ok(customBed && customBed[1].endsWith("…"));
  assert.ok(texts.includes("220°"), "标题再长也优先保留目标温度小字");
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

test("AMS 槽位数随档位显示：紧凑 2、标准 4、宽最多 9，并显示 +N 槽；不绘制槽位编号或存在文字", () => {
  const base = onlyAms(cloneDisplay(createDefaultDisplay()));
  const model = buildSampleModel("ams-nine", now);
  const hasSlotChrome = (canvas) => canvas.textValues().some((text) => /^\d+$/.test(text) || /^\d+:\d+$/.test(text) || text === "有");
  const bottomRails = (canvas) => canvas.rects().filter((c) => c[2] === 52 && c[3] === 112 && c[4] === 4 && c[5] === COLORS.divider);
  const compact = render(model, ops.setModuleSize(base, "ams:0", "compact"));
  assert.ok(compact.textValues().includes("+7 槽"));
  assert.equal(bottomRails(compact).length, 2, "紧凑档只绘制前两个有料槽的颜色标签");
  assert.equal(hasSlotChrome(compact), false, "紧凑档不显示单独的槽位序号行或「有」");

  const standard = render(model, cloneDisplay(base));
  assert.ok(standard.textValues().includes("+5 槽"));
  assert.equal(bottomRails(standard).length, 4, "标准档绘制四个有料槽的颜色标签");
  assert.equal(hasSlotChrome(standard), false, "标准档不显示槽位序号或「有」");

  const wide = render(model, ops.setModuleSize(base, "ams:0", "wide"));
  assert.equal(wide.textValues().some((text) => /^\+\d+ 槽$/.test(text)), false);
  assert.equal(bottomRails(wide).length, 8, "九槽中空槽不绘制颜色标签");
  assert.ok(wide.textValues().includes("空槽"), "九槽样例中显式空槽只显示空槽");
  assert.equal(hasSlotChrome(wide), false, "宽档同样不显示任何槽位序号或「有」");
});

test("新鲜空槽不泄露旧色旧料；旧空槽证据显示旧标记且仍不显示旧料", () => {
  const display = onlyAms(cloneDisplay(createDefaultDisplay()));
  const model = buildSampleModel("printing", now);
  // 即使上游仍携带旧颜色名，空槽也只保留中性的空槽状态。
  model.ui.amsUnits[0].slots[3].material = { text: "PLA 红", stale: false };
  const fresh = render(model, display);
  assert.ok(fresh.textValues().includes("空槽"));
  assert.equal(fresh.textValues().includes("PLA 红"), false);
  assert.equal(fresh.textValues().includes("12%"), false);
  // 颜色标签水平位于槽位底部：仅三个有料槽各有一条中性底轨与内部耗材色，不采用空槽的旧颜色 #FF0000。
  const bottomRails = fresh.rects().filter((c) => c[2] === 52 && c[3] === 112 && c[4] === 4 && c[5] === COLORS.divider);
  assert.equal(bottomRails.length, 3);
  const colorTags = fresh.rects().filter((c) => c[2] === 53 && c[3] === 110 && c[4] === 2 && ["#FF7A45", "#2D7DFF", "#F5F5F5"].includes(c[5]));
  assert.equal(colorTags.length, 3);
  const emptyLabel = fresh.texts().find((c) => c[1] === "空槽");
  assert.ok(emptyLabel);
  assert.equal(bottomRails.some((c) => c[1] <= emptyLabel[2] && emptyLabel[2] < c[1] + c[3]), false, "空槽底部不绘制颜色标签或底轨");
  assert.equal(fresh.rects().some((c) => c[5] === "#FF0000"), false);
  assert.equal(fresh.rects().some((c) => c[3] === 5 && c[4] === 22), false, "颜色标签不再位于左侧");

  const staleModel = buildSampleModel("printing", now);
  staleModel.ui.amsUnits[0].slots[3].exists = { text: "空", stale: true };
  staleModel.ui.amsUnits[0].slots[3].material = { text: "PLA 红", stale: false };
  const stale = render(staleModel, display);
  const empty = stale.texts().find((c) => c[1] === "空槽");
  assert.ok(empty);
  assert.equal(empty[5], COLORS.stale);
  assert.ok(stale.texts().some((c) => c[1] === "旧" && c[2] > empty[2]));
  assert.equal(stale.textValues().includes("PLA 红"), false);
  assert.equal(stale.rects().some((c) => c[5] === "#FF0000"), false, "旧空槽证据也不展示旧颜色标签");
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
  assert.ok(texts.includes("PLA"), "材质仅写基础名称");
  assert.ok(texts.includes("PETG"), "材质仅写基础名称");
  assert.equal(texts.some((text) => /^(PLA|PETG|PA)\s+\S+/.test(text)), false, "不显示「PLA 橘」「PETG 青」等具体颜色名");
  const fills = canvas.rects().filter((c) => c[2] === 53 && c[3] === 110 && c[4] === 2).map((c) => c[5]);
  for (const color of ["#FF7A45", "#2D7DFF", "#66CCFF", "#FFD633"]) assert.ok(fills.includes(color), `单元 ${color} 的底部颜色标签独立绘制`);
});

test("风扇 1～3 路使用单行指标位与大号读数，只有 4 路才切成 2×2 两列栅格", () => {
  const fontSize = (call) => Number((call[4].match(/ (\d+)px/) || [])[1]);
  const model = buildSampleModel("printing", now);
  const onlyFans = (display = cloneDisplay(createDefaultDisplay())) => {
    display.modules.forEach((mod) => { if (mod.type !== "fans" && mod.type !== "fault") mod.enabled = false; });
    return display;
  };
  // 完整四路：保持两列两行紧凑键值，标签与整值在同一行。
  const fourCanvas = render(model, onlyFans());
  const fourTexts = fourCanvas.textValues();
  for (const label of ["部件", "热端", "辅助", "排风", "80%", "55%", "45%", "30%"]) assert.ok(fourTexts.includes(label), `四路缺少 ${label}`);
  for (const [label, y] of [["部件", 19], ["热端", 19], ["辅助", 42], ["排风", 42]]) {
    const call = fourCanvas.texts().find((c) => c[1] === label);
    assert.equal(call[3], y, `四路 ${label} 保持 2×2 行位置`);
    assert.equal(fontSize(call), 11);
  }
  const fourValue = fourCanvas.texts().find((c) => c[1] === "80%");
  assert.equal(fontSize(fourValue), 13);

  // 三路：只隐藏热端后保留三路，必须是一排大号仪表而不是 2×2 中空着一格。
  const threeDisplay = onlyFans();
  threeDisplay.modules.find((m) => m.id === "fans").showHeatbreak = false;
  const threeCanvas = render(model, threeDisplay);
  const threeLabels = ["部件", "辅助", "排风"].map((label) => threeCanvas.texts().find((c) => c[1] === label));
  assert.ok(threeLabels.every(Boolean));
  assert.ok(threeLabels.every((c) => c[3] === 15 && fontSize(c) === 12), "三路标签全部在单行顶部");
  assert.ok(threeLabels[0][2] < threeLabels[1][2] && threeLabels[1][2] < threeLabels[2][2]);
  const threeValue = threeCanvas.texts().find((c) => c[1] === "80%");
  assert.equal(threeValue[3], 39);
  assert.equal(fontSize(threeValue), 20, "三路读数位于下方大字行");

  // 两路与一路也沿用同样的单行指标位，并在同宽内适度放大读数。
  const twoDisplay = onlyFans();
  const twoMod = twoDisplay.modules.find((m) => m.id === "fans");
  twoMod.showAuxiliary = false; twoMod.showChamber = false;
  const twoCanvas = render(model, twoDisplay);
  assert.ok(twoCanvas.texts().filter((c) => c[1] === "部件" || c[1] === "热端").every((c) => c[3] === 15));
  assert.equal(fontSize(twoCanvas.texts().find((c) => c[1] === "80%")), 22);
  const oneDisplay = onlyFans();
  const oneMod = oneDisplay.modules.find((m) => m.id === "fans");
  oneMod.showHeatbreak = false; oneMod.showAuxiliary = false; oneMod.showChamber = false;
  const oneCanvas = render(model, oneDisplay);
  const oneValue = oneCanvas.texts().find((c) => c[1] === "80%");
  assert.equal(oneValue[3], 39);
  assert.equal(fontSize(oneValue), 24);
  for (const text of oneCanvas.textValues()) assert.equal(["热端", "辅助", "排风"].includes(text), false);
  // 紧凑档同样遵守四路才两列的规则；宽度仍与温度一致。
  const compactFour = onlyFans();
  for (const mod of compactFour.modules) if (mod.type === "fans") mod.size = "compact";
  const compactCanvas = render(model, compactFour);
  assert.equal(compactCanvas.texts().find((c) => c[1] === "部件")[3], 19);
  const allocated = allocateRail(createDefaultDisplay());
  assert.equal(allocated.find((item) => item.id === "fans").width, allocated.find((item) => item.id === "temperature").width);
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
  assert.ok(texts.includes("预计完成"));
  assert.ok(texts.includes("预计剩余"));
  assert.ok(texts.includes("11:06"));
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

  const bothCanvas = render(model, createDefaultDisplay());
  const fontSize = (call) => Number((call[4].match(/ (\d+)px/) || [])[1]);
  const etaMain = bothCanvas.texts().find((c) => c[1] === model.ui.eta.text);
  const durationSmall = bothCanvas.texts().find((c) => c[1] === "1h 1m");
  const titleMain = bothCanvas.texts().find((c) => c[1] === "预计完成");
  const durationLabel = bothCanvas.texts().find((c) => c[1] === "预计剩余");
  assert.ok(etaMain && durationSmall && titleMain && durationLabel);
  assert.equal(etaMain[3], 39, "预计完成时间移到下方主读数行");
  assert.equal(etaMain[5], COLORS.accent, "主完成时刻保留 Mauve 强调");
  assert.equal(fontSize(etaMain), 26);
  assert.equal(durationSmall[3], 15, "剩余时长移到顶部辅助行");
  assert.ok(fontSize(durationSmall) < fontSize(etaMain), "剩余时长降为小号辅助读数");
  assert.equal(durationSmall[5], COLORS.foreground);
  assert.ok(durationLabel[3] === titleMain[3], "「预计完成」与「预计剩余」标题位于同一行");
  assert.ok(titleMain[2] < durationLabel[2] && durationLabel[2] < durationSmall[2], "主标题在左，剩余标签与时长依次在右");
  assert.equal(titleMain[2], etaMain[2], "主标题和预计完成时间左对齐");
  assert.equal(titleMain[5], COLORS.secondary);
  assert.equal(durationLabel[5], COLORS.secondary);
  const bothAllocated = allocateRail(createDefaultDisplay()).find((item) => item.id === "remaining");
  assert.ok(durationSmall[2] + fontSize(durationSmall) * 3 < bothAllocated.x + bothAllocated.width, "辅助剩余时长不越出模块右边界");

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

test("温度三联把目标淡色小字放在标题右侧、放大当前值，并支持腔温目标", () => {
  const model = buildSampleModel("printing", now);
  assert.equal(model.ui.chamber.target.text, "45");
  const onlyTemp = (display = cloneDisplay(createDefaultDisplay())) => {
    display.modules.forEach((mod) => { if (mod.type !== "temperature" && mod.type !== "fault") mod.enabled = false; });
    return display;
  };
  const fullCanvas = render(model, onlyTemp());
  const full = fullCanvas.textValues();
  for (const value of ["喷嘴", "220°", "215", "热床", "60°", "60", "腔温", "45°", "38"]) assert.ok(full.includes(value), `完整温度缺少 ${value}`);
  assert.equal(full.some((value) => value.includes("/")), false, "默认标题与目标温度都没有斜杠");
  const fontSize = (call) => Number((call[4].match(/ (\d+)px/) || [])[1]);
  const call = (value) => fullCanvas.texts().find((c) => c[1] === value);
  const labelNozzle = call("喷嘴"), targetNozzle = call("220°"), currentNozzle = call("215");
  const labelBed = call("热床"), targetBed = call("60°"), currentBed = call("60");
  const labelChamber = call("腔温"), targetChamber = call("45°"), currentChamber = call("38");
  for (const item of [labelNozzle, targetNozzle, currentNozzle, labelBed, targetBed, currentBed, labelChamber, targetChamber, currentChamber]) assert.ok(item);

  // 目标淡色小字紧邻标题右侧：同基线、在标题之后、仍位于下一列标题之前。
  for (const [title, target] of [[labelNozzle, targetNozzle], [labelBed, targetBed], [labelChamber, targetChamber]]) {
    assert.equal(target[3], title[3], "目标与标题同一基线");
    assert.ok(target[2] > title[2], "目标在标题右边");
    assert.equal(target[5], COLORS.secondary, "目标用淡色次级文字");
    assert.ok(fontSize(target) < fontSize(title), "目标比标题更小");
    assert.equal(title[5], COLORS.secondary);
  }
  assert.ok(targetNozzle[2] < labelBed[2] && targetBed[2] < labelChamber[2], "目标不越过下一列");

  // 当前温度数字放大到标准三路 24px，位于标题下方；当前度数仍为小号淡色。
  for (const [title, current] of [[labelNozzle, currentNozzle], [labelBed, currentBed], [labelChamber, currentChamber]]) {
    assert.ok(current[3] > title[3], "当前大号数字在标题下方");
    assert.equal(current[2], title[2], "同列左对齐");
    assert.equal(current[5], COLORS.foreground);
    assert.equal(fontSize(current), 24);
  }
  const currentDegrees = fullCanvas.texts().filter((c) => c[1] === "°");
  assert.equal(currentDegrees.length, 3, "三路当前值各自带独立的小号度数符号");
  assert.ok(currentDegrees.every((c) => fontSize(c) < 24 && c[5] === COLORS.secondary));
  const defaultAllocated = allocateRail(createDefaultDisplay());
  const allocatedTemp = defaultAllocated.find((item) => item.id === "temperature");
  const allocatedFans = defaultAllocated.find((item) => item.id === "fans");
  assert.equal(allocatedTemp.width, 233);
  assert.equal(allocatedTemp.width, allocatedFans.width, "默认温度与风扇同为233px");

  const reduced = onlyTemp();
  const temperature = reduced.modules.find((m) => m.id === "temperature");
  temperature.showNozzle = false; temperature.showBed = false; temperature.showChamber = true;
  temperature.chamberLabel = "机舱";
  const chamberCanvas = render(model, reduced);
  const chamberTexts = chamberCanvas.textValues();
  for (const value of ["机舱", "45°", "38"]) assert.ok(chamberTexts.includes(value));
  assert.equal(chamberTexts.includes("喷嘴"), false);
  assert.equal(chamberTexts.includes("热床"), false);
  assert.equal(chamberTexts.includes("215"), false);
  assert.equal(chamberTexts.includes("220°"), false);
  assert.equal(chamberTexts.includes("60°"), false);
  assert.equal(fontSize(chamberCanvas.texts().find((c) => c[1] === "38")), 30, "单路温度在整宽内放大当前值");

  const noTargets = onlyTemp();
  noTargets.modules.find((m) => m.id === "temperature").showTargets = false;
  const noTargetModel = buildSampleModel("printing", now);
  noTargetModel.ui.nozzle.target = { text: "999", stale: false };
  const currentOnly = render(noTargetModel, noTargets).textValues();
  for (const value of ["喷嘴", "热床", "腔温", "215", "60", "38"]) assert.ok(currentOnly.includes(value), `关闭目标后仍保留当前值 ${value}`);
  assert.ok(currentOnly.includes("°"), "当前温度仍带度数符号；关闭的只是标题旁的目标小字");
  for (const hidden of ["999°", "220°", "60°", "45°"]) assert.equal(currentOnly.includes(hidden), false);

  // A1 能力表没有腔温、辅助与腔体排风；即使样例状态里有这些键也不应显示。
  const a1State = printingState(now);
  assert.equal(a1State.chamber.target, 45);
  const a1 = buildDashboardModel({ state: a1State, link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "A1", model: "A1", now });
  const a1Canvas = render(a1, onlyTemp());
  const a1Texts = a1Canvas.textValues();
  for (const value of ["喷嘴", "220°", "热床", "60°"]) assert.ok(a1Texts.includes(value));
  assert.equal(a1Texts.includes("腔温"), false);
  assert.equal(a1Texts.includes("45°"), false, "不支持的腔温不因样例附带目标温度而显示");
  const a1Current = a1Canvas.texts().filter((c) => ["215", "60"].includes(c[1]) && c[3] === 39);
  assert.ok(a1Current.length >= 2 && a1Current.every((c) => fontSize(c) === 26), "两路温度仍用单行指标位并放大当前值");

  // 当前值与标题旁目标分别保留自己的旧标记和降色。
  const staleModel = buildSampleModel("offline", now);
  const staleCanvas = render(staleModel, onlyTemp());
  const staleTarget = staleCanvas.texts().find((c) => c[1] === "220°");
  assert.ok(staleTarget);
  assert.equal(staleTarget[5], COLORS.stale);
  assert.equal(staleTarget[3], staleCanvas.texts().find((c) => c[1] === "喷嘴")[3], "旧目标仍在标题右侧");
  const staleCurrent = staleCanvas.texts().find((c) => c[1] === "215");
  assert.equal(staleCurrent[5], COLORS.stale);
  const staleOldBadges = staleCanvas.texts().filter((c) => c[1] === "旧");
  assert.ok(staleOldBadges.length >= 6, "三路当前与三路目标旧值各自标记");
  assert.ok(staleOldBadges.every((c) => c[5] === COLORS.amber));
  // 缺少目标温度时不补 0、不在标题旁画空字；腔温旧布局只有当前值时仍可显示。
  const partial = buildSampleModel("printing", now);
  partial.ui.chamber.target = { text: "—", stale: false };
  const partialCanvas = render(partial, onlyTemp());
  assert.equal(partialCanvas.textValues().includes("45°"), false);
  assert.equal(partialCanvas.textValues().some((value) => value.includes("—") && value.includes("°")), false);
});

test("AMS 材质文字不携带颜色名，仅保留基础材质且不误改正常产品名", () => {
  const display = onlyAms(cloneDisplay(createDefaultDisplay()));
  display.modules.find((m) => m.id === "ams:0").showRemaining = false;
  const model = buildSampleModel("printing", now);
  const texts = render(model, display).textValues();
  assert.ok(texts.includes("PLA"));
  assert.ok(texts.includes("PETG"));
  assert.equal(texts.some((text) => /^(PLA|PETG|PA)\s+(橘|蓝|白|红|黑|黄|青|粉|绿|紫)/.test(text)), false);
  const withSuffix = buildSampleModel("printing", now);
  withSuffix.ui.amsUnits[0].slots[0].material = { text: "PLA 橘", stale: false };
  withSuffix.ui.amsUnits[0].slots[1].material = { text: "PETG Blue", stale: false };
  withSuffix.ui.amsUnits[0].slots[2].material = { text: "PLA Basic", stale: false };
  const stripped = render(withSuffix, display).textValues();
  assert.ok(stripped.includes("PLA"));
  assert.ok(stripped.includes("PETG"));
  assert.ok(stripped.includes("PLA Basic"), "非颜色后缀的材质名称保持原样");
  assert.equal(stripped.includes("PLA 橘"), false);
  assert.equal(stripped.includes("PETG Blue"), false);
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
  assert.equal(chromeOnly.includes("有"), false, "即使关闭材质与余量也不显示存在文字");
  assert.equal(chromeOnly.some((text) => /^\d+$/.test(text)), false, "关闭材质与余量后仍不显示槽位序号行");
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
