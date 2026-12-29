const test = require("node:test");
const assert = require("node:assert/strict");
const { createDefaultDisplay, cloneDisplay, validateDisplayConfig } = require("../src/display/custom-layout");
const { createDisplayEditor } = require("../src/admin/client/display-editor");
const { printingState } = require("../src/admin/client/display-samples");

function fakeCanvasContext() {
  const calls = [];
  let font = "";
  let fillStyle = "";
  const ctx = {
    get font() { return font; }, set font(value) { font = value; },
    get fillStyle() { return fillStyle; }, set fillStyle(value) { fillStyle = value; },
    globalAlpha: 1,
    save() {}, restore() {}, scale() {},
    fillRect(...args) { calls.push(["rect", ...args, fillStyle]); },
    fillText(value, x, y) { calls.push(["text", value, x, y, fillStyle]); },
    measureText(value) {
      const size = Number((font.match(/ (\d+)px/) || [0, 12])[1]) || 12;
      const width = Array.from(String(value)).reduce((sum, ch) => sum + (/[\u2e80-\uffff]/.test(ch) ? size : size * 0.56), 0);
      return { width };
    },
    beginPath() {}, arc() {}, fill() {}, rect() {}, clip() {},
  };
  return { ctx, calls };
}

function makeHarness({ handler } = {}) {
  class FakeNode {
    constructor(id = "", tag = "div") {
      this.id = id; this.tagName = String(tag).toUpperCase(); this.children = []; this.listeners = {};
      this.dataset = {}; this.style = {}; this.hidden = false; this.disabled = false; this.textContent = ""; this.value = "";
      this.className = ""; this.attributes = {}; this._canvas = fakeCanvasContext();
    }
    appendChild(child) { this.children.push(child); child.parent = this; return child; }
    removeChild(child) { const index = this.children.indexOf(child); if (index >= 0) this.children.splice(index, 1); return child; }
    get firstChild() { return this.children[0] || null; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...event }); }
    focus() { this.focused = true; }
    getContext(kind) { return ["display-preview-canvas", "display-preview-overview"].includes(this.id) && kind === "2d" ? this._canvas.ctx : null; }
  }
  const nodes = new Map();
  function find(root, id) {
    if (root.id === id) return root;
    for (const child of root.children || []) {
      const found = find(child, id);
      if (found) return found;
    }
    return null;
  }
  const document = {
    getElementById(id) {
      for (const root of nodes.values()) {
        const found = find(root, id);
        if (found) return found;
      }
      if (!nodes.has(id)) {
        const node = new FakeNode(id, ["display-preview-canvas", "display-preview-overview"].includes(id) ? "canvas" : "div");
        if (id === "display-add-ams-panel") node.hidden = true;
        nodes.set(id, node);
      }
      return nodes.get(id);
    },
    createElement(tag) { return new FakeNode("", tag); },
    addEventListener() {},
  };
  const state = { token: "t", busy: false, activeTab: "display" };
  const calls = [];
  const api = { action: async (action, payload) => {
    calls.push({ action, payload: JSON.parse(JSON.stringify(payload)) });
    const produced = await handler(action, payload, calls.length);
    const result = typeof produced === "function" ? produced(action, payload) : produced;
    return { status: "success", action, result };
  } };
  const renderer = { setBusy(busy) { state.busy = Boolean(busy); } };
  const editor = createDisplayEditor({ document, getState: () => state, api, renderer, loadStatus: async () => {} });
  return { editor, node: (id) => document.getElementById(id), state, calls, document, renderer };
}

function status(display, overrides = {}) {
  return {
    auth: { state: "signed-out" }, config: { region: "global", printerId: "" }, devices: [],
    displayLayout: display, displaySource: display.revision ? "custom" : "default", ...overrides,
  };
}

function moduleRow(node, id) {
  const list = node("display-enabled-list");
  const row = list.children.find((item) => item.dataset.moduleId === id);
  assert.ok(row, `已显示列表中应有 ${id}`);
  return row;
}

function moduleInfo(node, id) {
  return moduleRow(node, id).children.find((child) => child.className === "display-module-info");
}

