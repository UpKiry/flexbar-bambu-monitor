const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DISPLAY_SCHEMA_VERSION, RAIL_WIDTH, MAX_AMS_MODULES,
  MODULE_OPTIONS, TEXT_RULES, moduleMin,
  createDefaultDisplay, validateDisplayConfig, resolveDisplayConfig, migrateV1Display,
  allocateRail, measureRail, cloneDisplay,
} = require("../src/display/custom-layout");
const ops = require("../src/admin/client/display-draft");

const ALL_TEXT_BLANK = {
  job: { label: "", prefix: "", suffix: "" },
  print: { layerPrefix: "", layerSuffix: "", progressPrefix: "", progressSuffix: "" },
  remaining: { label: "", prefix: "", suffix: "" },
  temperature: { nozzleLabel: "", bedLabel: "", chamberLabel: "" },
  updated: { label: "", prefix: "", suffix: "" },
};

function legacyDisplay(overrides = {}) {
  const base = {
    task: { id: "task", type: "task", enabled: true, size: "standard", ...ALL_TEXT_BLANK.job },
    activity: { id: "activity", type: "activity", enabled: true, size: "standard" },
    layers: { id: "layers", type: "layers", enabled: true, size: "standard", prefix: "", suffix: "" },
    progress: { id: "progress", type: "progress", enabled: true, size: "standard", prefix: "", suffix: "" },
    remaining: { id: "remaining", type: "remaining", enabled: true, size: "standard", ...ALL_TEXT_BLANK.remaining },
    nozzle: { id: "nozzle", type: "nozzle", enabled: true, size: "standard", label: "" },
    bed: { id: "bed", type: "bed", enabled: true, size: "standard", label: "" },
    fans: { id: "fans", type: "fans", enabled: true, size: "standard" },
    updated: { id: "updated", type: "updated", enabled: true, size: "standard", ...ALL_TEXT_BLANK.updated },
    fault: { id: "fault", type: "fault", enabled: true },
  };
  const modules = [];
  for (const [key, value] of Object.entries(base)) {
    if (key === "fault") continue;
    modules.push({ ...value, ...(overrides[key] || {}) });
    if (key === "fans") modules.push({ id: "ams:0", type: "ams", unitId: "0", enabled: true, size: "standard" });
  }
  modules.push({ ...base.fault, ...(overrides.fault || {}) });
  return { version: 1, revision: overrides.revision ?? 5, modules: overrides.modules || modules };
}

test("默认模板由 v2 模块系统生成，顺序固定并只启用 AMS 0", () => {
  const display = createDefaultDisplay();
  assert.equal(display.version, DISPLAY_SCHEMA_VERSION);
  assert.equal(display.version, 2);
  assert.equal(display.revision, 0);
  assert.deepEqual(display.modules.map((m) => m.id), ["job", "print", "remaining", "temperature", "fans", "ams:0", "updated", "fault"]);
  assert.equal(display.modules.filter((m) => m.type === "ams").length, 1);
  for (const module of display.modules) {
    assert.equal(module.enabled, true);
    if (module.type === "fault") continue;
    assert.equal(module.size, "standard");
    for (const [field, option] of Object.entries(MODULE_OPTIONS[module.type])) assert.equal(module[field], option.default, `${module.type}.${field} 默认开启`);
    for (const field of Object.keys(TEXT_RULES[module.type] || {})) assert.equal(module[field], "", `${module.type}.${field} 默认空`);
  }
  assert.equal(display.modules.find((m) => m.type === "temperature").showChamber, true);
  const validated = validateDisplayConfig(display);
  assert.deepEqual(validated, display);
});

