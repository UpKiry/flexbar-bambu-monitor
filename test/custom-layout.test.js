const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DISPLAY_SCHEMA_VERSION, RAIL_WIDTH, MAX_AMS_MODULES,
  createDefaultDisplay, validateDisplayConfig, resolveDisplayConfig,
  allocateRail, measureRail, cloneDisplay,
} = require("../src/display/custom-layout");
const ops = require("../src/admin/client/display-draft");

test("默认模板由新模块系统生成，顺序固定并只启用 AMS 0", () => {
  const display = createDefaultDisplay();
  assert.equal(display.version, DISPLAY_SCHEMA_VERSION);
  assert.equal(display.revision, 0);
  assert.deepEqual(display.modules.map((m) => m.id), [
    "task", "activity", "layers", "progress", "remaining", "nozzle", "bed", "fans", "ams:0", "updated", "fault",
  ]);
  assert.equal(display.modules.filter((m) => m.type === "ams").length, 1);
  assert.equal(display.modules.find((m) => m.type === "fault").enabled, true);
  for (const module of display.modules) {
    if (module.type === "fault") continue;
    assert.equal(module.enabled, true);
    assert.equal(module.size, "standard");
  }
  const validated = validateDisplayConfig(display);
  assert.deepEqual(validated, display);
});

test("默认模板装入 2170 × 60 轨道，固定系统栏 180px 与可用宽度吻合", () => {
  const display = createDefaultDisplay();
  const measured = measureRail(display);
  assert.equal(measured.available, RAIL_WIDTH);
  assert.ok(measured.required <= measured.available, `默认模板最小宽度 ${measured.required} 应可装入 ${measured.available}`);
  const allocated = allocateRail(display);
  assert.ok(allocated.every((item) => item.width >= measured.items.find((m) => m.id === item.id).min));
  assert.equal(allocated.at(-1).x + allocated.at(-1).width, RAIL_WIDTH + 180);
  assert.equal(allocated[0].x, 180);
});

test("隐藏全部可选模块仍是合法布局并分配为空轨道", () => {
  const display = createDefaultDisplay();
  display.modules.forEach((mod) => { if (mod.type !== "fault") mod.enabled = false; });
  const validated = validateDisplayConfig(display);
  assert.deepEqual(allocateRail(validated), []);
  assert.equal(measureRail(validated).required, 0);
});

test("运行时遇到缺失配置用默认，遇到非法或未来版本整体回退默认并标记 invalid", () => {
  const missing = resolveDisplayConfig(undefined);
  assert.equal(missing.source, "default");
  assert.equal(missing.invalid, false);
  assert.equal(missing.config.revision, 0);
  for (const bad of [42, {}, { version: 99, revision: 3, modules: [] }, { ...createDefaultDisplay(2), modules: "bad" }]) {
    const resolved = resolveDisplayConfig(bad);
    assert.equal(resolved.source, "default");
    assert.equal(resolved.invalid, true);
    assert.deepEqual(resolved.config, createDefaultDisplay(0));
  }
});

test("校验拒绝未知模块、重复 AMS、非法档位与不支持的字段", () => {
  for (const mutate of [
    (d) => { d.modules[0].type = "weather"; },
    (d) => { d.modules.push({ id: "ams:0", type: "ams", unitId: "0", enabled: true, size: "standard" }); },
    (d) => { d.modules[0].size = "huge"; },
    (d) => { d.modules[1].label = "改状态"; },
    (d) => { d.modules[0].extra = true; },
    (d) => { d.modules.pop(); },
    (d) => { d.version = 2; },
  ]) {
    const display = cloneDisplay(createDefaultDisplay());
    mutate(display);
    assert.throws(() => validateDisplayConfig(display), (error) => {
      assert.equal(error.name, "DisplayConfigError");
      assert.ok(Array.isArray(error.issues) && error.issues.length > 0);
      return true;
    });
  }
});