function sizeOption(node, size) {
  const fieldset = node("display-size-setting");
  assert.equal(fieldset.tagName, "FIELDSET");
  const options = fieldset.children.find((child) => child.className === "display-size-options");
  return options.children.find((button) => button.dataset.size === size);
}

function descendants(root, collected = []) {
  for (const child of root.children || []) {
    collected.push(child);
    descendants(child, collected);
  }
  return collected;
}

test("编辑器初始化：默认草稿、样例回退、预览标识与模块清单", () => {
  const { editor, node } = makeHarness();
  const display = createDefaultDisplay();
  editor.onStatus(status(display));
  assert.deepEqual(editor.draft, display);
  assert.deepEqual(editor.saved, display);
  assert.equal(editor.hasUnsaved(), false);
  assert.equal(node("display-dirty-badge").textContent, "已保存");
  assert.equal(node("display-preview-badge").textContent, "样例 · 正常打印");
  assert.match(node("display-preview-note").textContent, /暂无可用真实状态/);
  const drawn = node("display-preview-canvas")._canvas.calls.map((c) => c[1]);
  assert.ok(drawn.includes("当前任务"));
  assert.ok(drawn.includes("打印中"));
  const enabledTitles = node("display-enabled-list").children.map((item) => item.children.find((child) => child.className === "display-module-info").children[0].textContent);
  assert.deepEqual(enabledTitles, ["任务与状态", "层数与进度", "预计剩余与完成", "温度", "风扇", "AMS · 0", "最近设备上报", "故障详情"]);
  assert.equal(node("display-hidden-list").children[0].className, "display-list-empty");
  // 默认选中任务名，可编辑标签别名与前缀/后缀，并显示默认占位。
  assert.equal(node("display-selected-name").textContent, "任务与状态");
  assert.equal(node("display-option-showTask").checked, true);
  assert.equal(node("display-option-showStatus").checked, true);
  assert.equal(node("display-text-label").placeholder, "默认：当前任务");
  assert.equal(node("display-text-label").maxLength, 16);
  assert.equal(node("display-text-prefix").maxLength, 8);
  assert.equal(node("display-save-btn").disabled, true, "未修改时禁用保存");
});

test("有可用真实数据时预览切换到真实状态并直接使用生产渲染器", () => {
  const { editor, node } = makeHarness();
  const now = Date.now();
  const real = status(createDefaultDisplay(), {
    auth: { state: "signed-in" }, config: { region: "global", printerId: "P1" },
    devices: [{ id: "P1", name: "真实设备", model: "X1 Carbon" }],
    printer: { id: "P1", name: "真实设备", state: printingState(now), link: { state: "connected" }, capabilities: {} },
  });
  editor.onStatus(real);
  assert.equal(node("display-preview-badge").textContent, "真实状态");
  assert.doesNotMatch(node("display-preview-note").textContent, /回退/);
  const drawn = node("display-preview-canvas")._canvas.calls.map((c) => c[1]);
  assert.ok(drawn.includes("真实设备"));
  // 选择样例后固定显示样例并明确标注。
  node("display-preview-source").value = "ams-nine";
  node("display-preview-source").dispatch("change");
  assert.match(node("display-preview-badge").textContent, /样例 · AMS 3H 九槽/);
});

test("修改标签后保存携带基准版本，成功后采用服务端新修订号并变回已保存", async () => {
  const { editor, node, calls } = makeHarness({ handler: (_action, payload) => ({ status: "success", display: { ...payload.display, revision: 1 } }) });
  editor.onStatus(status(createDefaultDisplay()));
  const job = editor.draft.modules.find((m) => m.id === "job");
  job.label = "作业";
  // 直接通过输入框事件触发修改与预览。
  const input = node("display-text-label");
  input.value = "作业";
  input.dispatch("input");
  assert.equal(editor.draft.modules.find((m) => m.id === "job").label, "作业");
  assert.equal(editor.hasUnsaved(), true);
  assert.equal(node("display-dirty-badge").textContent, "有未保存修改");
  assert.equal(node("display-save-btn").disabled, false);
  assert.equal(node("display-discard-btn").disabled, false);

  const result = await editor.saveDraft();
  assert.equal(result.status, "success");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "saveDisplay");
  assert.equal(calls[0].payload.baseRevision, 0);
  assert.equal(calls[0].payload.display.modules.find((m) => m.id === "job").label, "作业");
  assert.equal("overwrite" in calls[0].payload, false);
  assert.equal(editor.saved.revision, 1);
  assert.equal(editor.draft.revision, 1);
  assert.equal(editor.hasUnsaved(), false);
  assert.equal(node("display-dirty-badge").textContent, "已保存");
  assert.match(node("display-message").textContent, /已保存并应用/);
  assert.equal(node("display-save-btn").disabled, true);
  assert.deepEqual(validateDisplayConfig(editor.saved), editor.saved);
});

