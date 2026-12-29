/**
 * 浏览器后台显示预览的手写脱敏样例。只构造展示模型，不连接账号、不写入设备状态。
 * 所有样例时间以调用时的 now 为基准，避免预览因固定日期显示为旧数据。
 */
const { buildDashboardModel } = require("../../display/dashboard");

const MARK_FIELDS = [
  "activity", "rawActivity", "progressPercent", "remainingMinutes", "taskName", "layerNum", "totalLayerNum",
  "nozzle.current", "nozzle.target", "bed.current", "bed.target", "chamber.current",
  "printError", "printErrorCode", "hms", "reportStale",
];

function markFreshness(state, at) {
  const mark = { at, stale: false };
  const fields = {};
  for (const key of MARK_FIELDS) {
    const [head, tail] = key.split(".");
    const exists = tail ? state[head] && Object.hasOwn(state[head], tail) : Object.hasOwn(state, head);
    if (exists) fields[key] = { ...mark };
  }
  if (state.fans && typeof state.fans === "object") {
    for (const key of Object.keys(state.fans)) fields[`fans.${key}`] = { ...mark };
  }
  state.freshness = { fields };
  if (Array.isArray(state.ams?.units)) {
    const units = {};
    for (const unit of state.ams.units) {
      const slots = {};
      for (const slot of Array.isArray(unit.slots) ? unit.slots : []) {
        slots[String(slot.id)] = { exists: { ...mark }, material: { ...mark }, color: { ...mark }, remaining: { ...mark } };
      }
      units[String(unit.id)] = { slots };
    }
    state.freshness.ams = { units };
  }
  return state;
}

function slot(id, exists, color, material, remaining) {
  return { id: String(id), exists, color, material, remaining };
}

function ams2ProSlots() {
  return [
    slot(0, true, "FF7A45FF", "PLA 橘", 78),
    slot(1, true, "2D7DFFFF", "PETG 蓝", 63),
    slot(2, true, "F5F5F5FF", "PLA 白", 41),
    slot(3, false, "FF0000FF", "PLA 红", 12),
  ];
}

function printingState(at = Date.now()) {
  return markFreshness({
    lastReportAt: at,
    activity: "printing",
    progressPercent: 42,
    remainingMinutes: 61,
    taskName: "关节支架_长任务名检查截断_V2",
    layerNum: 36,
    totalLayerNum: 100,
    nozzle: { current: 215, target: 220 },
    bed: { current: 60, target: 60 },
    chamber: { current: 38 },
    fans: { part: 80, auxiliary: 45, chamber: 30, heatbreak: 55 },
    presence: { state: "online", source: "telemetry", lastTelemetryAt: at },
    ams: { units: [{ id: "0", model: "AMS 2 Pro", slots: ams2ProSlots() }] },
  }, at);
}

function idleState(at = Date.now()) {
  return markFreshness({
    lastReportAt: at,
    activity: "idle",
    progressPercent: 0,
    remainingMinutes: 0,
    layerNum: 0,
    totalLayerNum: 0,
    nozzle: { current: 28, target: 0 },
    bed: { current: 25, target: 0 },
    chamber: { current: 26 },
    fans: { part: 0, auxiliary: 0, chamber: 0, heatbreak: 0 },
    presence: { state: "online", source: "telemetry", lastTelemetryAt: at },
    ams: { units: [] },
  }, at);
}

function offlineState(at, now) {
  const state = printingState(at);
  state.presence = { state: "offline", source: "event", lastTelemetryAt: at };
  state.lastReportAt = at;
  state.ams.units[0].slots[0].color = "FF7A45FF";
  void now;
  return state;
}

/** 暂停时保留真实剩余时长，但不推算预计完成时刻。 */
function pausedState(at = Date.now()) {
  const state = printingState(at);
  state.activity = "paused";
  return markFreshness(state, at);
}

/** 本地时间次日 09:30 完成，用于检查“明天 HH:mm”格式与剩余/完成并排。 */
function tomorrowState(at = Date.now()) {
  const state = printingState(at);
  const target = new Date(at);
  target.setDate(target.getDate() + 1);
  target.setHours(9, 30, 0, 0);
  state.remainingMinutes = Math.max(1, Math.ceil((target.getTime() - at) / 60000));
  state.progressPercent = 58;
  state.layerNum = 51;
  return markFreshness(state, at);
}

function faultState(at = Date.now()) {
  const state = printingState(at);
  state.activity = "failed";
  state.printError = "0x12";
  state.printErrorCode = "ABCD";
  state.hms = [{ code: "H001", attr: "A2", module: "M3" }];
  return markFreshness(state, at);
}

function mixedAmsState(at = Date.now()) {
  const state = printingState(at);
  state.ams.units = [
    { id: "0", model: "AMS", slots: ams2ProSlots() },
    { id: "1", model: "AMS Lite", slots: [
      slot(0, true, "222222FF", "PLA 黑", 95), slot(1, true, "FFFFFFFF", "PLA 白", 88),
      slot(2, true, "FFD633FF", "PETG 黄", 70), slot(3, false, "00AA00FF", "旧料不应显示", 8),
    ] },
    { id: "2", model: "AMS 2 Pro", slots: ams2ProSlots() },
    { id: "3", model: "AMS HT", slots: [slot(0, true, "66CCFFFF", "PA 青", 56)] },
  ];
  return markFreshness(state, at);
}