test("文字只允许单行纯文本，按 Unicode 字符限制长度并规范化首尾空白", () => {
  const display = cloneDisplay(createDefaultDisplay());
  const nozzle = display.modules.find((m) => m.type === "nozzle");
  nozzle.label = "  喷头 / 目标  ";
  const task = display.modules.find((m) => m.type === "task");
  task.prefix = "任务：";
  task.suffix = "完成";
  const validated = validateDisplayConfig(display);
  assert.equal(validated.modules.find((m) => m.type === "nozzle").label, "喷头 / 目标");
  assert.equal(validated.modules.find((m) => m.type === "task").prefix, "任务：");

  const tooLong = cloneDisplay(createDefaultDisplay());
  tooLong.modules.find((m) => m.type === "task").label = "一".repeat(17);
  assert.throws(() => validateDisplayConfig(tooLong), /最多 16 个字符/);

  const tooLongSuffix = cloneDisplay(createDefaultDisplay());
  tooLongSuffix.modules.find((m) => m.type === "task").suffix = "123456789";
  assert.throws(() => validateDisplayConfig(tooLongSuffix), /最多 8 个字符/);

  const multiline = cloneDisplay(createDefaultDisplay());
  multiline.modules.find((m) => m.type === "task").label = "第一行\n第二行";
  assert.throws(() => validateDisplayConfig(multiline), /单行/);

  const emoji = cloneDisplay(createDefaultDisplay());
  emoji.modules.find((m) => m.type === "task").label = "😀".repeat(16);
  assert.equal(validateDisplayConfig(emoji).modules.find((m) => m.type === "task").label, "😀".repeat(16));
});

test("容量校验按最小宽度拒绝超限，并指出可压缩或隐藏的模块", () => {
  const display = cloneDisplay(createDefaultDisplay());
  display.modules.find((m) => m.id === "ams:0").size = "wide";
  assert.throws(() => validateDisplayConfig(display), (error) => {
    assert.equal(error.code, "invalid-display");
    const issue = error.issues.find((item) => item.code === "capacity");
    assert.ok(issue);
    assert.ok(issue.details.required > issue.details.available);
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
    display.modules.splice(display.modules.length - 1, 0, { id: `ams:${id}`, type: "ams", unitId: String(id), enabled: false, size: "compact" });
  }
  assert.equal(validateDisplayConfig(display).modules.filter((m) => m.type === "ams").length, 64);
  const tooMany = cloneDisplay(display);
  tooMany.modules.splice(tooMany.modules.length - 1, 0, { id: "ams:64", type: "ams", unitId: "64", enabled: false, size: "compact" });
  assert.throws(() => validateDisplayConfig(tooMany), /最多 64 个|超过上限/);

  for (const unitId of ["-1", "1.5", "01", "", "abc"]) {
    const bad = cloneDisplay(createDefaultDisplay());
    bad.modules.push({ id: `ams:${unitId}`, type: "ams", unitId, enabled: false, size: "standard" });
    assert.throws(() => validateDisplayConfig(bad), /AMS/);
  }
});

test("草稿操作保持不可变：开关、排序、档位与受限文字", () => {
  const original = createDefaultDisplay();
  const snapshot = cloneDisplay(original);
  let draft = ops.toggleModule(original, "progress");
  assert.equal(original.modules.find((m) => m.id === "progress").enabled, true, "不修改输入对象");
  assert.equal(draft.modules.find((m) => m.id === "progress").enabled, false);
  const beforeMove = draft.modules.map((m) => m.id);
  draft = ops.moveModule(draft, "remaining", -1);
  const enabledRail = draft.modules.filter((m) => m.enabled && m.type !== "fault").map((m) => m.id);
  assert.deepEqual(enabledRail, ["task", "activity", "remaining", "layers", "nozzle", "bed", "fans", "ams:0", "updated"]);
  assert.deepEqual(draft.modules.filter((m) => !m.enabled).map((m) => m.id), ["progress"]);
  assert.notDeepEqual(beforeMove, draft.modules.map((m) => m.id));
  draft = ops.setModuleSize(draft, "ams:0", "compact");
  assert.equal(draft.modules.find((m) => m.id === "ams:0").size, "compact");
  draft = ops.setModuleText(draft, "task", "label", "作业");
  assert.equal(draft.modules.find((m) => m.id === "task").label, "作业");
  draft = ops.setModuleText(draft, "activity", "prefix", "不允许");
  assert.equal(draft.modules.find((m) => m.id === "activity").prefix, undefined);
  assert.deepEqual(original, snapshot);
});

test("AMS 草稿新增、改绑、移除以及脏状态比较", () => {
  const base = createDefaultDisplay(3);
  assert.equal(ops.isDirty(base, cloneDisplay(base)), false);
  const otherRevision = cloneDisplay(base); otherRevision.revision = 9;
  assert.equal(ops.isDirty(base, otherRevision), false);
  let draft = ops.addAmsModule(base, "1");
  const added = draft.modules.find((m) => m.id === "ams:1");
  assert.deepEqual(added, { id: "ams:1", type: "ams", unitId: "1", enabled: true, size: "standard" });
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