test("超容量或非法文字只提示问题并禁用保存，不发请求也不改变已保存布局", async () => {
  const { editor, node, calls } = makeHarness({ handler: () => ({ status: "success" }) });
  editor.onStatus(status(createDefaultDisplay()));
  // 选中轨道上的 AMS，通过右侧档位按钮实际修改草稿并触发即时校验。
  moduleInfo(node, "ams:0").dispatch("click");
  assert.equal(node("display-selected-name").textContent, "AMS · 0");
  assert.equal(sizeOption(node, "standard").attributes["aria-pressed"], "true");
  sizeOption(node, "wide").dispatch("click");
  assert.equal(editor.draft.modules.find((m) => m.id === "ams:0").size, "wide");
  assert.equal(node("display-dirty-badge").textContent, "配置有误");
  const result = await editor.saveDraft();
  assert.equal(result, null);
  assert.equal(calls.length, 0);
  assert.equal(node("display-issues").hidden, false);
  const issueTexts = node("display-issues").children.map((item) => item.textContent);
  assert.ok(issueTexts.some((text) => /超出可用宽度/.test(text) && /AMS 0/.test(text)));
  assert.equal(node("display-dirty-badge").textContent, "配置有误");
  assert.equal(node("display-save-btn").disabled, true);
  assert.equal(editor.saved.modules.find((m) => m.id === "ams:0").size, "standard");
});

test("保存冲突保留草稿并提示；可载入最新布局或确认用草稿覆盖", async () => {
  const latest = cloneDisplay(createDefaultDisplay());
  latest.revision = 2;
  latest.modules.find((m) => m.id === "job").label = "别处最新";
  let nextResult;
  const { editor, node, calls } = makeHarness({ handler: () => nextResult });
  const initial = cloneDisplay(createDefaultDisplay());
  initial.revision = 1;
  editor.onStatus(status(initial));
  editor.draft.modules.find((m) => m.id === "job").label = "我的草稿";
  nextResult = { status: "conflict", display: latest };
  const conflict = await editor.saveDraft();
  assert.equal(conflict.status, "conflict");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.baseRevision, 1);
  assert.equal(editor.saved.revision, 1);
  assert.equal(editor.draft.modules.find((m) => m.id === "job").label, "我的草稿", "冲突保留草稿");
  assert.ok(editor.conflict);
  assert.equal(node("display-conflict").hidden, false);

  // 选择载入最新布局：直接采用服务端最新配置并清除冲突。
  editor.loadLatest();
  assert.equal(editor.saved.revision, 2);
  assert.equal(editor.draft.revision, 2);
  assert.equal(editor.draft.modules.find((m) => m.id === "job").label, "别处最新");
  assert.equal(editor.conflict, null);
  assert.equal(node("display-conflict").hidden, true);

  // 再次冲突后确认覆盖：请求显式 overwrite 并采用新的修订号。
  editor.draft.modules.find((m) => m.id === "job").label = "覆盖版";
  nextResult = { status: "conflict", display: latest };
  await editor.saveDraft();
  assert.ok(editor.conflict);
  nextResult = (action, payload) => ({ status: "success", display: { ...payload.display, revision: 3 } });
  const overwritten = await editor.overwriteDraft();
  assert.equal(overwritten.status, "success");
  assert.equal(calls.length, 3);
  assert.equal(calls[2].payload.overwrite, true);
  assert.equal(editor.saved.revision, 3);
  assert.equal(editor.saved.modules.find((m) => m.id === "job").label, "覆盖版");
  assert.equal(editor.conflict, null);
});

