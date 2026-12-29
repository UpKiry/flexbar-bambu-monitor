/**
 * Flexbar 自定义显示布局的纯数据规则（schema v2）。
 *
 * 后端运行时与浏览器后台预览共用本模块：配置校验、旧版迁移、默认模板、
 * 宽度分配都在这里，不读取宿主、不访问网络。任何不可信配置都必须先经过校验。
 */

const DISPLAY_WIDTH = 2170;
const DISPLAY_HEIGHT = 60;
const SYSTEM_WIDTH = 180;
const RAIL_WIDTH = DISPLAY_WIDTH - SYSTEM_WIDTH;
const DISPLAY_SCHEMA_VERSION = 2;
const MAX_AMS_MODULES = 64;

const SIZES = ["compact", "standard", "wide"];
const SIZE_LABELS = { compact: "紧凑", standard: "标准", wide: "宽" };

/** 纯文本只附着在静态标签、前缀或后缀；数值、身份与状态值保持原始语义。 */
const TEXT_LIMITS = { label: 16, prefix: 8, suffix: 8 };

const TEXT_FIELDS = {
  job: {
    label: { kind: "label", title: "标签别名", placeholder: "默认：当前任务" },
    prefix: { kind: "prefix", title: "任务名前缀", placeholder: "显示在任务名前" },
    suffix: { kind: "suffix", title: "任务名后缀", placeholder: "显示在任务名后" },
  },
  print: {
    layerPrefix: { kind: "prefix", title: "层数前缀", placeholder: "显示在层数前" },
    layerSuffix: { kind: "suffix", title: "层数后缀", placeholder: "显示在层数后" },
    progressPrefix: { kind: "prefix", title: "进度前缀", placeholder: "显示在百分比前" },
    progressSuffix: { kind: "suffix", title: "进度后缀", placeholder: "显示在百分比后" },
  },
  remaining: {
    label: { kind: "label", title: "标签别名", placeholder: "默认：预计剩余" },
    prefix: { kind: "prefix", title: "时长前缀", placeholder: "显示在时长前" },
    suffix: { kind: "suffix", title: "时长后缀", placeholder: "显示在时长后" },
  },
  temperature: {
    nozzleLabel: { kind: "label", title: "喷嘴标题", placeholder: "默认：喷嘴 / 目标" },
    bedLabel: { kind: "label", title: "热床标题", placeholder: "默认：热床 / 目标" },
    chamberLabel: { kind: "label", title: "腔温标题", placeholder: "默认：腔温" },
  },
  updated: {
    label: { kind: "label", title: "标签别名", placeholder: "默认：最近设备上报" },
    prefix: { kind: "prefix", title: "时间前缀", placeholder: "显示在时间前" },
    suffix: { kind: "suffix", title: "时间后缀", placeholder: "显示在时间后" },
  },
};

const TEXT_RULES = Object.fromEntries(Object.entries(TEXT_FIELDS).map(([type, fields]) => [type,
  Object.fromEntries(Object.entries(fields).map(([field, spec]) => [field, TEXT_LIMITS[spec.kind]]))]));

/** 复合模块的显示内容选项；所有默认均为开启，设备能力与有效性在绘制时自动过滤。 */
const MODULE_OPTIONS = {
  job: {
    showTask: { label: "显示任务名", default: true, content: true },
    showStatus: { label: "显示打印状态", default: true, content: true },
  },
  print: {
    showLayers: { label: "显示层数", default: true, content: true },
    showProgress: { label: "显示进度", default: true, content: true },
    showBar: { label: "显示进度条", default: true },
  },
  remaining: {
    showRemaining: { label: "显示剩余时长", default: true, content: true },
    showEta: { label: "显示预计完成时间", default: true, content: true },
  },
  temperature: {
    showNozzle: { label: "显示喷嘴温度", default: true, content: true },
    showBed: { label: "显示热床温度", default: true, content: true },
    showChamber: { label: "显示腔温", default: true, content: true },
    showTargets: { label: "显示目标温度", default: true },
  },
  fans: {
    showPart: { label: "显示部件冷却", default: true, content: true },
    showHeatbreak: { label: "显示热端散热", default: true, content: true },
    showAuxiliary: { label: "显示辅助冷却", default: true, content: true },
    showChamber: { label: "显示腔体排风", default: true, content: true },
  },
  updated: {
    showFault: { label: "显示故障摘要", default: true },
    showSeconds: { label: "显示秒", default: true },
  },
  ams: {
    showMaterial: { label: "显示材质", default: true },
    showRemaining: { label: "显示余量", default: true },
  },
  fault: {
    takeHistorical: { label: "历史故障也接管", default: true },
  },
};

