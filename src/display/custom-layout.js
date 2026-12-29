/**
 * Flexbar 自定义显示布局的纯数据规则。
 *
 * 后端运行时与浏览器后台预览共用本模块：配置校验、默认模板、宽度分配都在这里，
 * 不读取宿主、不访问网络。任何不可信配置都必须先经过 validateDisplayConfig。
 */

const DISPLAY_WIDTH = 2170;
const DISPLAY_HEIGHT = 60;
const SYSTEM_WIDTH = 180;
const RAIL_WIDTH = DISPLAY_WIDTH - SYSTEM_WIDTH;
const DISPLAY_SCHEMA_VERSION = 1;
const MAX_AMS_MODULES = 64;

const SIZES = ["compact", "standard", "wide"];
const SIZE_LABELS = { compact: "紧凑", standard: "标准", wide: "宽" };

const TEXT_LIMITS = { label: 16, prefix: 8, suffix: 8 };

/** 每个内置指标模块的固定规格；宽度只由档位决定，最小宽度保证可读。 */
const MODULE_SPECS = {
  task: { name: "任务名", min: { compact: 160, standard: 210, wide: 300 }, weight: { compact: 1, standard: 1.5, wide: 2.2 } },
  activity: { name: "打印状态", min: { compact: 96, standard: 104, wide: 140 }, weight: { compact: 1, standard: 1.2, wide: 1.6 } },
  layers: { name: "层数", min: { compact: 130, standard: 140, wide: 180 }, weight: { compact: 1, standard: 1.2, wide: 1.5 } },
  progress: { name: "进度", min: { compact: 160, standard: 180, wide: 230 }, weight: { compact: 1, standard: 1.35, wide: 1.9 } },
  remaining: { name: "预计剩余", min: { compact: 125, standard: 150, wide: 205 }, weight: { compact: 1, standard: 1.25, wide: 1.75 } },
  nozzle: { name: "喷嘴温度", min: { compact: 165, standard: 180, wide: 230 }, weight: { compact: 1, standard: 1.3, wide: 1.8 } },
  bed: { name: "热床温度", min: { compact: 145, standard: 155, wide: 205 }, weight: { compact: 1, standard: 1.25, wide: 1.7 } },
  fans: { name: "风扇", min: { compact: 190, standard: 195, wide: 240 }, weight: { compact: 1, standard: 1.1, wide: 1.4 } },
  updated: { name: "最近设备上报", min: { compact: 130, standard: 155, wide: 215 }, weight: { compact: 1, standard: 1.3, wide: 1.8 } },
  ams: { name: "AMS", min: { compact: 268, standard: 512, wide: 1122 }, weight: { compact: 1, standard: 1.05, wide: 1 } },
};

const REGULAR_TYPES = ["task", "activity", "layers", "progress", "remaining", "nozzle", "bed", "fans", "updated"];
const RAIL_TYPES = new Set([...REGULAR_TYPES, "ams"]);
const ALL_TYPES = new Set([...REGULAR_TYPES, "ams", "fault"]);

const TEXT_RULES = {
  task: { label: true, prefix: true, suffix: true },
  activity: {},
  layers: { prefix: true, suffix: true },
  progress: { prefix: true, suffix: true },
  remaining: { label: true, prefix: true, suffix: true },
  nozzle: { label: true },
  bed: { label: true },
  fans: {},
  updated: { label: true, prefix: true, suffix: true },
  ams: {},
  fault: {},
};

const DEFAULT_ORDER = ["task", "activity", "layers", "progress", "remaining", "nozzle", "bed", "fans", "ams:0", "updated", "fault"];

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

function baseModule(type) {
  const entry = { id: type, type, enabled: true, size: "standard" };
  for (const field of ["label", "prefix", "suffix"]) {
    if (TEXT_RULES[type]?.[field]) entry[field] = "";
  }
  return entry;
}

/** 内置默认模板：接近 v0.8.0 的常用信息顺序，只启用 AMS 单元 0。 */
function createDefaultDisplay(revision = 0) {
  const modules = DEFAULT_ORDER.map((id) => {
    if (id === "fault") return { id: "fault", type: "fault", enabled: true };
    if (id === "ams:0") return { id: "ams:0", type: "ams", unitId: "0", enabled: true, size: "standard" };
    return baseModule(id);
  });
  return { version: DISPLAY_SCHEMA_VERSION, revision, modules };
}

