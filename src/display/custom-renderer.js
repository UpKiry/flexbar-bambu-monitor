/**
 * 自定义 Flexbar 显示渲染：纯 Canvas 2D，不访问宿主、不读取协议。
 *
 * 布局只消费自定义布局配置与 dashboard-model 产出的逐字段 UI 模型。
 * v2 复合模块共享一个宽度，按各自的显示选项与设备能力自动选择内容。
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

// 耗材颜色只由槽位底部色条表达；若上游材质串附带颜色后缀，绘制时只保留基础材质名。
const MATERIAL_COLOR_SUFFIX = /(?:\s+|[-_])(?:红|橙|橘|黄|绿|青|蓝|紫|粉|黑|白|灰|棕|褐|银|金|米|咖啡|透明)(?:色)?\s*$|(?:\s+|[-_])(?:red|orange|yellow|green|cyan|blue|purple|pink|black|white|gr[ae]y|brown|silver|gold|clear|transparent)\s*$/iu;

function materialName(value) {
  const raw = textOf(value);
  const base = raw.replace(MATERIAL_COLOR_SUFFIX, "").trim();
  return base || raw;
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
    return { supported: true, current: reading(current), target: reading(target) };
  };
  const [layer, totalLayer] = textOf(model?.layers).split(/\s*\/\s*/);
  const precondition = /登录|选择.*打印机|选择.*设备|未选择|未绑定/.test(textOf(model?.connection, ""));
  return {
    connection: model?.connection, title: precondition ? model?.connection : model?.printerName,
    precondition, tone: "muted", activity: reading(model?.activity), task: reading(model?.task),
    progress: { ...reading(model?.progress), value: null }, remaining: reading(model?.remaining),
    eta: { text: "—", stale: false },
    layer: reading(layer), totalLayer: reading(totalLayer),
    nozzle: temperature(model?.nozzle), bed: temperature(model?.bed),
    chamber: { supported: false, current: reading("—"), target: reading("—") },
    fans: [], slots: [], amsUnits: [], amsLabel: "AMS", updated: reading(model?.updated),
    updatedShort: reading(model?.updated), fault: reading(model?.faults),
    faultHasRaw: Boolean(model?.faults && model.faults !== "—"), faultActive: false, urgent: false, feedback: null,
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
      if (stale) text("旧", x + measured + 4, y, Math.min(10, Math.max(8, size * 0.52)), COLORS.amber, 13, 400);
      return measured + badgeWidth;
    }
    function readingNatural(value, size) {
      const item = asReading(value);
      const stale = item.stale && item.text !== "—";
      return measure(item.text, size) + (stale ? 17 : 0);
    }
    const label = (value, x, y, maxWidth, size = 12) => text(value, x, y, size, COLORS.secondary, maxWidth, 400);
    const divider = (x) => rect(x, 13, 1, 34, COLORS.divider);
    function dot(x, y, color) {
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }

    rect(0, 0, DISPLAY_WIDTH, DISPLAY_HEIGHT, COLORS.background);

    // ---------- 固定系统栏：身份与连接状态永远可见，不绘制左侧装饰竖条 ----------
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

    const faultModule = modules.get("fault");
    const faultEnabled = faultModule?.enabled === true;
    const feedback = ui.feedback && trimmed(ui.feedback.text) ? ui.feedback : null;
    const historicalFault = ui.fault?.stale === true;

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
      const faultColor = historicalFault ? (ui.tone === "warning" ? COLORS.amber : COLORS.stale) : COLORS.red;
      const x = 194; const y = 5; const w = DISPLAY_WIDTH - x - 10; const h = 50;
      rect(x, y, w, h, historicalFault ? COLORS.divider : COLORS.alertBackground);
      rect(x, y, 3, h, faultColor);
      const heading = historicalFault ? "历史故障 · 原始信息"
        : ui.faultHasRaw ? "设备报告故障 · 原始信息" : "设备报告打印失败";
      text(heading, x + 17, y + 11, 12, faultColor, w - 34, 600);
      reading(ui.fault, x + 17, y + 34, 20, w - 34, faultColor);
    }

    // ---------- 可选模块渲染 ----------

    /** 任务 + 打印状态：状态占标题行并保持语义色，任务名仍是主读数。 */
    function drawJob(x, w, mod) {
      const inner = x + 12;
      const right = x + w - 10;
      const content = Math.max(0, right - inner);
      const showTask = mod.showTask !== false;
      const showStatus = mod.showStatus !== false;
      const labelText = trimmed(mod.label) || "当前任务";
      if (showTask && showStatus) {
        const status = asReading(ui.activity);
        const labelMax = Math.min(Math.floor(content * 0.45), Math.max(0, content - readingNatural(status, 12) - 6));
        const used = labelText ? text(labelText, inner, 15, 12, COLORS.secondary, labelMax, 400) : 0;
        const cursor = inner + used + (used > 0 ? 6 : 0);
        reading(status, cursor, 15, 12, Math.max(0, right - cursor), accent);
        reading(ui.task, inner, 39, 18, content, COLORS.foreground, { prefix: mod.prefix, suffix: mod.suffix });
        return;
      }
      if (showStatus) {
        const custom = trimmed(mod.label);
        if (custom) label(custom, inner, 15, content);
        reading(ui.activity, inner, custom ? 39 : 32, 23, content, accent);
        return;
      }
      label(labelText, inner, 15, content);
      reading(ui.task, inner, 39, 18, content, COLORS.foreground, { prefix: mod.prefix, suffix: mod.suffix });
    }

    function drawLayersInline(startX, areaWidth, mod) {
      const inner = startX;
      const right = startX + Math.max(0, areaWidth);
      const content = Math.max(0, right - inner);
      if (content <= 0) return;
      const compact = mod.size === "compact";
      const wide = mod.size === "wide";
      const prefix = trimmed(mod.layerPrefix);
      const suffix = trimmed(mod.layerSuffix);
      const curSize = compact ? 16 : wide ? 20 : 18;
      const slashSize = compact ? 12 : 13;
      const unitSize = compact ? 11 : 12;
      const current = asReading(ui.layer);
      const total = asReading(ui.totalLayer);
      const curStale = current.stale && current.text !== "—";
      const totalStale = total.stale && total.text !== "—";
      const curNatural = Math.min(content, measure(current.text, curSize) + (curStale ? 17 : 0));
      const slashW = measure("/", slashSize) + 6;
      const totalNatural = Math.min(content, measure(total.text, curSize) + (totalStale ? 17 : 0));
      const unitW = measure("层", unitSize) + 4;
      const native = curNatural + slashW + totalNatural + unitW;
      const extra = Math.max(0, content - native);
      let preBudget = 0; let sufBudget = 0;
      if (prefix || suffix) {
        preBudget = Math.floor(extra * (prefix ? (suffix ? 0.5 : 1) : 0));
        sufBudget = Math.floor(extra * (suffix ? (prefix ? 0.5 : 1) : 0));
      }
      let cursor = inner;
      const decorSize = compact ? 11 : 12;
      if (preBudget > 0) {
        const used = text(prefix, cursor, 32, decorSize, COLORS.secondary, preBudget, 400);
        if (used > 0) cursor += used + 3;
      }
      const remainingAfterDecor = right - cursor - (sufBudget > 0 ? sufBudget + 3 : 0);
      const curMax = Math.max(0, Math.min(curNatural + extra, remainingAfterDecor - slashW - totalNatural - unitW));
      cursor += reading(ui.layer, cursor, 33, curSize, curMax, COLORS.foreground);
      cursor += text("/", cursor + 2, 33, slashSize, COLORS.secondary, slashW - 2, 400);
      cursor += 3;
      const totalMax = Math.max(0, Math.min(totalNatural + extra, remainingAfterDecor - (cursor - inner) - unitW));
      const used = reading(ui.totalLayer, cursor, 33, curSize, totalMax, COLORS.foreground);
      cursor += used + 2;
      cursor += text("层", cursor, 33, unitSize, COLORS.secondary, unitW - 2, 400);
      if (sufBudget > 0) text(suffix, Math.min(cursor + 3, right - sufBudget), 33, decorSize, COLORS.secondary, sufBudget, 400);
    }

    function drawProgressValue(startX, areaWidth, mod, { large = false, barVisible = true } = {}) {
      const x = startX;
      const content = Math.max(0, areaWidth);
      if (content <= 0) return;
      const progress = asReading(ui.progress);
      const numericText = progress.text === "—" ? "—"
        : progress.text.endsWith("%") ? progress.text.slice(0, -1).trim() : progress.text;
      const color = progress.stale ? COLORS.stale : COLORS.accent;
      const prefix = numericText === "—" ? "" : trimmed(mod.progressPrefix);
      const suffix = numericText === "—" ? "" : trimmed(mod.progressSuffix);
      const wide = mod.size === "wide";
      const compact = mod.size === "compact";
      const numericSize = large ? 40 : wide ? 32 : compact ? 26 : 30;
      const pctSize = large ? 17 : wide ? 17 : compact ? 13 : 15;
      const prefixSize = large ? 13 : 12;
      const maxDecor = Math.floor(content * 0.25);
      const preBudget = prefix ? Math.min(measure(prefix, prefixSize), maxDecor) : 0;
      const sufBudget = suffix ? Math.min(measure(suffix, prefixSize), maxDecor) : 0;
      const badgeWidth = progress.stale && numericText !== "—" ? 17 : 0;
      const pctWidth = numericText === "—" ? 0 : measure("%", pctSize) + 3;
      let cursor = x;
      const numericY = large ? (barVisible ? 27 : 34) : (compact ? 31 : 29);
      const pctY = large ? (barVisible ? 33 : 39) : 32;
      const decorY = large ? (barVisible ? 33 : 38) : 32;
      if (preBudget > 0) {
        const used = text(prefix, cursor, decorY, prefixSize, COLORS.secondary, preBudget, 400);
        if (used > 0) cursor += used + 3;
      }
      const suffixReserve = sufBudget > 0 ? sufBudget + 3 : 0;
      const numericArea = Math.max(0, content - (cursor - x) - pctWidth - suffixReserve - badgeWidth);
      cursor += text(numericText, cursor, numericY, numericSize, color, numericArea, 600);
      if (numericText !== "—") {
        cursor += text("%", cursor + 2, pctY, pctSize, COLORS.secondary, pctWidth - 2);
        if (progress.stale) cursor += text("旧", cursor + 3, pctY, large ? 10 : 9, COLORS.amber, 13, 400) + 3;
      }
      if (sufBudget > 0) text(suffix, Math.min(cursor + 3, x + content - sufBudget), decorY, prefixSize, COLORS.secondary, sufBudget, 400);
    }

    function drawProgressBar(inner, content, value) {
      const progress = asReading(ui.progress);
      rect(inner, 52, content, 2, COLORS.divider);
      if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100) {
        rect(inner, 52, content * value / 100, 2, progress.stale ? COLORS.stale : COLORS.accent);
      }
    }

    /** 层数 + 进度共用一个轨道模块与进度条；两个数字都可在设置中保留或隐藏。 */
    function drawPrint(x, w, mod) {
      const inner = x + 12;
      const right = x + w - 10;
      const content = Math.max(0, right - inner);
      const showLayers = mod.showLayers !== false;
      const showProgress = mod.showProgress !== false;
      const showBar = mod.showBar !== false;
      if (showLayers && showProgress) {
        const compact = mod.size === "compact";
        const wide = mod.size === "wide";
        const progressWidth = Math.max(0, Math.round(content * (compact ? 0.46 : wide ? 0.42 : 0.44)));
        const gap = compact ? 4 : 8;
        const layerWidth = Math.max(0, content - progressWidth - gap);
        // 进度在左、层数在右；两者仍共用底部进度条与同一模块设置。
        drawProgressValue(inner, progressWidth, mod, { large: false, barVisible: showBar });
        drawLayersInline(inner + progressWidth + gap, layerWidth, mod);
      } else if (showLayers) {
        drawLayersInline(inner, content, mod);
      } else if (showProgress) {
        drawProgressValue(inner, content, mod, { large: true, barVisible: showBar });
      }
      if (showBar) drawProgressBar(inner, content, ui.progress?.value);
    }

    function drawRemaining(x, w, mod) {
      const inner = x + 12;
      const right = x + w - 10;
      const content = Math.max(0, right - inner);
      const showRemaining = mod.showRemaining !== false;
      const showEta = mod.showEta !== false;
      const eta = asReading(ui.eta);
      const hasEta = eta.text !== "—";
      const duration = () => reading(ui.remaining, inner, 39, 26, content, COLORS.foreground, { prefix: mod.prefix, suffix: mod.suffix });
      if (showRemaining && showEta) {
        if (!hasEta) {
          // 没有可推算的完成时刻（暂停/空闲/结束/失败）时，剩余时长仍是主读数。
          label(trimmed(mod.label) || "预计剩余", inner, 15, content);
          duration();
          return;
        }
        // 对调位置：预计完成作为大号 Mauve 主读数居左下；剩余时长降为标题行右侧的小号辅助读数。
        const mainTitle = "预计完成";
        const titleSize = 12;
        const titleUsed = label(mainTitle, inner, 15, content, titleSize);
        const groupMax = Math.max(0, content - titleUsed - 8);
        const labelText = trimmed(mod.label) || "预计剩余";
        const groupSize = 13;
        const labelSize = 12;
        const gap = 5;
        const remaining = asReading(ui.remaining);
        const readable = remaining.text !== "—";
        const prefix = readable ? trimmed(mod.prefix) : "";
        const suffix = readable ? trimmed(mod.suffix) : "";
        const decorated = readable ? `${prefix}${remaining.text}${suffix}` : remaining.text;
        const stale = remaining.stale && readable;
        const natural = measure(decorated, groupSize, 500) + (stale ? 17 : 0);
        const valueAlloc = Math.min(natural, groupMax);
        const valueStart = right - valueAlloc;
        reading(remaining, valueStart, 15, groupSize, valueAlloc, COLORS.foreground, { prefix, suffix });
        const labelBudget = Math.max(0, valueStart - gap - (inner + titleUsed + 8));
        if (labelBudget >= 10) {
          const labelNatural = measure(labelText, labelSize, 400);
          const labelAlloc = Math.min(labelNatural, labelBudget);
          text(labelText, valueStart - gap - labelAlloc, 15, labelSize, COLORS.secondary, labelAlloc, 400);
        }
        let etaSize = 26;
        while (etaSize > 16 && readingNatural(eta, etaSize) > content) etaSize -= 2;
        reading(ui.eta, inner, 39, etaSize, content, COLORS.accent);
        return;
      }
      if (showRemaining) {
        label(trimmed(mod.label) || "预计剩余", inner, 15, content);
        duration();
        return;
      }
      // 只保留完成时刻时让它成为主读数，不用时长的别名与前后缀。
      label("预计完成", inner, 15, content);
      let etaSize = 26;
      if (hasEta) {
        while (etaSize > 16 && readingNatural(eta, etaSize) > content) etaSize -= 2;
      }
      reading(ui.eta, inner, 39, etaSize, content, hasEta ? COLORS.accent : COLORS.secondary);
    }

    /** 温度读数：当前值大号前景色，度数小号淡色；旧值仍整体降色并保留「旧」。 */
    function temperatureReading(value, x, y, size, degreeSize, maxWidth) {
      const item = asReading(value);
      const readable = item.text !== "—";
      const stale = item.stale && readable;
      const color = stale ? COLORS.stale : COLORS.foreground;
      const degreeWidth = readable ? measure("°", degreeSize, 500) + 1 : 0;
      const badgeWidth = stale ? 17 : 0;
      const used = text(item.text, x, y, size, color, Math.max(0, maxWidth - degreeWidth - badgeWidth), 500);
      let cursor = x + used;
      if (readable) cursor += text("°", cursor + 1, y, degreeSize, stale ? COLORS.stale : COLORS.secondary, degreeWidth, 500);
      if (stale) text("旧", cursor + 4, y, Math.min(10, Math.max(8, size * 0.52)), COLORS.amber, 13, 400);
      return cursor - x + badgeWidth;
    }

    /**
     * 温度三联：标签在上、当前值大字在下；小号淡色目标温度紧邻标题右侧，不再单独占底部一行。
     * 实际能力与显隐偏好决定列数；每路仍按等分列宽左对齐。
     */
    function drawTemperatureCell(cx, cw, item, { count, size }) {
      const compact = size === "compact";
      const wide = size === "wide";
      const withTarget = item.target !== null && item.target !== undefined;
      let labelSize; let targetSize; let currentSize; let degreeSize;
      if (count === 1) {
        labelSize = 12; targetSize = wide ? 12 : 11; currentSize = wide ? 32 : compact ? 28 : 30; degreeSize = wide ? 16 : compact ? 15 : 16;
      } else if (count === 2) {
        labelSize = 12; targetSize = wide ? 12 : 11; currentSize = wide ? 28 : compact ? 24 : 26; degreeSize = wide ? 15 : compact ? 13 : 14;
      } else {
        labelSize = compact ? 11 : wide ? 12 : 11;
        targetSize = compact ? 10 : wide ? 11 : 10;
        // 默认三路标准档当前温度放大到 24px；极窄列或紧凑档仍按可用列宽保守降一档。
        currentSize = cw < 60 ? 22 : compact ? 24 : wide ? 26 : 24;
        degreeSize = currentSize >= 26 ? 15 : currentSize >= 24 ? 13 : 11;
      }
      const target = withTarget ? asReading(item.target) : null;
      const targetText = target && target.text !== "—" ? `${target.text}°` : null;
      if (targetText) {
        const targetReading = { ...target, text: targetText };
        const targetNatural = Math.min(cw, readingNatural(targetReading, targetSize));
        const labelMax = Math.max(0, cw - targetNatural - 4);
        const used = label(item.title, cx, 15, labelMax, labelSize);
        reading(targetReading, cx + used + (used > 0 ? 4 : 0), 15, targetSize, Math.max(0, cw - used), COLORS.secondary);
      } else {
        label(item.title, cx, 15, cw, labelSize);
      }
      temperatureReading(item.current, cx, 39, currentSize, degreeSize, cw);
    }

    /** 温度：按设备实际能力显示喷嘴 / 热床 / 腔温及其可选目标温度，配置开关只表达长期偏好。 */
    function drawTemperature(x, w, mod) {
      const inner = x + 12;
      const content = Math.max(0, w - 24);
      const showTargets = mod.showTargets !== false;
      const targetOf = value => showTargets && value && asReading(value).text !== "—" ? value : null;
      const items = [];
      if (mod.showNozzle !== false && ui.nozzle?.supported) {
        items.push({ title: trimmed(mod.nozzleLabel) || "喷嘴", current: ui.nozzle.current, target: targetOf(ui.nozzle.target) });
      }
      if (mod.showBed !== false && ui.bed?.supported) {
        items.push({ title: trimmed(mod.bedLabel) || "热床", current: ui.bed.current, target: targetOf(ui.bed.target) });
      }
      if (mod.showChamber !== false && ui.chamber?.supported) {
        items.push({ title: trimmed(mod.chamberLabel) || "腔温", current: ui.chamber.current, target: targetOf(ui.chamber.target) });
      }
      if (!items.length) {
        label("温度", inner, 15, content);
        reading({ text: "—", stale: false }, inner, 39, 20, content, COLORS.secondary);
        return;
      }
      const count = items.length;
      const gap = count > 1 ? 2 : 0;
      const cw = Math.max(0, Math.floor((content - gap * (count - 1)) / count));
      items.forEach((item, index) => {
        drawTemperatureCell(inner + index * (cw + gap), cw, item, { count, size: mod.size });
      });
    }

    /** 风扇：沿用生产能力清单，只绘制机型允许、实际上报且未在设置中关闭的通道。 */
    function drawFans(x, w, mod) {
      const inner = x + 12;
      const content = Math.max(0, w - 24);
      const optionByKey = { part: "showPart", heatbreak: "showHeatbreak", auxiliary: "showAuxiliary", chamber: "showChamber" };
      const available = Array.isArray(ui.fans) ? ui.fans : [];
      const fans = available.filter((fan) => mod[optionByKey[fan?.key]] !== false).slice(0, 4);
      if (!fans.length) {
        label("风扇", inner, 15, content);
        reading({ text: "—", stale: false }, inner, 39, 20, content, COLORS.secondary);
        return;
      }
      if (fans.length <= 3) {
        // 与温度的三联逻辑一致：1～3 路各占一个单行指标位（标签在上、读数大字在下）；
        // 只有完整四路才切成 2×2 的两列紧凑栅格。
        const valueSize = fans.length === 1 ? 24 : fans.length === 2 ? 22 : 20;
        const step = Math.floor(content / fans.length);
        fans.forEach((fan, index) => {
          const fx = inner + index * step;
          label(textOf(fan?.label, "风扇"), fx, 15, step - 6, 12);
          reading(fan?.value, fx, 39, valueSize, step - 6);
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
      const content = w - 24;
      const showFault = mod.showFault !== false;
      const updated = mod.showSeconds === false ? (ui.updatedShort || ui.updated) : ui.updated;
      label(trimmed(mod.label) || "最近设备上报", inner, 15, content);
      reading(updated, inner, showFault ? 34 : 39, showFault ? 17 : 18, content, COLORS.secondary, { prefix: mod.prefix, suffix: mod.suffix });
      if (showFault) reading(ui.fault, inner, 53, 10, content, ui.faultActive ? COLORS.red : COLORS.secondary);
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
      const showMaterial = mod.showMaterial !== false;
      const showRemaining = mod.showRemaining !== false;
      visible.forEach((slot, index) => {
        if (!slot || typeof slot !== "object") return;
        const sx = inner + index * 122;
        const exists = asReading(slot.exists);
        const color = asReading(slot.color);
        const empty = exists.text === "空";
        // 槽位不显示原始编号或额外的存在状态行；真实 unit/slot ID 仍保留在模型中用于绑定与新鲜度判断。
        if (empty) {
          // 已知空槽不显示颜色标签，也不展示旧颜色、旧材质或余量；旧空槽证据仍带旧标记。
          reading({ text: "空槽", stale: exists.stale }, sx, 38, 15, 112, COLORS.secondary);
          return;
        }
        const colorStale = color.stale || exists.stale;
        const validColor = /^#[0-9a-f]{6}$/i.test(color.text);
        if (validColor) {
          // 颜色标签水平放在槽位底部：中性细边保证深色耗材也有可见边界，旧颜色整体淡化并另标「旧」。
          rect(sx, 52, 112, 4, COLORS.divider);
          ctx.globalAlpha = colorStale ? 0.5 : 1;
          rect(sx + 1, 53, 110, 2, color.text);
          ctx.globalAlpha = 1;
        }
        if (colorStale) text("旧", sx + 101, 38, 8, COLORS.amber, 11, 400);
        const remaining = asReading(slot.remaining);
        const hasRemaining = showRemaining && remaining.text !== "—";
        const material = { ...asReading(slot.material), text: materialName(slot.material?.text) };
        if (showMaterial && hasRemaining) {
          reading(material, sx, 38, 15, 60, COLORS.foreground);
          reading(remaining, sx + 62, 38, 14, 50, COLORS.foreground);
        } else if (showMaterial) {
          reading(material, sx, 38, 15, 112, COLORS.foreground);
        } else if (hasRemaining) {
          reading(remaining, sx, 38, 16, 112, COLORS.foreground);
        }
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
          case "job": drawJob(x, w, mod); break;
          case "print": drawPrint(x, w, mod); break;
          case "remaining": drawRemaining(x, w, mod); break;
          case "temperature": drawTemperature(x, w, mod); break;
          case "fans": drawFans(x, w, mod); break;
          case "updated": drawUpdated(x, w, mod); break;
          case "ams": drawAms(x, w, mod); break;
          default: break;
        }
      } finally {
        ctx.restore();
      }
    }

    const takeover = faultEnabled && ui.urgent && (!historicalFault || faultModule?.takeHistorical !== false);
    if (takeover) {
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