/** 每个内置指标模块的固定规格；档位决定最小宽度与剩余空间权重。 */
const MODULE_SPECS = {
  job: { name: "任务与状态", min: { compact: 160, standard: 210, wide: 300 }, weight: { compact: 1, standard: 1.5, wide: 2.2 } },
  print: { name: "层数与进度", min: { compact: 200, standard: 250, wide: 330 }, weight: { compact: 1, standard: 1.35, wide: 1.9 } },
  remaining: { name: "预计剩余与完成", min: { compact: 140, standard: 170, wide: 230 }, weight: { compact: 1, standard: 1.25, wide: 1.75 } },
  temperature: { name: "温度", min: { compact: 330, standard: 430, wide: 560 }, weight: { compact: 1, standard: 1.45, wide: 1.9 } },
  fans: { name: "风扇", min: { compact: 190, standard: 195, wide: 240 }, weight: { compact: 1, standard: 1.1, wide: 1.4 } },
  updated: { name: "最近设备上报", min: { compact: 130, standard: 155, wide: 215 }, weight: { compact: 1, standard: 1.3, wide: 1.8 } },
  ams: { name: "AMS", min: { compact: 268, standard: 512, wide: 1122 }, weight: { compact: 1, standard: 1.05, wide: 1 } },
};

const REGULAR_TYPES = ["job", "print", "remaining", "temperature", "fans", "updated"];
const RAIL_TYPES = new Set([...REGULAR_TYPES, "ams"]);
const ALL_TYPES = new Set([...REGULAR_TYPES, "ams", "fault"]);
const DEFAULT_ORDER = ["job", "print", "remaining", "temperature", "fans", "ams:0", "updated", "fault"];

// v1 的旧类型只用于安全迁移；不再允许直接保存。
const LEGACY_REGULAR_TYPES = ["task", "activity", "layers", "progress", "remaining", "nozzle", "bed", "fans", "updated"];
const LEGACY_TEXT_RULES = {
  task: { label: 16, prefix: 8, suffix: 8 },
  activity: {},
  layers: { prefix: 8, suffix: 8 },
  progress: { prefix: 8, suffix: 8 },
  remaining: { label: 16, prefix: 8, suffix: 8 },
  nozzle: { label: 16 },
  bed: { label: 16 },
  fans: {},
  updated: { label: 16, prefix: 8, suffix: 8 },
};