test("默认模板装入 2170 × 60 轨道，温度与风扇同档同宽并共用固定系统栏 180px", () => {
  const display = createDefaultDisplay();
  const measured = measureRail(display);
  assert.equal(measured.available, RAIL_WIDTH);
  assert.equal(measured.required, 1687);
  assert.ok(measured.required <= measured.available, `默认模板最小宽度 ${measured.required} 应可装入 ${measured.available}`);
  const allocated = allocateRail(display);
  assert.ok(allocated.every((item) => item.width >= measured.items.find((m) => m.id === item.id).min));
  assert.equal(allocated.at(-1).x + allocated.at(-1).width, RAIL_WIDTH + 180);
  assert.equal(allocated[0].x, 180);
  const temperature = allocated.find((item) => item.id === "temperature");
  const fans = allocated.find((item) => item.id === "fans");
  assert.equal(temperature.width, 233);
  assert.equal(fans.width, 233);
  assert.equal(temperature.width, fans.width, "默认标准档温度与风扇逐像素等宽");
  for (const size of ["compact", "standard", "wide"]) {
    const temp = { ...display.modules.find((m) => m.id === "temperature"), size };
    const fan = { ...display.modules.find((m) => m.id === "fans"), size };
    assert.equal(moduleMin(temp), moduleMin(fan), `${size} 档最小宽度一致`);
    // 隐藏某路温度不改变规格；同档仍与风扇等宽，不变成缩小的独立卡片。
    const hidden = { ...temp, showNozzle: false, showBed: false };
    assert.equal(moduleMin(hidden), moduleMin(fan));
  }
});

test("隐藏全部可选模块仍是合法布局并分配为空轨道", () => {
  const display = createDefaultDisplay();
  display.modules.forEach((mod) => { if (mod.type !== "fault") mod.enabled = false; });
  const validated = validateDisplayConfig(display);
  assert.deepEqual(allocateRail(validated), []);
  assert.equal(measureRail(validated).required, 0);
});

test("运行时遇到缺失配置用默认，未来版本或损坏配置回退默认，v1 合法配置安全迁移", () => {
  const missing = resolveDisplayConfig(undefined);
  assert.equal(missing.source, "default");
  assert.equal(missing.invalid, false);
  assert.equal(missing.config.revision, 0);
  for (const bad of [42, {}, { version: 99, revision: 3, modules: [] }, { ...createDefaultDisplay(2), modules: "bad" }, legacyDisplay({ modules: [{ id: "task", type: "task", enabled: true, size: "wide" }] })]) {
    const resolved = resolveDisplayConfig(bad);
    assert.equal(resolved.source, "default", JSON.stringify(bad).slice(0, 80));
    assert.equal(resolved.invalid, true);
    assert.deepEqual(resolved.config, createDefaultDisplay(0));
  }
  const v1 = legacyDisplay();
  assert.throws(() => validateDisplayConfig(v1), /版本 2/);
  const migrated = resolveDisplayConfig(v1);
  assert.equal(migrated.invalid, false);
  assert.equal(migrated.source, "custom");
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.config.version, 2);
  assert.equal(migrated.config.revision, 5);
});

