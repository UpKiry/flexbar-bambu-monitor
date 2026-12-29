/**
 * 浏览器后台「显示」编辑器的草稿操作。全部为纯函数，返回新的配置对象，便于测试。
 */
const {
  TEXT_RULES,
  MODULE_OPTIONS,
  SIZES,
  RAIL_TYPES,
  MAX_AMS_MODULES,
  amsId,
  canonicalUnitId,
  cloneDisplay,
} = require("../../display/custom-layout");

function moduleIndex(config, id) {
  return config.modules.findIndex((item) => item.id === id);
}

function toggleModule(config, id) {
  const next = cloneDisplay(config);
  const index = moduleIndex(next, id);
  if (index < 0) return next;
  next.modules[index].enabled = !next.modules[index].enabled;
  return next;
}

/** 在已显示的普通模块与 AMS 模块之间上移/下移；故障详情是按需接管，不参与轨道顺序。 */
function moveModule(config, id, direction) {
  const next = cloneDisplay(config);
  const visible = next.modules
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.enabled && RAIL_TYPES.has(item.type));
  const position = visible.findIndex(({ item }) => item.id === id);
  if (position < 0) return next;
  const target = position + (direction < 0 ? -1 : 1);
  if (target < 0 || target >= visible.length) return next;
  const a = visible[position].index;
  const b = visible[target].index;
  const swap = next.modules[a];
  next.modules[a] = next.modules[b];
  next.modules[b] = swap;
  return next;
}

function setModuleSize(config, id, size) {
  const next = cloneDisplay(config);
  if (!SIZES.includes(size)) return next;
  const entry = next.modules[moduleIndex(next, id)];
  if (!entry || entry.type === "fault") return next;
  entry.size = size;
  return next;
}

function setModuleText(config, id, field, value) {
  const next = cloneDisplay(config);
  const entry = next.modules[moduleIndex(next, id)];
  if (!entry || !TEXT_RULES[entry.type]?.[field]) return next;
  entry[field] = typeof value === "string" ? value : "";
  return next;
}

/** 只切换该模块类型已声明的布尔显示选项；保存时仍由完整 schema 校验至少保留一项内容。 */
function setModuleOption(config, id, field, value) {
  const next = cloneDisplay(config);
  const entry = next.modules[moduleIndex(next, id)];
  if (!entry || !Object.hasOwn(MODULE_OPTIONS[entry.type] || {}, field) || typeof value !== "boolean") return next;
  entry[field] = value;
  return next;
}

function normalizeDraftUnitId(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,16}$/.test(text) || !Number.isSafeInteger(Number(text))) return null;
  return canonicalUnitId(String(Number(text)));
}

function addAmsModule(config, unitId, { enabled = true, size = "standard" } = {}) {
  const canonical = normalizeDraftUnitId(unitId);
  if (canonical === null) throw new Error("AMS 单元 ID 必须是非负整数");
  const next = cloneDisplay(config);
  const amsCount = next.modules.filter((item) => item.type === "ams").length;
  if (amsCount >= MAX_AMS_MODULES) throw new Error(`AMS 模块最多 ${MAX_AMS_MODULES} 个`);
  const id = amsId(canonical);
  if (next.modules.some((item) => item.id === id)) throw new Error(`AMS 单元 ${canonical} 已添加`);
  const entry = {
    id, type: "ams", unitId: canonical, enabled, size: SIZES.includes(size) ? size : "standard",
    showMaterial: true, showRemaining: true,
  };
  const faultIndex = moduleIndex(next, "fault");
  if (faultIndex >= 0) next.modules.splice(faultIndex, 0, entry);
  else next.modules.push(entry);
  return next;
}

function changeAmsUnitId(config, id, unitId) {
  const canonical = normalizeDraftUnitId(unitId);
  if (canonical === null) throw new Error("AMS 单元 ID 必须是非负整数");
  const next = cloneDisplay(config);
  const index = moduleIndex(next, id);
  if (index < 0 || next.modules[index].type !== "ams") return next;
  const newId = amsId(canonical);
  if (next.modules.some((item) => item.id === newId)) throw new Error(`AMS 单元 ${canonical} 已添加`);
  const entry = next.modules[index];
  entry.unitId = canonical;
  entry.id = newId;
  return next;
}

function removeAmsModule(config, id) {
  const next = cloneDisplay(config);
  const entry = next.modules[moduleIndex(next, id)];
  if (!entry || entry.type !== "ams") return next;
  next.modules = next.modules.filter((item) => item.id !== id);
  return next;
}

function withoutRevision(config) {
  const copy = cloneDisplay(config);
  delete copy.revision;
  return copy;
}

function isDirty(saved, draft) {
  if (!saved || !draft) return false;
  return JSON.stringify(withoutRevision(saved)) !== JSON.stringify(withoutRevision(draft));
}

module.exports = {
  toggleModule,
  moveModule,
  setModuleSize,
  setModuleOption,
  setModuleText,
  normalizeDraftUnitId,
  addAmsModule,
  changeAmsUnitId,
  removeAmsModule,
  isDirty,
  withoutRevision,
};