test("恢复默认只替换草稿并提示保存后才生效；放弃修改回到最新已保存布局", () => {
  const remote = cloneDisplay(createDefaultDisplay());
  remote.revision = 5;
  remote.modules.find((m) => m.id === "job").label = "已保存自定义";
  const { editor, node } = makeHarness();
  editor.onStatus(status(remote));
  assert.equal(editor.hasUnsaved(), false);
  editor.draft.modules.find((m) => m.id === "job").label = "临时修改";
  assert.equal(editor.hasUnsaved(), true);
  editor.resetDefault();
  assert.equal(editor.hasUnsaved(), true, "默认模板进入草稿后仍待保存");
  assert.equal(editor.saved.modules.find((m) => m.id === "job").label, "已保存自定义", "恢复默认不立即覆盖已保存布局");
  assert.equal(editor.draft.modules.find((m) => m.id === "job").label, "");
  assert.equal(editor.draft.revision, 5);
  assert.match(node("display-message").textContent, /保存并应用/);
  editor.discardDraft();
  assert.equal(editor.hasUnsaved(), false);
  assert.equal(editor.draft.modules.find((m) => m.id === "job").label, "已保存自定义");
});

test("后台轮询在他处更新时：草稿未修改直接采用，有未保存修改则保留草稿并提示", () => {
  const { editor, node } = makeHarness();
  const base = createDefaultDisplay(1);
  editor.onStatus(status(base));
  const remote = cloneDisplay(base);
  remote.revision = 2;
  remote.modules.find((m) => m.id === "print").enabled = false;
  editor.onStatus(status(remote));
  assert.equal(editor.saved.revision, 2, "未修改草稿时跟随最新已保存布局");
  assert.equal(editor.draft.modules.find((m) => m.id === "print").enabled, false);

  editor.draft.modules.find((m) => m.id === "job").label = "本地草稿";
  const remote3 = cloneDisplay(remote);
  remote3.revision = 3;
  remote3.modules.find((m) => m.id === "job").label = "别处更新";
  editor.onStatus(status(remote3));
  assert.equal(editor.saved.revision, 2, "有草稿时不自动覆盖");
  assert.equal(editor.draft.modules.find((m) => m.id === "job").label, "本地草稿");
  assert.equal(node("display-remote-hint").hidden, false);
  assert.match(node("display-remote-hint").textContent, /其他地方/);
});

test("添加多个 AMS 模块支持检测列表与手动 ID，重复与非法输入给出错误", () => {
  const { editor, node } = makeHarness();
  const display = createDefaultDisplay();
  const state = printingState(Date.now());
  state.ams.units = [{ id: "0", model: "AMS 2 Pro", slots: [] }, { id: "2", model: "AMS HT", slots: [] }];
  editor.onStatus(status(display, { auth: { state: "signed-in" }, config: { printerId: "P1" }, devices: [{ id: "P1", name: "X1", model: "X1 Carbon" }], printer: { name: "X1", state, link: { state: "connected" }, capabilities: { ams: { "0": { label: "AMS 2 Pro" }, "2": { label: "AMS HT" } } } } }));
  const detected = node("display-ams-detected");
  assert.equal(detected.children.length, 1, "只列出尚未添加的已检测单元");
  assert.match(detected.children[0].textContent, /AMS HT · 2/);
  assert.equal(editor.addAms("abc"), false);
  assert.equal(node("display-add-error").hidden, false);
  assert.match(node("display-add-error").textContent, /非负整数/);
  assert.equal(editor.addAms("2"), true);
  assert.ok(editor.draft.modules.some((m) => m.id === "ams:2" && m.enabled === true));
  assert.equal(editor.draft.modules.find((m) => m.id === "fault").id, "fault", "新 AMS 插在故障详情之前");
  assert.equal(editor.addAms("2"), false);
  assert.match(node("display-add-error").textContent, /已添加/);
  assert.equal(editor.addAms("07"), true);
  assert.ok(editor.draft.modules.some((m) => m.id === "ams:7"), "前导零规范化为真实单元 ID");
  assert.equal(editor.draft.modules.filter((m) => m.type === "ams").length, 3);
  // 删除后草稿不再包含该 AMS。
  editor.draft.modules.find((m) => m.id === "ams:7");
  const removeButton = descendants(node("display-module-settings")).find((child) => child.className.includes("display-remove-btn"));
  assert.ok(removeButton, "选中新添加的 AMS 时可删除模块");
  removeButton.dispatch("click");
  assert.equal(editor.draft.modules.some((m) => m.id === "ams:7"), false);
});

