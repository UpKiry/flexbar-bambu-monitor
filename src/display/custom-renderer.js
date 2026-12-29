/**
 * 自定义 Flexbar 显示渲染：纯 Canvas 2D，不访问宿主、不读取协议。
 *
 * 布局只消费自定义布局配置与 dashboard-model 产出的逐字段 UI 模型。
 * 所有模块共用固定系统栏；正常内容按模块轨道分配，故障详情按需接管。
 */
const { FONT_FAMILY } = require("./fonts");
const {
  DISPLAY_WIDTH, DISPLAY_HEIGHT, SYSTEM_WIDTH, RAIL_WIDTH,
  allocateRail, resolveDisplayConfig,
} = require("./custom-layout");

const COLORS = {
  // Catppuccin Mocha：Base/Mantle 分层、Text 主读数、Mauve 主强调与柔和语义色。
  background: "#1e1e2e", foreground: "#cdd6f4", secondary: "#a6adc8",
  divider: "#313244", accent: "#cba6f7", green: "#a6e3a1", amber: "#f9e2af",
  red: "#f38ba8", stale: "#9399b2", alertBackground: "#3e2937",
};

function textOf(value, fallback = "—") {
  const text = value && typeof value === "object" ? value.text : value;
  return typeof text === "string" && text.trim() ? text : fallback;
}

function asReading(value) {
  return { text: textOf(value), stale: value?.stale === true };
}

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function legacyUi(model) {
  if (model?.ui) return model.ui;
  // 兼容旧字符串模型；运行时路径始终有 ui。
  const reading = (text) => {
    const value = textOf(text);
    return { text: value.replace(/（旧）|\(旧\)/g, ""), stale: /（旧）|\(旧\)/.test(value) };
  };
  const temperature = (value) => {
    const [current, target] = textOf(value).split(/\s*\/\s*/);
    return { current: reading(current), target: reading(target) };
  };
  const [layer, totalLayer] = textOf(model?.layers).split(/\s*\/\s*/);
  const precondition = /登录|选择.*打印机|选择.*设备|未选择|未绑定/.test(textOf(model?.connection, ""));
  return {
    connection: model?.connection, title: precondition ? model?.connection : model?.printerName,
    precondition, tone: "muted", activity: reading(model?.activity), task: reading(model?.task),
    progress: { ...reading(model?.progress), value: null }, remaining: reading(model?.remaining),
    layer: reading(layer), totalLayer: reading(totalLayer),
    nozzle: temperature(model?.nozzle), bed: temperature(model?.bed),
    fans: [], slots: [], amsUnits: [], amsLabel: "AMS", updated: reading(model?.updated),
    fault: reading(model?.faults), faultHasRaw: Boolean(model?.faults && model.faults !== "—"),
    faultActive: false, urgent: false, feedback: null,
  };
}