class DisplayConfigError extends Error {
  constructor(message, issues = []) {
    super(message);
    this.name = "DisplayConfigError";
    this.code = "invalid-display";
    this.issues = issues;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cloneDisplay(config) {
  return JSON.parse(JSON.stringify(config));
}

function canonicalUnitId(value) {
  return typeof value === "string" && /^(0|[1-9]\d{0,15})$/.test(value) && Number.isSafeInteger(Number(value))
    ? value : null;
}

function amsId(unitId) {
  return `ams:${unitId}`;
}

function defaultOptions(type) {
  const options = MODULE_OPTIONS[type] || {};
  return Object.fromEntries(Object.entries(options).map(([field, spec]) => [field, spec.default]));
}

function baseModule(type) {
  const entry = { id: type, type, enabled: true };
  if (type !== "fault") entry.size = "standard";
  Object.assign(entry, defaultOptions(type));
  for (const field of Object.keys(TEXT_RULES[type] || {})) entry[field] = "";
  if (type === "ams") {
    entry.unitId = "0";
    entry.id = "ams:0";
  }
  return entry;
}

/** 内置 v2 默认模板：合并信息密度，同时保留原来的阅读顺序。 */
function createDefaultDisplay(revision = 0) {
  const modules = DEFAULT_ORDER.map((id) => {
    if (id === "ams:0") return { id: "ams:0", type: "ams", unitId: "0", enabled: true, size: "standard", ...defaultOptions("ams") };
    return baseModule(id);
  });
  return { version: DISPLAY_SCHEMA_VERSION, revision, modules };
}

const TEMPERATURE_MIN = {
  compact: { 1: 150, 2: 270, 3: 330 },
  standard: { 1: 180, 2: 340, 3: 430 },
  wide: { 1: 230, 2: 430, 3: 560 },
};

/** 温度模块按配置为可见的温度数量取最小宽度，避免只显示一个温度时仍占三列空间。 */
function moduleMin(module) {
  if (module.type === "temperature") {
    const count = ["showNozzle", "showBed", "showChamber"].filter((field) => module[field] !== false).length;
    return TEMPERATURE_MIN[module.size]?.[Math.max(1, Math.min(3, count))] ?? MODULE_SPECS.temperature.min[module.size];
  }
  return MODULE_SPECS[module.type]?.min[module.size];
}

function measureRail(config) {
  const items = [];
  for (const module of config.modules) {
    if (!module.enabled || !RAIL_TYPES.has(module.type)) continue;
    const spec = MODULE_SPECS[module.type];
    const min = moduleMin(module);
    items.push({ id: module.id, type: module.type, size: module.size, min, weight: spec.weight[module.size] });
  }
  const required = items.reduce((sum, item) => sum + item.min, 0);
  return { available: RAIL_WIDTH, required, items };
}

function capacityIssue(measured) {
  const overflow = measured.required - measured.available;
  const shrinkable = measured.items.filter((item) => item.size !== "compact");
  const culprits = shrinkable.length ? shrinkable : measured.items;
  const names = culprits.map((item) => item.type === "ams" ? `AMS ${item.id.slice(4)}` : MODULE_SPECS[item.type].name);
  const detail = names.length ? `请将 ${names.join("、")} 调为更紧凑档位或隐藏部分模块` : "请隐藏部分模块";
  return {
    code: "capacity",
    moduleIds: culprits.map((item) => item.id),
    message: `布局超出可用宽度 ${overflow}px，${detail}`,
    details: { required: measured.required, available: measured.available },
  };
}

/**
 * 按档位权重分配整条轨道宽度。所有启用模块的最小宽度之和不得超过可用宽度；
 * 超过时抛出带受影响模块信息的 DisplayConfigError，不自动压缩或丢弃模块。
 */
function allocateRail(config) {
  const measured = measureRail(config);
  if (measured.required > measured.available) {
    const issue = capacityIssue(measured);
    throw new DisplayConfigError(issue.message, [issue]);
  }
  const totalWeight = measured.items.reduce((sum, item) => sum + item.weight, 0);
  const remaining = measured.available - measured.required;
  let distributed = 0;
  let x = SYSTEM_WIDTH;
  return measured.items.map((item, index) => {
    const extra = index === measured.items.length - 1
      ? remaining - distributed
      : Math.floor(remaining * item.weight / totalWeight);
    distributed += extra;
    const width = item.min + Math.max(0, extra);
    const allocated = { id: item.id, type: item.type, size: item.size, width, x };
    x += width;
    return allocated;
  });
}

function textIssue(issues, moduleId, field, message) {
  issues.push({ code: "text", moduleId, field, message: `${moduleId} 的${field}${message}` });
}

function normalizeText(value, moduleId, field, limit, issues) {
  if (typeof value !== "string") {
    textIssue(issues, moduleId, field, "必须是文本");
    return "";
  }
  const trimmed = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    textIssue(issues, moduleId, field, "只能包含单行文本，不能包含换行或控制字符");
    return "";
  }
  if (Array.from(trimmed).length > limit) {
    textIssue(issues, moduleId, field, `最多 ${limit} 个字符`);
    return "";
  }
  return trimmed;
}

function normalizeOptions(type, source, moduleId, issues) {
  const entry = {};
  for (const [field, spec] of Object.entries(MODULE_OPTIONS[type] || {})) {
    const value = Object.hasOwn(source, field) ? source[field] : spec.default;
    if (typeof value !== "boolean") issues.push({ code: "option", moduleId, field, message: `${moduleId} 的 ${field} 必须是布尔开关` });
    entry[field] = value;
  }
  const contentFields = Object.entries(MODULE_OPTIONS[type] || {}).filter(([, spec]) => spec.content).map(([field]) => field);
  if (contentFields.length && !contentFields.some((field) => entry[field] === true)) {
    issues.push({ code: "empty-module", moduleId, message: `${MODULE_SPECS[type]?.name || "该模块"}至少保留一项显示内容` });
  }
  return entry;
}

/**
 * 校验并规范化 schema v2 显示配置。只接受当前 schema；保存与运行时使用同一套严格规则。
 * 不修改输入对象。
 */
function validateDisplayConfig(raw) {
  const issues = [];
  const fail = (message) => { throw new DisplayConfigError(message || issues[0]?.message || "显示配置无效", issues.length ? issues : [{ code: "invalid", message: message || "显示配置无效" }]); };
  if (!isPlainObject(raw)) fail("显示配置必须是对象");
  const allowedTop = new Set(["version", "revision", "modules"]);
  for (const key of Object.keys(raw)) if (!allowedTop.has(key)) issues.push({ code: "unknown-field", field: key, message: `显示配置包含不支持的字段 ${key}` });
  if (raw.version !== DISPLAY_SCHEMA_VERSION) fail(`不支持的显示配置版本，当前仅支持版本 ${DISPLAY_SCHEMA_VERSION}`);
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 0) issues.push({ code: "revision", message: "显示配置修订号无效" });
  if (!Array.isArray(raw.modules)) fail("显示配置缺少模块列表");
  if (raw.modules.length > REGULAR_TYPES.length + 1 + MAX_AMS_MODULES) issues.push({ code: "too-many", message: "显示配置模块数量超过上限" });