test("v1 单指标模块按位置合并为 v2，保留顺序、档位、文本与旧显隐偏好", () => {
  const v1 = legacyDisplay({
    revision: 7,
    task: { label: "作业", prefix: "任", suffix: "完" },
    activity: { enabled: false, size: "compact" },
    layers: { prefix: "第", suffix: "层", size: "standard" },
    progress: { suffix: "成", prefix: "完", size: "wide" },
    remaining: { label: "还剩", prefix: "余", suffix: "时" },
    nozzle: { label: "喷头 / 目标", size: "standard" },
    bed: { enabled: false, size: "compact", label: "平台 / 目标" },
    fans: { size: "wide" },
    updated: { label: "更新于", prefix: "更", suffix: "新" },
  });
  const migrated = migrateV1Display(v1);
  assert.deepEqual(migrated.modules.map((m) => m.id), ["job", "print", "remaining", "temperature", "fans", "ams:0", "updated", "fault"]);
  assert.equal(migrated.revision, 7);
  const job = migrated.modules.find((m) => m.id === "job");
  assert.deepEqual({ enabled: job.enabled, size: job.size, showTask: job.showTask, showStatus: job.showStatus, label: job.label, prefix: job.prefix, suffix: job.suffix },
    { enabled: true, size: "standard", showTask: true, showStatus: false, label: "作业", prefix: "任", suffix: "完" });
  const print = migrated.modules.find((m) => m.id === "print");
  assert.deepEqual({ enabled: print.enabled, size: print.size, showLayers: print.showLayers, showProgress: print.showProgress, showBar: print.showBar, layerPrefix: print.layerPrefix, layerSuffix: print.layerSuffix, progressPrefix: print.progressPrefix, progressSuffix: print.progressSuffix },
    { enabled: true, size: "wide", showLayers: true, showProgress: true, showBar: true, layerPrefix: "第", layerSuffix: "层", progressPrefix: "完", progressSuffix: "成" });
  const remaining = migrated.modules.find((m) => m.id === "remaining");
  assert.deepEqual([remaining.showRemaining, remaining.showEta, remaining.label, remaining.prefix, remaining.suffix], [true, true, "还剩", "余", "时"]);
  const temperature = migrated.modules.find((m) => m.id === "temperature");
  assert.deepEqual({ enabled: temperature.enabled, size: temperature.size, showNozzle: temperature.showNozzle, showBed: temperature.showBed, showChamber: temperature.showChamber, showTargets: temperature.showTargets, nozzleLabel: temperature.nozzleLabel, bedLabel: temperature.bedLabel },
    { enabled: true, size: "standard", showNozzle: true, showBed: false, showChamber: false, showTargets: true, nozzleLabel: "喷头 / 目标", bedLabel: "平台 / 目标" });
  assert.equal(migrated.modules.find((m) => m.id === "fans").size, "wide");
  assert.ok(Object.values(MODULE_OPTIONS.fans).every((_, index, list) => migrated.modules.find((m) => m.id === "fans")[Object.keys(MODULE_OPTIONS.fans)[index]] === list[index].default));
  assert.deepEqual(migrated.modules.find((m) => m.id === "updated"), { id: "updated", type: "updated", enabled: true, size: "standard", showFault: true, showSeconds: true, label: "更新于", prefix: "更", suffix: "新" });
  assert.deepEqual(migrated.modules.find((m) => m.id === "ams:0"), { id: "ams:0", type: "ams", unitId: "0", enabled: true, size: "standard", showMaterial: true, showRemaining: true });
  assert.equal(migrated.modules.find((m) => m.id === "fault").takeHistorical, true);
  assert.deepEqual(validateDisplayConfig(migrated), migrated);

  // 只显示过打印状态、隐藏任务名的旧布局，迁移后仍只显示状态；绝不会突然多出旧用户未见过的腔温。
  const statusOnly = legacyDisplay({ task: { enabled: false, size: "wide" }, activity: { enabled: true, size: "compact" }, bed: { enabled: false, size: "compact" } });
  const converted = migrateV1Display(statusOnly);
  const statusJob = converted.modules.find((m) => m.id === "job");
  assert.deepEqual([statusJob.enabled, statusJob.showTask, statusJob.showStatus, statusJob.size], [true, false, true, "compact"]);
  assert.equal(converted.modules.find((m) => m.id === "temperature").showChamber, false);
});

test("校验拒绝未知模块、重复 AMS、非法档位、非布尔开关与空内容模块", () => {
  for (const mutate of [
    (d) => { d.modules[0].type = "weather"; },
    (d) => { d.modules.push({ id: "ams:0", type: "ams", unitId: "0", enabled: true, size: "standard", showMaterial: true, showRemaining: true }); },
    (d) => { d.modules[0].size = "huge"; },
    (d) => { d.modules.find((m) => m.type === "print").label = "改状态"; },
    (d) => { d.modules[0].extra = true; },
    (d) => { d.modules.pop(); },
    (d) => { d.version = 3; },
    (d) => { const job = d.modules.find((m) => m.type === "job"); job.showTask = false; job.showStatus = false; },
    (d) => { d.modules.find((m) => m.type === "temperature").showChamber = "yes"; },
    (d) => { const temp = d.modules.find((m) => m.type === "temperature"); temp.showNozzle = false; temp.showBed = false; temp.showChamber = false; },
  ]) {
    const display = cloneDisplay(createDefaultDisplay());
    mutate(display);
    assert.throws(() => validateDisplayConfig(display), (error) => {
      assert.equal(error.name, "DisplayConfigError");
      assert.ok(Array.isArray(error.issues) && error.issues.length > 0);
      return true;
    });
  }
  const empty = cloneDisplay(createDefaultDisplay());
  empty.modules.find((m) => m.type === "remaining").showRemaining = false;
  empty.modules.find((m) => m.type === "remaining").showEta = false;
  assert.throws(() => validateDisplayConfig(empty), /预计剩余与完成至少保留一项显示内容/);
  const nonBoolean = cloneDisplay(createDefaultDisplay());
  nonBoolean.modules.find((m) => m.type === "fans").showPart = "yes";
  assert.throws(() => validateDisplayConfig(nonBoolean), /布尔开关/);
});