test("模块列表只保留拖动与眼睛开关；同一手柄支持方向键移动并保持焦点", () => {
  const { editor, node } = makeHarness();
  editor.onStatus(status(createDefaultDisplay()));
  const titleOrder = () => node("display-enabled-list").children.map((item) => item.children.find((child) => child.className === "display-module-info").children[0].textContent);
  const jobRow = moduleRow(node, "job");
  assert.equal(jobRow.draggable, true);
  const actions = jobRow.children.find((child) => child.className === "display-module-actions");
  assert.deepEqual(actions.children.map((button) => button.className), ["display-icon-btn display-toggle-btn"], "不再重复提供上下箭头按钮");
  assert.equal(actions.children[0].attributes["aria-label"], "隐藏 任务与状态");
  const handle = jobRow.children.find((child) => child.id === "display-drag-handle-job");
  assert.ok(handle, "可移动模块有键盘可达的拖动手柄");
  assert.match(handle.attributes["aria-label"], /上下方向键|上、下方向键/);
  handle.dispatch("keydown", { key: "ArrowDown" });
  assert.deepEqual(titleOrder().slice(0, 3), ["层数与进度", "任务与状态", "预计剩余与完成"]);
  assert.equal(node("display-drag-handle-job").focused, true, "移动后焦点留在同一模块手柄");
  assert.equal(editor.hasUnsaved(), true);
  // 原生拖动移到温度之前：任务与状态落到预计剩余与完成之后。
  const nextJobRow = moduleRow(node, "job");
  const temperatureRow = moduleRow(node, "temperature");
  nextJobRow.dispatch("dragstart", {});
  temperatureRow.dispatch("dragover", {});
  temperatureRow.dispatch("drop", {});
  assert.deepEqual(titleOrder().slice(0, 4), ["层数与进度", "预计剩余与完成", "任务与状态", "温度"]);
});

test("预览默认适应整条；放大后主视口可拖动，全览条可点击与拖动定位", () => {
  const { editor, node } = makeHarness();
  const viewport = node("display-preview-viewport");
  viewport.clientWidth = 1000;
  editor.onStatus(status(createDefaultDisplay()));
  const canvas = node("display-preview-canvas");
  const overviewCanvas = node("display-preview-overview");
  const overviewTrack = node("display-overview");
  const previewWindow = node("display-preview-window");
  assert.equal(editor.previewZoom, "fit", "默认适应整条而不是放大");
  assert.equal(canvas.style.width, "1000px");
  assert.equal(canvas.style.height, "28px");
  assert.equal(node("display-zoom-fit").attributes["aria-pressed"], "true");
  assert.equal(node("display-zoom-200").attributes["aria-pressed"], "false");
  assert.equal(viewport.dataset.pannable, "false");
  assert.ok(overviewCanvas._canvas.calls.some((call) => call[1] === "当前任务"), "全览条与主预览使用同一生产渲染结果");
  assert.equal(overviewTrack.hidden, true);
  assert.equal(previewWindow.hidden, true);

  node("display-zoom-150").dispatch("click");
  assert.equal(canvas.style.width, "3255px");
  assert.equal(canvas.style.height, "90px");
  assert.equal(node("display-zoom-150").attributes["aria-pressed"], "true");
  assert.equal(viewport.dataset.pannable, "true");
  assert.equal(overviewTrack.hidden, false);
  assert.equal(previewWindow.hidden, false);

  // 鼠标在放大后的主预览上左键拖动，直接移动取景；释放后立即停止。
  viewport.dispatch("pointerdown", { clientX: 500, pointerId: 9, button: 0 });
  assert.equal(viewport.dataset.panning, "true");
  assert.equal(viewport.focused, true, "拖动同时保留键盘滚动焦点");
  viewport.dispatch("pointermove", { clientX: 350, pointerId: 9 });
  assert.equal(viewport.scrollLeft, 150);
  assert.equal(previewWindow.style.left, `${(150 / 3255) * 100}%`, "拖动主视口同步全览框");
  viewport.dispatch("pointerup", { pointerId: 9 });
  assert.equal(viewport.dataset.panning, "false");
  viewport.dispatch("pointermove", { clientX: 100, pointerId: 9 });
  assert.equal(viewport.scrollLeft, 150, "释放后不再跟随鼠标");

  // 切回适应后隐藏全览框并禁用拖动。
  node("display-zoom-fit").dispatch("click");
  assert.equal(canvas.style.width, "1000px");
  assert.equal(canvas.style.height, "28px");
  assert.equal(viewport.dataset.pannable, "false");
  assert.equal(overviewTrack.hidden, true);
  assert.equal(previewWindow.hidden, true);

  // 放大到 200% 后，全览条的点击与拖动都能带动主视口。
  node("display-zoom-200").dispatch("click");
  overviewCanvas.getBoundingClientRect = () => ({ left: 100, width: 1000 });
  overviewTrack.dispatch("pointerdown", { clientX: 600, pointerId: 7 });
  assert.equal(viewport.scrollLeft, 1670, "点击全览中点后主视口居中到轨道中段");
  assert.equal(previewWindow.style.left, `${(1670 / 4340) * 100}%`);
  overviewTrack.dispatch("pointermove", { clientX: 900 });
  assert.equal(viewport.scrollLeft, 2972, "拖动全览视窗可继续平移");
  assert.equal(previewWindow.style.left, `${(2972 / 4340) * 100}%`);
  overviewTrack.dispatch("pointerup", {});
  overviewTrack.dispatch("pointermove", { clientX: 200 });
  assert.equal(viewport.scrollLeft, 2972, "释放后不再跟随指针");
});