  const canonical = [];
  const seenIds = new Set();
  const seenTypes = new Map();
  const seenUnits = new Set();
  let amsCount = 0;

  for (const source of raw.modules) {
    if (!isPlainObject(source)) { issues.push({ code: "module", message: "模块项必须是对象" }); continue; }
    const type = source.type;
    if (typeof type !== "string" || !ALL_TYPES.has(type)) {
      issues.push({ code: "unknown-module", moduleId: typeof source.id === "string" ? source.id : undefined, message: `不支持的模块类型：${String(type)}` });
      continue;
    }
    if (typeof source.enabled !== "boolean") issues.push({ code: "enabled", moduleId: source.id, message: `${type} 的显示开关无效` });
    if (type === "fault") {
      const allowedKeys = new Set(["id", "type", "enabled", ...Object.keys(MODULE_OPTIONS.fault)]);
      for (const key of Object.keys(source)) if (!allowedKeys.has(key)) issues.push({ code: "field", moduleId: source.id, field: key, message: "故障详情模块不支持该字段" });
      if (source.id !== "fault") issues.push({ code: "id", moduleId: source.id, message: "故障详情模块 ID 无效" });
      if (seenTypes.has("fault")) issues.push({ code: "duplicate", moduleId: "fault", message: "故障详情模块只能出现一次" });
      seenTypes.set("fault", true);
      seenIds.add("fault");
      canonical.push({ id: "fault", type: "fault", enabled: source.enabled === true, ...normalizeOptions("fault", source, "fault", issues) });
      continue;
    }
    if (type === "ams") {
      const allowedKeys = new Set(["id", "type", "unitId", "enabled", "size", ...Object.keys(MODULE_OPTIONS.ams)]);
      for (const key of Object.keys(source)) if (!allowedKeys.has(key)) issues.push({ code: "field", moduleId: source.id, field: key, message: "AMS 模块不支持该字段" });
      const unitId = canonicalUnitId(source.unitId);
      if (unitId === null) issues.push({ code: "unitId", moduleId: source.id, message: "AMS 单元 ID 必须是非负整数" });
      if (source.id !== (unitId !== null ? amsId(unitId) : "")) issues.push({ code: "id", moduleId: source.id, message: "AMS 模块 ID 必须与单元 ID 对应" });
      if (!SIZES.includes(source.size)) issues.push({ code: "size", moduleId: source.id, message: "AMS 档位必须是紧凑、标准或宽" });
      if (unitId !== null) {
        if (seenUnits.has(unitId)) issues.push({ code: "duplicate-ams", moduleId: source.id, message: `AMS 单元 ${unitId} 只能配置一个模块` });
        seenUnits.add(unitId);
        amsCount += 1;
        if (amsCount > MAX_AMS_MODULES) issues.push({ code: "too-many-ams", moduleId: source.id, message: `AMS 模块最多 ${MAX_AMS_MODULES} 个` });
      }
      const id = unitId !== null ? amsId(unitId) : source.id;
      if (seenIds.has(id)) issues.push({ code: "duplicate", moduleId: id, message: "模块 ID 重复" });
      seenIds.add(id);
      if (unitId !== null) canonical.push({ id, type: "ams", unitId, enabled: source.enabled === true, size: source.size, ...normalizeOptions("ams", source, id, issues) });
      continue;
    }
    // 普通内置模块
    if (source.id !== type) issues.push({ code: "id", moduleId: source.id, message: `${type} 模块 ID 无效` });
    if (seenTypes.has(type)) issues.push({ code: "duplicate", moduleId: type, message: `${MODULE_SPECS[type].name}模块只能出现一次` });
    seenTypes.set(type, true);
    if (seenIds.has(type)) issues.push({ code: "duplicate", moduleId: type, message: "模块 ID 重复" });
    seenIds.add(type);
    if (!SIZES.includes(source.size)) issues.push({ code: "size", moduleId: type, message: `${MODULE_SPECS[type].name}档位必须是紧凑、标准或宽` });
    const allowedKeys = new Set(["id", "type", "enabled", "size", ...Object.keys(MODULE_OPTIONS[type] || {}), ...Object.keys(TEXT_RULES[type] || {})]);
    for (const key of Object.keys(source)) if (!allowedKeys.has(key)) issues.push({ code: "field", moduleId: type, field: key, message: `${MODULE_SPECS[type].name}模块不支持字段 ${key}` });
    const entry = { id: type, type, enabled: source.enabled === true, size: source.size, ...normalizeOptions(type, source, type, issues) };
    for (const [field, limit] of Object.entries(TEXT_RULES[type] || {})) {
      entry[field] = normalizeText(Object.hasOwn(source, field) ? source[field] : "", type, field, limit, issues);
    }
    canonical.push(entry);
  }