function renderCustomDashboard(canvas, model, rawDisplay, { width = DISPLAY_WIDTH } = {}) {
  if (!Number.isFinite(width) || width <= 0) throw new TypeError("width 必须为正数");
  const ctx = canvas?.getContext?.("2d");
  if (!ctx) throw new TypeError("需要 Canvas 2D context");
  const ui = model?.ui || legacyUi(model);
  const { config: display } = resolveDisplayConfig(rawDisplay);
  const allocated = allocateRail(display);
  const modules = new Map(display.modules.map((item) => [item.id, item]));
  const accent = ({
    critical: COLORS.red, warning: COLORS.amber, muted: COLORS.stale,
    normal: COLORS.green, positive: COLORS.green,
  }[ui.tone] || COLORS.green);

  ctx.save();
  try {
    ctx.scale(width / DISPLAY_WIDTH, 1);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.globalAlpha = 1;
    const rect = (x, y, w, h, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    };
    const setFont = (size, weight) => { ctx.font = `${weight} ${size}px "${FONT_FAMILY}", sans-serif`; };
    const measure = (value, size, weight = 500) => {
      setFont(size, weight);
      return ctx.measureText(String(value)).width;
    };
    // 用实际字宽裁切，fillText 永远不传 maxWidth，避免 Canvas 水平压缩文字。
    function text(value, x, y, size, color, maxWidth, weight = 500) {
      setFont(size, weight);
      ctx.fillStyle = color;
      let output = textOf(value);
      if (Number.isFinite(maxWidth) && ctx.measureText(output).width > maxWidth) {
        const chars = Array.from(output);
        if (ctx.measureText("…").width > maxWidth) return 0;
        let low = 0;
        let high = chars.length;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (ctx.measureText(`${chars.slice(0, middle).join("")}…`).width <= maxWidth) low = middle;
          else high = middle - 1;
        }
        output = `${chars.slice(0, low).join("")}…`;
      }
      ctx.fillText(output, x, y);
      return ctx.measureText(output).width;
    }
    function reading(value, x, y, size, maxWidth, color = COLORS.foreground, decor = null) {
      const item = asReading(value);
      const stale = item.stale && item.text !== "—";
      const badgeWidth = stale ? 17 : 0;
      const prefix = decor && item.text !== "—" ? trimmed(decor.prefix) : "";
      const suffix = decor && item.text !== "—" ? trimmed(decor.suffix) : "";
      const decorated = item.text === "—" ? item.text : `${prefix}${item.text}${suffix}`;
      const measured = text(decorated, x, y, size, stale ? COLORS.stale : color, Math.max(0, maxWidth - badgeWidth));
      if (stale) text("旧", x + measured + 4, y, 10, COLORS.amber, 13, 400);
      return measured + badgeWidth;
    }
    const label = (value, x, y, maxWidth) => text(value, x, y, 12, COLORS.secondary, maxWidth, 400);
    const divider = (x) => rect(x, 13, 1, 34, COLORS.divider);
    function dot(x, y, color) {
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }

    rect(0, 0, DISPLAY_WIDTH, DISPLAY_HEIGHT, COLORS.background);

    // ---------- 固定系统栏：身份与连接状态永远可见 ----------
    const printerName = ui.precondition ? textOf(model?.printerName, "打印机")
      : textOf(ui.title, textOf(model?.printerName, "打印机"));
    text(printerName, 22, 18, 21, COLORS.foreground, 145, 600);
    dot(25, 43, accent);
    reading(ui.connection, 36, 43, 12, 131, COLORS.secondary);
    divider(SYSTEM_WIDTH);

    const needsSetup = ui.precondition === true || (!model?.ui &&
      /登录|选择.*打印机|选择.*设备|未选择|未绑定/.test(textOf(ui.connection, "")));
    if (needsSetup) {
      reading(ui.title || ui.connection, 210, 24, 25, 1200, accent);
      reading(ui.subtitle, 210, 46, 14, 1650, COLORS.secondary);
      return;
    }

    const faultEnabled = modules.get("fault")?.enabled === true;
    const feedback = ui.feedback && trimmed(ui.feedback.text) ? ui.feedback : null;

    function drawFeedback() {
      if (!feedback) return;
      const color = feedback.level === "error" ? COLORS.red
        : feedback.level === "warning" ? COLORS.amber : COLORS.green;
      rect(195, 4, 285, 21, COLORS.divider);
      text(feedback.text, 202, 14, 13, color, 271);
    }

    function drawCompactWarning() {
      const labelText = ui.faultHasRaw && ui.faultActive ? "设备报告故障" : "打印异常";
      const width = Math.min(220, Math.max(132, measure(labelText, 13, 600) + 30));
      rect(194, 16, width, 28, COLORS.alertBackground);
      rect(194, 16, 3, 28, COLORS.red);
      text(labelText, 208, 30, 13, COLORS.red, width - 18, 600);
    }

    function drawFaultPanel() {
      const historical = ui.fault?.stale === true;
      const faultColor = historical ? (ui.tone === "warning" ? COLORS.amber : COLORS.stale) : COLORS.red;
      const x = 194; const y = 5; const w = DISPLAY_WIDTH - x - 10; const h = 50;
      rect(x, y, w, h, historical ? COLORS.divider : COLORS.alertBackground);
      rect(x, y, 3, h, faultColor);
      const heading = historical ? "历史故障 · 原始信息"
        : ui.faultHasRaw ? "设备报告故障 · 原始信息" : "设备报告打印失败";
      text(heading, x + 17, y + 11, 12, faultColor, w - 34, 600);
      reading(ui.fault, x + 17, y + 34, 20, w - 34, faultColor);
    }

    // ---------- 可选模块渲染 ----------
    function drawTask(x, w, mod) {
      const inner = x + 12;
      label(trimmed(mod.label) || "当前任务", inner, 15, w - 24);
      reading(ui.task, inner, 39, 18, w - 24, COLORS.foreground, { prefix: mod.prefix, suffix: mod.suffix });
    }

    function drawActivity(x, w) {
      reading(ui.activity, x + 12, 31, 18, w - 24, accent);
    }

    function drawLayers(x, w, mod) {
      const inner = x + 12;
      const right = x + w - 10;
      const compact = mod.size === "compact";
      const prefix = trimmed(mod.prefix);
      const suffix = trimmed(mod.suffix);
      const curSize = compact ? 16 : 18;
      const slashSize = compact ? 12 : 13;
      const unitSize = compact ? 11 : 12;
      const current = asReading(ui.layer);
      const total = asReading(ui.totalLayer);
      const curStale = current.stale && current.text !== "—";
      const totalStale = total.stale && total.text !== "—";
      const curBadge = curStale ? 17 : 0;
      const totalBadge = totalStale ? 17 : 0;
      const curNatural = Math.min(right - inner, measure(current.text, curSize) + curBadge);
      const slashW = measure("/", slashSize) + 6;
      const totalNatural = Math.min(right - inner, measure(total.text, curSize) + totalBadge);
      const unitW = measure("层", unitSize) + 4;
      const native = curNatural + slashW + totalNatural + unitW;
      const content = right - inner;
      const extra = Math.max(0, content - native);
      let preBudget = 0; let sufBudget = 0;
      if (prefix || suffix) {
        preBudget = Math.floor(extra * (prefix ? (suffix ? 0.5 : 1) : 0));
        sufBudget = Math.floor(extra * (suffix ? (prefix ? 0.5 : 1) : 0));
      }
      let cursor = inner;
      if (preBudget > 0) {
        const used = text(prefix, cursor, 33, 12, COLORS.secondary, preBudget, 400);
        if (used > 0) cursor += used + 3;
      }
      const remainingAfterDecor = right - cursor - (sufBudget > 0 ? sufBudget + 3 : 0);
      const curMax = Math.max(0, Math.min(curNatural + extra, remainingAfterDecor - slashW - totalNatural - unitW));
      let used = reading(ui.layer, cursor, 33, curSize, curMax, COLORS.foreground);
      cursor += used;
      cursor += text("/", cursor + 2, 33, slashSize, COLORS.secondary, slashW - 2, 400);
      cursor += 3;
      const totalMax = Math.max(0, Math.min(totalNatural + extra, remainingAfterDecor - (cursor - inner) - unitW));
      used = reading(ui.totalLayer, cursor, 33, curSize, totalMax, COLORS.foreground);
      cursor += used + 2;
      cursor += text("层", cursor, 33, unitSize, COLORS.secondary, unitW - 2, 400);
      if (sufBudget > 0) text(suffix, Math.min(cursor + 3, right - sufBudget), 33, 12, COLORS.secondary, sufBudget, 400);
    }

    function drawProgress(x, w, mod) {
      const inner = x + 12;
      const content = w - 24;
      const progress = asReading(ui.progress);
      const numericText = progress.text === "—" ? "—"
        : progress.text.endsWith("%") ? progress.text.slice(0, -1).trim() : progress.text;
      const color = progress.stale ? COLORS.stale : COLORS.accent;
      const prefix = numericText === "—" ? "" : trimmed(mod.prefix);
      const suffix = numericText === "—" ? "" : trimmed(mod.suffix);
      const maxDecor = Math.floor(content * 0.25);
      const preBudget = prefix ? Math.min(measure(prefix, 13), maxDecor) : 0;
      const sufBudget = suffix ? Math.min(measure(suffix, 13), maxDecor) : 0;
      const badgeWidth = progress.stale && numericText !== "—" ? 17 : 0;
      const pctWidth = numericText === "—" ? 0 : measure("%", 17) + 3;
      let cursor = inner;
      if (preBudget > 0) {
        const used = text(prefix, cursor, 32, 13, COLORS.secondary, preBudget);
        if (used > 0) cursor += used + 4;
      }
      const suffixReserve = sufBudget > 0 ? sufBudget + 4 : 0;
      const numericArea = Math.max(0, content - (cursor - inner) - pctWidth - suffixReserve - badgeWidth);
      const measured = text(numericText, cursor, 27, 40,
        progress.stale ? COLORS.stale : COLORS.accent, numericArea, 600);
      cursor += measured;
      if (numericText !== "—") {
        cursor += text("%", cursor + 2, 33, 17, COLORS.secondary, pctWidth - 2);
        if (progress.stale) cursor += text("旧", cursor + 4, 33, 10, COLORS.amber, 13, 400) + 4;
      }
      if (sufBudget > 0) text(suffix, Math.min(cursor + 4, inner + content - sufBudget), 32, 13, COLORS.secondary, sufBudget);
      rect(inner, 52, content, 2, COLORS.divider);
      const value = ui.progress?.value;
      if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100) {
        rect(inner, 52, content * value / 100, 2, progress.stale ? COLORS.stale : COLORS.accent);
      }
    }

    function drawRemaining(x, w, mod) {
      const inner = x + 12;
      label(trimmed(mod.label) || "预计剩余", inner, 15, w - 24);
      reading(ui.remaining, inner, 39, 26, w - 24, COLORS.foreground, { prefix: mod.prefix, suffix: mod.suffix });
    }

    function drawTemperature(x, w, title, sensor) {
      const inner = x + 12;
      const right = x + w - 10;
      const content = right - inner;
      label(title, inner, 15, content);
      const current = asReading(sensor?.current);
      const target = asReading(sensor?.target);
      const curMax = Math.min(70, Math.max(28, Math.floor(content * 0.42)));
      let cursor = inner;
      cursor += reading(current, cursor, 38, 25, curMax, COLORS.foreground);
      cursor += 4;
      cursor += text("/", cursor, 38, 14, COLORS.secondary, 9);
      cursor += 5;
      const targetMax = Math.max(0, right - cursor);
      const used = reading(target, cursor, 39, 16, targetMax, COLORS.foreground);
      if (target.text !== "—") text("°", cursor + used + 1, 37, 14, COLORS.secondary, 10);
    }

    function drawFans(x, w) {
      const inner = x + 12;
      const content = w - 24;
      const fans = Array.isArray(ui.fans) ? ui.fans.slice(0, 4) : [];
      if (!fans.length) {
        label("风扇", inner, 15, content);
        reading(null, inner, 39, 20, content);
        return;
      }
      if (fans.length <= 2) {
        const step = Math.floor(content / fans.length);
        fans.forEach((fan, index) => {
          const fx = inner + index * step;
          label(textOf(fan?.label, "风扇"), fx, 15, step - 6);
          reading(fan?.value, fx, 39, 20, step - 6);
        });
        return;
      }
      const step = Math.floor(content / 2);
      fans.forEach((fan, index) => {
        const fx = inner + (index % 2) * step;
        const fy = index < 2 ? 19 : 42;
        text(textOf(fan?.label, "风扇"), fx, fy, 11, COLORS.secondary, 36, 400);
        reading(fan?.value, fx + 35, fy, 13, Math.max(0, step - 37));
      });
    }

    function drawUpdated(x, w, mod) {
      const inner = x + 12;
      label(trimmed(mod.label) || "最近设备上报", inner, 15, w - 24);
      reading(ui.updated, inner, 34, 17, w - 24, COLORS.secondary, { prefix: mod.prefix, suffix: mod.suffix });
      reading(ui.fault, inner, 53, 10, w - 24, ui.faultActive ? COLORS.red : COLORS.secondary);
    }

    function drawAms(x, w, mod) {
      const inner = x + 12;
      const unit = Array.isArray(ui.amsUnits) ? ui.amsUnits.find((item) => item.id === mod.unitId) : null;
      const limit = mod.size === "compact" ? 2 : mod.size === "wide" ? 9 : 4;
      const slots = unit && Array.isArray(unit.slots) ? unit.slots : [];
      const visible = slots.slice(0, limit);
      const extra = slots.length - visible.length;
      const heading = unit ? `${unit.label} · ${unit.id}` : `AMS · ${mod.unitId}`;
      const headingMax = w - 24 - (extra > 0 ? 84 : 0);
      label(heading, inner, 14, headingMax);
      if (extra > 0) text(`+${extra} 槽`, x + w - 94, 14, 11, COLORS.secondary, 76);
      if (!unit) {
        text("暂无数据", inner, 39, 17, COLORS.secondary, w - 24);
        return;
      }
      if (!slots.length) {
        text("暂无槽位数据", inner, 39, 17, COLORS.secondary, w - 24);
        return;
      }
      visible.forEach((slot, index) => {
        if (!slot || typeof slot !== "object") return;
        const sx = inner + index * 122;
        const exists = asReading(slot.exists);
        const color = asReading(slot.color);
        const empty = exists.text === "空";
        if (empty) {
          // 已知空槽只显示「空槽」；不展示旧颜色、旧材质或余量。旧空槽证据仍带旧标记。
          rect(sx, 28, 5, 22, COLORS.divider);
          text(`${textOf(slot.unitId, "?")}:${textOf(slot.id, "?")}`, sx + 12, 28, 10, COLORS.secondary, 100, 400);
          reading({ text: "空槽", stale: exists.stale }, sx + 12, 47, 15, 104, COLORS.foreground);
          return;
        }
        const validColor = /^#[0-9a-f]{6}$/i.test(color.text);
        const swatch = validColor ? color.text : COLORS.secondary;
        ctx.globalAlpha = color.stale || exists.stale ? 0.5 : 1;
        rect(sx, 28, 5, 22, swatch);
        ctx.globalAlpha = 1;
        if (color.stale && validColor) text("旧", sx - 1, 55, 8, COLORS.amber, 10);
        text(`${textOf(slot.unitId, "?")}:${textOf(slot.id, "?")}`, sx + 12, 28, 10, COLORS.secondary, 53, 400);
        reading(exists.text === "—" ? { ...exists, text: "未知" } : exists, sx + 68, 28, 10, 46, COLORS.secondary);
        const remaining = asReading(slot.remaining);
        const hasRemaining = remaining.text !== "—";
        reading(slot.material, sx + 12, 47, 14, hasRemaining ? 54 : 102, COLORS.foreground);
        if (hasRemaining) reading(remaining, sx + 68, 47, 12, 46, COLORS.foreground);
      });
    }

    function drawModule(item) {
      const mod = modules.get(item.id);
      if (!mod) return;
      const x = item.x; const w = item.width;
      if (x > SYSTEM_WIDTH) divider(x);
      ctx.save();
      try {
        if (typeof ctx.rect === "function" && typeof ctx.clip === "function") {
          ctx.beginPath();
          ctx.rect(x, 0, w, DISPLAY_HEIGHT);
          ctx.clip();
        }
        switch (item.type) {
          case "task": drawTask(x, w, mod); break;
          case "activity": drawActivity(x, w); break;
          case "layers": drawLayers(x, w, mod); break;
          case "progress": drawProgress(x, w, mod); break;
          case "remaining": drawRemaining(x, w, mod); break;
          case "nozzle": drawTemperature(x, w, trimmed(mod.label) || "喷嘴 / 目标", ui.nozzle); break;
          case "bed": drawTemperature(x, w, trimmed(mod.label) || "热床 / 目标", ui.bed); break;
          case "fans": drawFans(x, w); break;
          case "ams": drawAms(x, w, mod); break;
          case "updated": drawUpdated(x, w, mod); break;
          default: break;
        }
      } finally {
        ctx.restore();
      }
    }

    if (ui.urgent && faultEnabled) {
      drawFaultPanel();
    } else {
      for (const item of allocated) drawModule(item);
      if (ui.faultActive && !faultEnabled && !feedback) drawCompactWarning();
    }
    drawFeedback();
  } finally {
    ctx.restore();
  }
}

module.exports = { renderCustomDashboard, COLORS, RAIL_WIDTH };