test("放大后点击不同模块时主预览定位到该模块，隐藏与未显示分组保留各自选择", () => {
  const { editor, node } = makeHarness();
  const viewport = node("display-preview-viewport");
  viewport.clientWidth = 1000;
  editor.onStatus(status(createDefaultDisplay()));
  assert.equal(editor.previewZoom, "fit");
  node("display-zoom-150").dispatch("click");
  moduleInfo(node, "print").dispatch("click");
  assert.equal(node("display-selected-name").textContent, "层数与进度");
  assert.ok(viewport.scrollLeft > 0, "选中靠后的层数进度模块后视口跟到其所在位置");
  const settingsNodes = descendants(node("display-module-settings"));
  assert.equal(settingsNodes.find((item) => item.id === "display-text-label"), undefined, "层数进度不展示无关的标签别名字段");
  assert.equal(node("display-text-layerPrefix").maxLength, 8, "层数模块保留自己的前缀字段");
  assert.equal(node("display-text-progressSuffix").maxLength, 8, "进度模块保留自己的后缀字段");

  // 隐藏当前模块：草稿仍待保存，选择移到下一个已显示模块，并出现在未显示分组。
  const toggle = moduleRow(node, "print").children.find((child) => child.className === "display-module-actions").children[0];
  toggle.dispatch("click");
  assert.equal(editor.draft.modules.find((m) => m.id === "print").enabled, false);
  assert.equal(node("display-enabled-count").textContent, "7");
  assert.equal(node("display-hidden-count").textContent, "1");
  assert.equal(node("display-selected-name").textContent, "预计剩余与完成");
  assert.equal(node("display-hidden-list").hidden, true);

  node("display-group-hidden").dispatch("click");
  assert.equal(editor.activeGroup, "hidden");
  assert.equal(node("display-hidden-list").hidden, false);
  assert.equal(node("display-enabled-list").hidden, true);
  assert.equal(node("display-selected-name").textContent, "层数与进度", "切到未显示分组后自动选中该组模块");
  const hiddenRow = node("display-hidden-list").children.find((item) => item.dataset.moduleId === "print");
  assert.ok(hiddenRow);
  assert.equal(hiddenRow.draggable, undefined, "未显示模块不参与轨道拖动");
  const show = hiddenRow.children.find((child) => child.className === "display-module-actions").children[0];
  assert.equal(show.attributes["aria-label"], "显示 层数与进度");
  show.dispatch("click");
  assert.equal(editor.activeGroup, "enabled");
  assert.equal(node("display-enabled-list").hidden, false);
  assert.equal(node("display-hidden-list").hidden, true);
  assert.equal(node("display-selected-name").textContent, "层数与进度");
  assert.equal(node("display-hidden-count").textContent, "0");
});