  for (const type of REGULAR_TYPES) if (!seenTypes.has(type)) issues.push({ code: "missing", moduleId: type, message: `缺少内置模块：${MODULE_SPECS[type].name}` });
  if (!seenTypes.has("fault")) issues.push({ code: "missing", moduleId: "fault", message: "缺少故障详情模块" });

  if (issues.length) throw new DisplayConfigError(issues[0].message, issues);
  const canonicalConfig = { version: DISPLAY_SCHEMA_VERSION, revision: raw.revision, modules: canonical };
  try {
    allocateRail(canonicalConfig);
  } catch (error) {
    if (error instanceof DisplayConfigError) throw error;
    throw new DisplayConfigError("布局无法排布", [{ code: "capacity", message: "布局无法排布" }]);
  }
  return canonicalConfig;
}

/** 严格确认 v1 旧配置结构；任何损坏的旧配置都不猜测补全，由运行时整体回退默认。 */
function readLegacyV1(raw) {
  const issues = [];
  const fail = (message) => { throw new DisplayConfigError(message || issues[0]?.message || "显示配置无效", issues.length ? issues : [{ code: "invalid", message: message || "显示配置无效" }]); };
  if (!isPlainObject(raw) || raw.version !== 1) fail("不是版本 1 的显示配置");
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 0) fail("旧版显示配置修订号无效");
  if (!Array.isArray(raw.modules)) fail("旧版显示配置缺少模块列表");
  const byType = new Map();
  const ams = [];
  const fault = [];
  const seenIds = new Set();
  const seenUnits = new Set();
  for (const source of raw.modules) {
    if (!isPlainObject(source)) fail("旧版模块项必须是对象");
    const type = source.type;
    if (typeof type !== "string") fail("旧版模块类型无效");
    if (typeof source.enabled !== "boolean") fail("旧版模块显示开关无效");
    if (type === "fault") {
      const allowed = new Set(["id", "type", "enabled"]);
      if (source.id !== "fault" || Object.keys(source).some((key) => !allowed.has(key)) || seenIds.has("fault")) fail("旧版故障模块无效");
      seenIds.add("fault");
      fault.push({ id: "fault", type: "fault", enabled: source.enabled });
      continue;
    }
    if (type === "ams") {
      const allowed = new Set(["id", "type", "unitId", "enabled", "size"]);
      const unitId = canonicalUnitId(source.unitId);
      if (Object.keys(source).some((key) => !allowed.has(key)) || !SIZES.includes(source.size) || unitId === null || source.id !== amsId(unitId) || seenUnits.has(unitId)) fail("旧版 AMS 模块无效");
      seenUnits.add(unitId);
      if (seenIds.has(source.id)) fail("旧版模块 ID 重复");
      seenIds.add(source.id);
      ams.push({ id: source.id, type: "ams", unitId, enabled: source.enabled, size: source.size, order: raw.modules.indexOf(source) });
      continue;
    }
    if (!LEGACY_REGULAR_TYPES.includes(type) || source.id !== type || byType.has(type) || seenIds.has(type)) fail(`旧版模块 ${String(type)} 无效`);
    const allowed = new Set(["id", "type", "enabled", "size", ...Object.keys(LEGACY_TEXT_RULES[type] || {})]);
    if (!SIZES.includes(source.size) || Object.keys(source).some((key) => !allowed.has(key))) fail(`旧版模块 ${type} 含不支持字段或档位`);
    const entry = { id: type, type, enabled: source.enabled, size: source.size };
    for (const [field, limit] of Object.entries(LEGACY_TEXT_RULES[type] || {})) entry[field] = normalizeText(Object.hasOwn(source, field) ? source[field] : "", type, field, limit, issues);
    seenIds.add(type);
    byType.set(type, entry);
  }
  if (!fault.length || LEGACY_REGULAR_TYPES.some((type) => !byType.has(type))) fail("旧版显示配置缺少内置模块");
  if (issues.length) fail();
  return { byType, ams, fault: fault[0] };
}