function nineSlotState(at = Date.now()) {
  const state = printingState(at);
  const colors = ["FF7A45FF", "2D7DFFFF", "F5F5F5FF", "222222FF", "66CCFFFF", "FFD633FF", "FF66AAFF", "AAFF66FF", "AA88FFFF"];
  const materials = ["PLA 橘", "PETG 蓝", "PLA 白", "PLA 黑", "PA 青", "PETG 黄", "PLA 粉", "PLA 绿", "PETG 紫"];
  const slots = Array.from({ length: 9 }, (_, index) => slot(index, index !== 4, colors[index], materials[index], index === 4 ? 0 : 30 + index * 7));
  state.ams.units = [{ id: "0", model: "AMS 3H", slots }];
  return markFreshness(state, at);
}

function multiSameAmsState(at = Date.now()) {
  const state = printingState(at);
  const second = ams2ProSlots().map((item, index) => ({ ...item, id: String(index), color: ["66CCFFFF", "FFD633FF", "AAFF66FF", "222222FF"][index], material: ["PETG 青", "PETG 黄", "PLA 绿", "PLA 黑"][index] }));
  state.ams.units = [
    { id: "0", model: "AMS 2 Pro", slots: ams2ProSlots() },
    { id: "1", model: "AMS 2 Pro", slots: second },
  ];
  return markFreshness(state, at);
}

function unknownAmsState(at = Date.now()) {
  const state = printingState(at);
  state.ams.units = [{ id: "0", slots: [slot(0, true, "FF7A45FF", "PLA 橘", 78), slot(1, false, "00AA00FF", "旧料", 9)] }];
  return markFreshness(state, at);
}

function emptyAmsState(at = Date.now()) {
  const state = printingState(at);
  state.ams.units = [{ id: "0", model: "AMS 2 Pro", slots: [
    slot(0, false, "FF7A45FF", "旧料 A", 77), slot(1, false, "2D7DFFFF", "旧料 B", 66),
    slot(2, false, "F5F5F5FF", "旧料 C", 55), slot(3, false, "222222FF", "旧料 D", 44),
  ] }];
  return markFreshness(state, at);
}

function disconnectedAmsState(at = Date.now()) {
  const state = printingState(at);
  state.ams = { units: [] };
  return markFreshness(state, at);
}

const SAMPLE_META = [
  { id: "printing", label: "正常打印（含长任务名）" },
  { id: "idle", label: "空闲" },
  { id: "paused", label: "暂停（保留时长，不推算完成）" },
  { id: "eta-tomorrow", label: "打印中 · 次日完成" },
  { id: "offline", label: "旧数据 / 离线" },
  { id: "fault", label: "故障" },
  { id: "signed-out", label: "未登录" },
  { id: "no-printer", label: "未选择打印机" },
  { id: "ams-mixed", label: "多版本 AMS：AMS / Lite / 2 Pro / HT" },
  { id: "ams-nine", label: "AMS 3H 九槽" },
  { id: "ams-multi-same", label: "同型号多台 AMS 2 Pro" },
  { id: "ams-unknown", label: "AMS 类型未知" },
  { id: "ams-empty", label: "AMS 显式空槽" },
  { id: "ams-disconnected", label: "AMS 单元断开 / 暂无数据" },
];

const SAMPLES = {
  printing: { input: (now) => ({ state: printingState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  idle: { input: (now) => ({ state: idleState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  paused: { input: (now) => ({ state: pausedState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "eta-tomorrow": { input: (now) => ({ state: tomorrowState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  offline: { input: (now) => ({ state: offlineState(now - 300_000, now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  fault: { input: (now) => ({ state: faultState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "signed-out": { input: () => ({ state: null, link: { state: "connected" }, signedIn: false, authExpired: false, hasPrinter: false, printerName: "打印机", model: null }) },
  "no-printer": { input: () => ({ state: null, link: { state: "idle" }, signedIn: true, authExpired: false, hasPrinter: false, printerName: "打印机", model: null }) },
  "ams-mixed": { input: (now) => ({ state: mixedAmsState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "ams-nine": { input: (now) => ({ state: nineSlotState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "ams-multi-same": { input: (now) => ({ state: multiSameAmsState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "ams-unknown": { input: (now) => ({ state: unknownAmsState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "ams-empty": { input: (now) => ({ state: emptyAmsState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
  "ams-disconnected": { input: (now) => ({ state: disconnectedAmsState(now), link: { state: "connected" }, signedIn: true, hasPrinter: true, printerName: "测试设备 X1", model: "X1 Carbon" }) },
};

function buildSampleModel(id, now = Date.now()) {
  const sample = SAMPLES[id] || SAMPLES.printing;
  return buildDashboardModel({ ...sample.input(now), now, feedback: null });
}

/** 只读取浏览器后台当前门控后的状态快照，构造与 Flexbar 相同的展示模型。 */
function buildRealPreviewModel(status, now = Date.now()) {
  const authState = status?.auth?.state;
  const signedIn = authState === "signed-in";
  const authExpired = authState === "expired";
  const hasPrinter = Boolean(status?.config?.printerId);
  const printer = status?.printer || null;
  const state = signedIn && hasPrinter ? printer?.state || null : null;
  const available = Boolean(signedIn && hasPrinter && state && Number.isFinite(state.lastReportAt));
  if (!available) return { available: false, model: null };
  const modelName = (status.devices || []).find((device) => device.id === status.config.printerId)?.model || null;
  const link = printer.link && typeof printer.link === "object"
    ? { state: printer.link.state, lastError: printer.link.lastError }
    : { state: printer.link || "idle" };
  return {
    available: true,
    model: buildDashboardModel({
      state, link, signedIn, authExpired, hasPrinter, printerName: printer.name || "", model: modelName, now, feedback: null,
    }),
  };
}

module.exports = { SAMPLE_META, SAMPLES, buildSampleModel, buildRealPreviewModel, printingState, ams2ProSlots, markFreshness };