function measureRail(config) {
  const items = [];
  for (const module of config.modules) {
    if (!module.enabled || !RAIL_TYPES.has(module.type)) continue;
    const spec = MODULE_SPECS[module.type];
    const min = spec.min[module.size];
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
  let remaining = measured.available - measured.required;
  let distributed = 0;
  let x = SYSTEM_WIDTH;
  return measured.items.map((item, index) => {
    let extra = index === measured.items.length - 1
      ? remaining - distributed
      : Math.floor(remaining * item.weight / totalWeight);
    if (extra < 0) extra = 0;
    distributed += extra;
    const width = item.min + extra;
    const allocated = { id: item.id, type: item.type, size: item.size, width, x };
    x += width;
    return allocated;
  });
}

function textIssue(issues, moduleId, field, message) {
  issues.push({ code: "text", moduleId, field, message: `${moduleId} 的${field === "label" ? "标签别名" : field === "prefix" ? "前缀" : "后缀"}${message}` });
}

function normalizeText(value, moduleId, field, issues) {
  if (typeof value !== "string") {
    textIssue(issues, moduleId, field, "必须是文本");
    return "";
  }
  const trimmed = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    textIssue(issues, moduleId, field, "只能包含单行文本，不能包含换行或控制字符");
    return "";
  }
  if (Array.from(trimmed).length > TEXT_LIMITS[field]) {
    textIssue(issues, moduleId, field, `最多 ${TEXT_LIMITS[field]} 个字符`);
    return "";
  }
  return trimmed;
}

/**
 * 校验并规范化显示配置。只接受当前 schema；保存时与运行时使用同一套严格规则。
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
      for (const key of Object.keys(source)) if (!["id", "type", "enabled"].includes(key)) issues.push({ code: "field", moduleId: source.id, field: key, message: "故障详情模块不支持该字段" });
      if (source.id !== "fault") issues.push({ code: "id", moduleId: source.id, message: "故障详情模块 ID 无效" });
      if (seenTypes.has("fault")) issues.push({ code: "duplicate", moduleId: "fault", message: "故障详情模块只能出现一次" });
      seenTypes.set("fault", true);
      if (!seenIds.has("fault")) seenIds.add("fault");
      canonical.push({ id: "fault", type: "fault", enabled: source.enabled === true });
      continue;
    }
    if (type === "ams") {
      for (const key of Object.keys(source)) if (!["id", "type", "unitId", "enabled", "size"].includes(key)) issues.push({ code: "field", moduleId: source.id, field: key, message: "AMS 模块不支持该字段" });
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
      if (unitId !== null) canonical.push({ id, type: "ams", unitId, enabled: source.enabled === true, size: source.size });
      continue;
    }
    // 普通内置模块
    if (source.id !== type) issues.push({ code: "id", moduleId: source.id, message: `${type} 模块 ID 无效` });
    if (seenTypes.has(type)) issues.push({ code: "duplicate", moduleId: type, message: `${MODULE_SPECS[type].name}模块只能出现一次` });
    seenTypes.set(type, true);
    if (seenIds.has(type)) issues.push({ code: "duplicate", moduleId: type, message: "模块 ID 重复" });
    seenIds.add(type);
    if (!SIZES.includes(source.size)) issues.push({ code: "size", moduleId: type, message: `${MODULE_SPECS[type].name}档位必须是紧凑、标准或宽` });
    const allowedKeys = new Set(["id", "type", "enabled", "size"]);
    for (const field of ["label", "prefix", "suffix"]) if (TEXT_RULES[type][field]) allowedKeys.add(field);
    for (const key of Object.keys(source)) if (!allowedKeys.has(key)) issues.push({ code: "field", moduleId: type, field: key, message: `${MODULE_SPECS[type].name}模块不支持字段 ${key}` });
    const entry = { id: type, type, enabled: source.enabled === true, size: source.size };
    for (const field of ["label", "prefix", "suffix"]) {
      if (TEXT_RULES[type][field]) entry[field] = normalizeText(Object.hasOwn(source, field) ? source[field] : "", type, field, issues);
    }
    canonical.push(entry);
  }

  for (const type of REGULAR_TYPES) if (!seenTypes.has(type)) issues.push({ code: "missing", moduleId: type, message: `缺少内置模块：${MODULE_SPECS[type].name}` });
  if (!seenTypes.has("fault")) issues.push({ code: "missing", moduleId: "fault", message: "缺少故障详情模块" });

  if (issues.length) {
    throw new DisplayConfigError(issues[0].message, issues);
  }
  const canonicalConfig = { version: DISPLAY_SCHEMA_VERSION, revision: raw.revision, modules: canonical };
  try {
    allocateRail(canonicalConfig);
  } catch (error) {
    if (error instanceof DisplayConfigError) throw error;
    throw new DisplayConfigError("布局无法排布", [{ code: "capacity", message: "布局无法排布" }]);
  }
  return canonicalConfig;
}

/** 运行时安全入口：缺失使用默认模板，任何非法/不支持配置整体回退默认。 */
function resolveDisplayConfig(raw, { fallbackRevision = 0 } = {}) {
  if (raw === undefined || raw === null) return { config: createDefaultDisplay(fallbackRevision), source: "default", invalid: false };
  try {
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
  TEXT_RULES,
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
  allocateRail,
  validateDisplayConfig,
  resolveDisplayConfig,
};