test("文字只允许单行纯文本，按 Unicode 字符限制长度并规范化首尾空白", () => {
  const display = cloneDisplay(createDefaultDisplay());
  const temperature = display.modules.find((m) => m.type === "temperature");
  temperature.nozzleLabel = "  喷头 / 目标  ";
  const job = display.modules.find((m) => m.type === "job");
  job.prefix = "任务：";
  job.suffix = "完成";
  const print = display.modules.find((m) => m.type === "print");
  print.layerPrefix = "第";
  print.progressSuffix = "成";
  const validated = validateDisplayConfig(display);
  assert.equal(validated.modules.find((m) => m.type === "temperature").nozzleLabel, "喷头 / 目标");
  assert.equal(validated.modules.find((m) => m.type === "job").prefix, "任务：");
  assert.equal(validated.modules.find((m) => m.type === "print").layerPrefix, "第");

  const tooLong = cloneDisplay(createDefaultDisplay());
  tooLong.modules.find((m) => m.type === "job").label = "一".repeat(17);
  assert.throws(() => validateDisplayConfig(tooLong), /最多 16 个字符/);

  const tooLongSuffix = cloneDisplay(createDefaultDisplay());
  tooLongSuffix.modules.find((m) => m.type === "job").suffix = "123456789";
  assert.throws(() => validateDisplayConfig(tooLongSuffix), /最多 8 个字符/);

  const multiline = cloneDisplay(createDefaultDisplay());
  multiline.modules.find((m) => m.type === "job").label = "第一行\n第二行";
  assert.throws(() => validateDisplayConfig(multiline), /单行/);

  const emoji = cloneDisplay(createDefaultDisplay());
  emoji.modules.find((m) => m.type === "job").label = "😀".repeat(16);
  assert.equal(validateDisplayConfig(emoji).modules.find((m) => m.type === "job").label, "😀".repeat(16));
});

test("容量校验按最小宽度拒绝超限，并指出可压缩或隐藏的模块", () => {
  const display = cloneDisplay(createDefaultDisplay());
  display.modules.find((m) => m.id === "ams:0").size = "wide";
  assert.throws(() => validateDisplayConfig(display), (error) => {
    assert.equal(error.code, "invalid-display");
    const issue = error.issues.find((item) => item.code === "capacity");
    assert.ok(issue);
    assert.equal(issue.details.required, 1687 - 512 + 1122);
    assert.equal(issue.details.available, 1990);
    assert.ok(issue.moduleIds.includes("ams:0"));
    assert.match(issue.message, /超出可用宽度/);
    assert.match(issue.message, /AMS 0/);
    return true;
  });
});