test("所有复合模块在检查器中暴露对应显示选项，切换即校验并实时更新", () => {
  const { editor, node } = makeHarness();
  editor.onStatus(status(createDefaultDisplay()));
  const expected = {
    job: ["showTask", "showStatus"],
    print: ["showLayers", "showProgress", "showBar"],
    remaining: ["showRemaining", "showEta"],
    temperature: ["showNozzle", "showBed", "showChamber", "showTargets"],
    fans: ["showPart", "showHeatbreak", "showAuxiliary", "showChamber"],
    "ams:0": ["showMaterial", "showRemaining"],
    updated: ["showFault", "showSeconds"],
    fault: ["takeHistorical"],
  };
  for (const [id, fields] of Object.entries(expected)) {
    moduleInfo(node, id).dispatch("click");
    for (const field of fields) assert.equal(node(`display-option-${field}`).checked, true, `${id} 默认开启 ${field}`);
  }
  // 任务与状态：关闭任务只留状态仍有效；再关闭状态则拒绝保存并指出该模块。
  moduleInfo(node, "job").dispatch("click");
  const showTask = node("display-option-showTask");
  showTask.checked = false; showTask.dispatch("change");
  assert.equal(editor.draft.modules.find((m) => m.id === "job").showTask, false);
  assert.equal(editor.hasUnsaved(), true);
  assert.equal(node("display-save-btn").disabled, false);
  const showStatus = node("display-option-showStatus");
  showStatus.checked = false; showStatus.dispatch("change");
  assert.equal(editor.draft.modules.find((m) => m.id === "job").showStatus, false);
  assert.equal(node("display-dirty-badge").textContent, "配置有误");
  assert.equal(node("display-save-btn").disabled, true);
  assert.ok(node("display-issues").children.some((item) => /任务与状态至少保留一项显示内容/.test(item.textContent)));
  const restoreStatus = node("display-option-showStatus");
  restoreStatus.checked = true; restoreStatus.dispatch("change");
  assert.equal(editor.draft.modules.find((m) => m.id === "job").showStatus, true);
  assert.equal(node("display-save-btn").disabled, false, "恢复一项内容后错误消失且可保存");

  // 温度：显隐选项不改档位；别名默认始终是简洁的传感器名，不随目标开关改写。
  moduleInfo(node, "temperature").dispatch("click");
  const chamber = node("display-option-showChamber");
  chamber.checked = false; chamber.dispatch("change");
  assert.equal(editor.draft.modules.find((m) => m.id === "temperature").showChamber, false);
  assert.equal(node("display-text-nozzleLabel").maxLength, 16);
  assert.equal(node("display-text-nozzleLabel").placeholder, "默认：喷嘴");
  assert.equal(node("display-text-bedLabel").placeholder, "默认：热床");
  assert.equal(node("display-text-chamberLabel").placeholder, "默认：腔温");
  const targets = node("display-option-showTargets");
  targets.checked = false; targets.dispatch("change");
  assert.equal(editor.draft.modules.find((m) => m.id === "temperature").showTargets, false);
  assert.equal(node("display-text-nozzleLabel").placeholder, "默认：喷嘴");
  assert.equal(node("display-text-bedLabel").placeholder, "默认：热床");
  assert.equal(node("display-text-chamberLabel").placeholder, "默认：腔温");

  // AMS：材质与余量开关独立，且不会改写不可变的身份字段。
  moduleInfo(node, "ams:0").dispatch("click");
  const material = node("display-option-showMaterial");
  material.checked = false; material.dispatch("change");
  assert.deepEqual([editor.draft.modules.find((m) => m.id === "ams:0").showMaterial, editor.draft.modules.find((m) => m.id === "ams:0").showRemaining], [false, true]);
  assert.deepEqual(validateDisplayConfig(editor.draft), editor.draft);
});