const SIZE_RANK = { compact: 0, standard: 1, wide: 2 };
function largerSize(...sources) {
  let selected = "standard";
  let rank = -1;
  for (const source of sources) {
    if (!source || SIZE_RANK[source.size] <= rank) continue;
    selected = source.size;
    rank = SIZE_RANK[source.size];
  }
  return selected;
}

/** 只参考原本启用项的字号偏好；隐藏项的档位不应把合并模块撑宽。 */
function mergedSize(first, second) {
  const enabled = [first, second].filter((entry) => entry?.enabled);
  return enabled.length ? largerSize(...enabled) : "standard";
}

/**
 * 把 v1 的单指标模块按阅读位置无损合并为 v2 复合模块。
 * 旧显隐偏好继续有效；旧配置未出现过的腔温保持隐藏，避免升级后突然多出数据。
 */
function migrateV1Display(raw) {
  const { byType, ams, fault } = readLegacyV1(raw);
  const task = byType.get("task"); const activity = byType.get("activity");
  const layers = byType.get("layers"); const progress = byType.get("progress");
  const remaining = byType.get("remaining"); const nozzle = byType.get("nozzle"); const bed = byType.get("bed");
  const fans = byType.get("fans"); const updated = byType.get("updated");
  const bothTask = task.enabled || activity.enabled;
  const bothPrint = layers.enabled || progress.enabled;
  const bothTemp = nozzle.enabled || bed.enabled;
  const merged = {
    job: { id: "job", type: "job", enabled: bothTask, size: mergedSize(task, activity), showTask: bothTask ? task.enabled : true, showStatus: bothTask ? activity.enabled : true, label: task.label, prefix: task.prefix, suffix: task.suffix },
    print: { id: "print", type: "print", enabled: bothPrint, size: mergedSize(layers, progress), showLayers: bothPrint ? layers.enabled : true, showProgress: bothPrint ? progress.enabled : true, showBar: bothPrint ? progress.enabled : true, layerPrefix: layers.prefix, layerSuffix: layers.suffix, progressPrefix: progress.prefix, progressSuffix: progress.suffix },
    remaining: { id: "remaining", type: "remaining", enabled: remaining.enabled, size: remaining.size, showRemaining: true, showEta: true, label: remaining.label, prefix: remaining.prefix, suffix: remaining.suffix },
    temperature: { id: "temperature", type: "temperature", enabled: bothTemp, size: mergedSize(nozzle, bed), showNozzle: bothTemp ? nozzle.enabled : true, showBed: bothTemp ? bed.enabled : true, showChamber: !bothTemp, showTargets: true, nozzleLabel: nozzle.label, bedLabel: bed.label, chamberLabel: "" },
    fans: { id: "fans", type: "fans", enabled: fans.enabled, size: fans.size, ...defaultOptions("fans") },
    updated: { id: "updated", type: "updated", enabled: updated.enabled, size: updated.size, ...defaultOptions("updated"), label: updated.label, prefix: updated.prefix, suffix: updated.suffix },
  };
  const modules = [];
  const emitted = new Set();
  for (const legacy of raw.modules) {
    if (legacy.type === "ams") {
      const item = ams.find((entry) => entry.id === legacy.id);
      modules.push({ id: item.id, type: "ams", unitId: item.unitId, enabled: item.enabled, size: item.size, ...defaultOptions("ams") });
      continue;
    }
    if (legacy.type === "fault") { modules.push({ ...fault, takeHistorical: true }); continue; }
    const target = ({ task: "job", activity: "job", layers: "print", progress: "print", nozzle: "temperature", bed: "temperature" })[legacy.type] || legacy.type;
    if (emitted.has(target)) continue;
    emitted.add(target);
    modules.push(merged[target]);
  }
  // v1 的轨道排序不含故障详情；若旧数据把故障放在中途，迁移后仍固定在末尾。
  const faultIndex = modules.findIndex((item) => item.type === "fault");
  if (faultIndex >= 0 && faultIndex !== modules.length - 1) modules.push(...modules.splice(faultIndex, 1));
  const provisional = { version: DISPLAY_SCHEMA_VERSION, revision: raw.revision, modules };
  // 极少数旧配置把宽度集中在被合并的单个模块上；新规格若超容量，按节省宽度从大到小降档直至装入。
  while (measureRail(provisional).required > RAIL_WIDTH) {
    let pick = null;
    for (const item of provisional.modules) {
      if (!item.enabled || !RAIL_TYPES.has(item.type) || item.size === "compact") continue;
      const nextSize = item.size === "wide" ? "standard" : "compact";
      const saving = moduleMin(item) - moduleMin({ ...item, size: nextSize });
      if (saving > 0 && (!pick || saving > pick.saving)) pick = { item, nextSize, saving };
    }
    if (!pick) break;
    pick.item.size = pick.nextSize;
  }
  return validateDisplayConfig(provisional);
}