test("AMS 模块最多 64 个，重复或非规范单元 ID 被拒绝", () => {
  const display = cloneDisplay(createDefaultDisplay());
  display.modules.find((m) => m.id === "ams:0").enabled = false;
  for (let id = 1; id < MAX_AMS_MODULES; id += 1) {
    display.modules.splice(display.modules.length - 1, 0, { id: `ams:${id}`, type: "ams", unitId: String(id), enabled: false, size: "compact", showMaterial: true, showRemaining: true });
  }
  assert.equal(validateDisplayConfig(display).modules.filter((m) => m.type === "ams").length, 64);
  const tooMany = cloneDisplay(display);
  tooMany.modules.splice(tooMany.modules.length - 1, 0, { id: "ams:64", type: "ams", unitId: "64", enabled: false, size: "compact", showMaterial: true, showRemaining: true });
  assert.throws(() => validateDisplayConfig(tooMany), /最多 64 个|超过上限/);

  for (const unitId of ["-1", "1.5", "01", "", "abc"]) {
    const bad = cloneDisplay(createDefaultDisplay());
    bad.modules.push({ id: `ams:${unitId}`, type: "ams", unitId, enabled: false, size: "standard", showMaterial: true, showRemaining: true });
    assert.throws(() => validateDisplayConfig(bad), /AMS/);
  }
});

test("草稿操作保持不可变：开关、排序、档位、显示选项与受限文字", () => {
  const original = createDefaultDisplay();
  const snapshot = cloneDisplay(original);
  let draft = ops.toggleModule(original, "print");
  assert.equal(original.modules.find((m) => m.id === "print").enabled, true, "不修改输入对象");
  assert.equal(draft.modules.find((m) => m.id === "print").enabled, false);
  const beforeMove = draft.modules.map((m) => m.id);
  draft = ops.moveModule(draft, "remaining", -1);
  assert.deepEqual(draft.modules.filter((m) => m.enabled && m.type !== "fault").map((m) => m.id), ["remaining", "job", "temperature", "fans", "ams:0", "updated"]);
  assert.deepEqual(draft.modules.filter((m) => !m.enabled).map((m) => m.id), ["print"]);
  assert.notDeepEqual(beforeMove, draft.modules.map((m) => m.id));
  draft = ops.setModuleSize(draft, "ams:0", "compact");
  assert.equal(draft.modules.find((m) => m.id === "ams:0").size, "compact");
  draft = ops.setModuleOption(draft, "temperature", "showChamber", false);
  assert.equal(draft.modules.find((m) => m.id === "temperature").showChamber, false);
  const unchanged = ops.setModuleOption(draft, "temperature", "showNozzle", "no");
  assert.deepEqual(unchanged, draft);
  const wrongField = ops.setModuleOption(draft, "temperature", "showPart", false);
  assert.deepEqual(wrongField, draft);
  draft = ops.setModuleText(draft, "job", "label", "作业");
  assert.equal(draft.modules.find((m) => m.id === "job").label, "作业");
  const forbidden = ops.setModuleText(draft, "temperature", "prefix", "不允许");
  assert.equal(forbidden.modules.find((m) => m.id === "temperature").prefix, undefined);
  assert.deepEqual(original, snapshot);
});

test("AMS 草稿新增、改绑、移除以及脏状态比较", () => {
  const base = createDefaultDisplay(3);
  assert.equal(ops.isDirty(base, cloneDisplay(base)), false);
  const otherRevision = cloneDisplay(base); otherRevision.revision = 9;
  assert.equal(ops.isDirty(base, otherRevision), false);
  let draft = ops.addAmsModule(base, "1");
  const added = draft.modules.find((m) => m.id === "ams:1");
  assert.deepEqual(added, { id: "ams:1", type: "ams", unitId: "1", enabled: true, size: "standard", showMaterial: true, showRemaining: true });
  assert.ok(draft.modules.findIndex((m) => m.id === "ams:1") < draft.modules.findIndex((m) => m.id === "fault"));
  assert.throws(() => ops.addAmsModule(draft, "1"), /已添加/);
  assert.throws(() => ops.addAmsModule(draft, "-2"), /非负整数/);
  draft = ops.changeAmsUnitId(draft, "ams:1", "07");
  assert.equal(draft.modules.find((m) => m.id === "ams:7").unitId, "7");
  assert.throws(() => ops.changeAmsUnitId(draft, "ams:7", "0"), /已添加/);
  const removed = ops.removeAmsModule(draft, "ams:7");
  assert.equal(removed.modules.some((m) => m.type === "ams" && m.unitId === "7"), false);
  assert.equal(ops.isDirty(base, draft), true);
});