/** 运行时安全入口：v1 安全迁移；缺失用默认；任何非法/不支持配置整体回退默认。 */
function resolveDisplayConfig(raw, { fallbackRevision = 0 } = {}) {
  if (raw === undefined || raw === null) return { config: createDefaultDisplay(fallbackRevision), source: "default", invalid: false };
  try {
    if (isPlainObject(raw) && raw.version === 1) {
      return { config: migrateV1Display(raw), source: "custom", invalid: false, migrated: true };
    }
    return { config: validateDisplayConfig(raw), source: "custom", invalid: false };
  } catch {
    return { config: createDefaultDisplay(fallbackRevision), source: "default", invalid: true };
  }
}

module.exports = {
  DISPLAY_WIDTH,
  DISPLAY_HEIGHT,
  SYSTEM_WIDTH,
  RAIL_WIDTH,
  DISPLAY_SCHEMA_VERSION,
  MAX_AMS_MODULES,
  SIZES,
  SIZE_LABELS,
  TEXT_LIMITS,
  TEXT_FIELDS,
  TEXT_RULES,
  MODULE_OPTIONS,
  MODULE_SPECS,
  REGULAR_TYPES,
  RAIL_TYPES,
  ALL_TYPES,
  DisplayConfigError,
  cloneDisplay,
  canonicalUnitId,
  amsId,
  createDefaultDisplay,
  measureRail,
  moduleMin,
  allocateRail,
  validateDisplayConfig,
  migrateV1Display,
  resolveDisplayConfig,
};
