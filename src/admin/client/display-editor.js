/**
 * 浏览器后台「显示」编辑器：草稿、实时预览、保存冲突与 AMS 单元管理。
 *
 * 所有编辑只改本地草稿；只有「保存并应用」调用 api.action("saveDisplay")。
 * 预览直接复用生产 custom-renderer 与 dashboard-model，浏览器字体回退可能带来字宽差异。
 */
const {
  DISPLAY_WIDTH,
  DISPLAY_HEIGHT,
  SIZES,
  SIZE_LABELS,
  TEXT_LIMITS,
  TEXT_FIELDS,
  MODULE_OPTIONS,
  MODULE_SPECS,
  REGULAR_TYPES,
  RAIL_TYPES,
  createDefaultDisplay,
  validateDisplayConfig,
  measureRail,
  allocateRail,
  cloneDisplay,
} = require("../../display/custom-layout");
const { renderCustomDashboard } = require("../../display/custom-renderer");
const { SAMPLE_META, buildSampleModel, buildRealPreviewModel } = require("./display-samples");
const ops = require("./display-draft");

const PREVIEW_ZOOMS = ["fit", "100", "150", "200"];
const ICONS = {
  grip: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.2A10.8 10.8 0 0 1 12 5c5 0 8.5 4.2 9.5 7a11.4 11.4 0 0 1-2.7 4.2"/><path d="M6.2 6.8A12.4 12.4 0 0 0 2.5 12C3.5 14.8 7 19 12 19a10.7 10.7 0 0 0 4.3-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12C3.5 9.2 7 5 12 5s8.5 4.2 9.5 7C20.5 14.8 17 19 12 19s-8.5-4.2-9.5-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/></svg>',
};



function createDisplayEditor({ document: documentRef, getState, api, renderer, loadStatus }) {
  const doc = documentRef;
  let initialized = false;
  let saved = null;
  let draft = null;
  let baseRevision = 0;
  let latestRemote = null;
  let conflict = null;
  let selectedId = null;
  let previewSource = "real";
  let statusData = null;
  let draggingId = null;
  let detectedSignature = "";
  let serverIssues = [];
  let activeGroup = "enabled";
  let previewZoom = "fit";
  let pendingFocusId = null;
  let minimapDragging = false;
  let previewScaleApplied = false;
  let viewportDragging = false;
  let viewportDragPointerId = null;
  let viewportDragStartX = 0;
  let viewportDragStartScroll = 0;

  function $(id) { return doc.getElementById(id); }
  function on(node, event, handler) {
    if (node && typeof node.addEventListener === "function") node.addEventListener(event, handler);
  }
  function setText(id, value) {
    const node = $(id);
    if (node) node.textContent = value === undefined || value === null ? "" : String(value);
  }
  function setHidden(id, hidden) {
    const node = $(id);
    if (node) node.hidden = Boolean(hidden);
  }
  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }
  function create(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function askConfirm(message) {
    try {
      if (typeof window !== "undefined" && typeof window.confirm === "function") return window.confirm(message);
    } catch { /* 忽略确认框异常，按取消处理。 */ }
    return typeof window === "undefined";
  }

  function draftDirty() { return ops.isDirty(saved, draft); }
  function evaluate() {
    try {
      return { ok: true, normalized: validateDisplayConfig(draft), issues: [] };
    } catch (error) {
      const issues = Array.isArray(error?.issues) && error.issues.length ? error.issues : [{ code: "invalid", message: error?.message || "显示配置无效" }];
      return { ok: false, normalized: null, issues };
    }
  }

  function showEditorMessage(text, type = "") {
    const node = $("display-message");
    if (!node) return;
    if (!text) { node.hidden = true; node.textContent = ""; return; }
    node.hidden = false;
    node.className = `message${type ? ` ${type}` : ""}`;
    node.textContent = text;
  }

  function selectedModule() {
    return draft?.modules.find((item) => item.id === selectedId) || null;
  }

  function detectedAms() {
    const state = statusData?.printer?.state;
    const caps = statusData?.printer?.capabilities?.ams || {};
    const units = Array.isArray(state?.ams?.units) ? state.ams.units : [];
    return units
      .filter((unit) => unit && typeof unit === "object" && !Array.isArray(unit))
      .map((unit) => {
        const id = String(unit.id);
        return { id, label: caps[id]?.label || "AMS（类型未知）" };
      })
      .filter((unit, index, list) => list.findIndex((other) => other.id === unit.id) === index);
  }

  function moduleTitle(mod, detected = detectedAms()) {
    if (mod.type === "fault") return "故障详情";
    if (mod.type === "ams") {
      const actual = detected.find((unit) => unit.id === mod.unitId);
      return actual ? `${actual.label} · ${mod.unitId}` : `AMS · ${mod.unitId}`;
    }
    return MODULE_SPECS[mod.type]?.name || mod.type;
  }

  function moduleMeta(mod, detected) {
    if (mod.type === "fault") return "按需接管 · 不占常规位置";
    const base = `${SIZE_LABELS[mod.size] || mod.size}`;
    if (mod.type === "ams") {
      const actual = detected.find((unit) => unit.id === mod.unitId);
      return actual ? `${base} · 当前检测到 ${actual.label}` : `${base} · 当前未检测到该单元`;
    }
    const custom = [];
    const options = Object.keys(MODULE_OPTIONS[mod.type] || {});
    if (options.some((field) => mod[field] === false)) custom.push("已自定义显示");
    const textFields = Object.keys(TEXT_FIELDS[mod.type] || {});
    if (textFields.some((field) => (mod[field] || "").trim())) custom.push("含自定义文字");
    return custom.length ? `${base} · ${custom.join(" · ")}` : base;
  }

  function refreshButtons() {
    const state = getState();
    const evalResult = evaluate();
    const dirty = draft ? draftDirty() : false;
    const busy = Boolean(state.busy);
    const save = $("display-save-btn");
    if (save) save.disabled = busy || !draft || !dirty || !evalResult.ok;
    const discard = $("display-discard-btn");
    if (discard) discard.disabled = busy || !draft || !dirty;
    const reset = $("display-reset-btn");
    if (reset) reset.disabled = busy || !draft;
    const badge = $("display-dirty-badge");
    if (badge) {
      badge.textContent = !draft ? "读取中" : !evalResult.ok ? "配置有误" : dirty ? "有未保存修改" : "已保存";
      badge.className = `badge${!draft ? "" : !evalResult.ok ? " is-invalid" : dirty ? " is-dirty" : ""}`;
    }
    const remote = $("display-remote-hint");
    if (remote) {
      const show = Boolean(latestRemote && draft && draftDirty() && !conflict);
      remote.hidden = !show;
      if (show) remote.textContent = "已保存布局已在其他地方更新；保存时会让你选择载入最新布局或用当前草稿覆盖。";
    }
    const capacity = $("display-capacity");
    if (capacity && draft) {
      const measured = measureRail(draft);
      const overflow = measured.required - measured.available;
      capacity.textContent = overflow > 0
        ? `最小宽度 ${measured.required} / ${measured.available}px · 超出 ${overflow}px`
        : `最小宽度 ${measured.required} / ${measured.available}px`;
      capacity.style.color = overflow > 0 ? "var(--danger)" : "";
    }
  }

  function renderIssues(issues) {
    const list = $("display-issues");
    if (!list) return;
    clear(list);
    const all = issues?.length ? issues : serverIssues;
    list.hidden = !all.length;
    for (const issue of all) {
      const text = typeof issue === "string" ? issue : issue.message || "配置无效";
      list.appendChild(create("li", "", text));
    }
  }

  function renderConflict() {
    const card = $("display-conflict");
    if (!card) return;
    card.hidden = !conflict;
    if (conflict) {
      setText("display-conflict-message", "已保存布局已在其他地方更新。你的当前草稿仍保留；请选择载入最新布局，或确认用草稿覆盖。");
    }
  }

  function viewportAvailable() {
    const viewport = $("display-preview-viewport");
    const width = Number(viewport?.clientWidth);
    return Number.isFinite(width) && width > 0 ? width : DISPLAY_WIDTH;
  }

  function previewScale() {
    if (previewZoom === "fit") return viewportAvailable() / DISPLAY_WIDTH;
    return Number(previewZoom) / 100;
  }

  function updateZoomButtons() {
    for (const value of PREVIEW_ZOOMS) {
      const button = $(`display-zoom-${value}`);
      if (button) button.setAttribute("aria-pressed", String(value === previewZoom));
    }
  }

  function updatePreviewWindow() {
    const viewport = $("display-preview-viewport");
    const overview = $("display-overview");
    const windowNode = $("display-preview-window");
    const fit = previewZoom === "fit";
    if (overview) overview.hidden = fit;
    if (!windowNode) return;
    if (fit) { windowNode.hidden = true; return; }
    windowNode.hidden = false;
    const total = Number(viewport?.scrollWidth) || Math.round(DISPLAY_WIDTH * previewScale());
    const visible = Math.min(total, Number(viewport?.clientWidth) || total);
    const left = Math.max(0, Math.min(Number(viewport?.scrollLeft) || 0, Math.max(0, total - visible)));
    windowNode.style.left = `${(left / total) * 100}%`;
    windowNode.style.width = `${(visible / total) * 100}%`;
  }

  function applyPreviewScale({ preserveCenter = true } = {}) {
    const viewport = $("display-preview-viewport");
    const canvas = $("display-preview-canvas");
    if (!canvas) return;
    const available = viewportAvailable();
    const oldWidth = Number(viewport?.scrollWidth);
    let centerRatio = 0.5;
    if (preserveCenter && Number.isFinite(oldWidth) && oldWidth > 0) {
      centerRatio = ((Number(viewport?.scrollLeft) || 0) + available / 2) / oldWidth;
    }
    const scaledWidth = Math.round(DISPLAY_WIDTH * previewScale());
    const scaledHeight = Math.round(DISPLAY_HEIGHT * previewScale());
    canvas.style.width = `${scaledWidth}px`;
    canvas.style.height = `${scaledHeight}px`;
    if (viewport) {
      const maxScroll = Math.max(0, scaledWidth - available);
      const pannable = scaledWidth > available + 1;
      if (viewport.dataset) {
        viewport.dataset.pannable = String(pannable);
        if (!pannable) {
          viewport.dataset.panning = "false";
          viewportDragging = false;
        }
      }
      if (preserveCenter && Number.isFinite(oldWidth) && oldWidth > 0) {
        viewport.scrollLeft = Math.min(maxScroll, Math.max(0, centerRatio * scaledWidth - available / 2));
      } else if (Number.isFinite(Number(viewport.scrollLeft))) {
        viewport.scrollLeft = 0;
      }
    }
    updateZoomButtons();
    updatePreviewWindow();
  }

  function setPreviewZoom(value) {
    const next = String(value);
    if (!PREVIEW_ZOOMS.includes(next)) return;
    previewZoom = next;
    applyPreviewScale({ preserveCenter: true });
  }

  function panToLogical(x) {
    const viewport = $("display-preview-viewport");
    const available = Number(viewport?.clientWidth) || 0;
    if (!viewport || !(available > 0)) return;
    const scale = previewScale();
    const contentWidth = Math.max(Math.round(DISPLAY_WIDTH * scale), available);
    const lead = Math.min(available * 0.14, 160);
    const target = x * scale - lead;
    viewport.scrollLeft = Math.min(Math.max(0, contentWidth - available), Math.max(0, target));
    updatePreviewWindow();
  }

  function revealModuleInPreview(id) {
    if (!draft || !id) return;
    try {
      const allocation = allocateRail(validateDisplayConfig(draft)).find((item) => item.id === id);
      if (allocation) panToLogical(allocation.x);
    } catch { /* 非法布局不滚动，保留当前视角。 */ }
  }

  function scrollToRatio(ratio) {
    const viewport = $("display-preview-viewport");
    const available = Number(viewport?.clientWidth) || 0;
    if (!viewport || !(available > 0)) return;
    const contentWidth = Math.max(Math.round(DISPLAY_WIDTH * previewScale()), available);
    const clamped = Math.min(1, Math.max(0, ratio));
    viewport.scrollLeft = Math.min(Math.max(0, contentWidth - available), Math.max(0, clamped * contentWidth - available / 2));
    updatePreviewWindow();
  }

  function pointerRatio(event) {
    const overview = $("display-preview-overview");
    if (!overview || typeof overview.getBoundingClientRect !== "function") return null;
    const rect = overview.getBoundingClientRect();
    if (!rect || !(rect.width > 0)) return null;
    return (Number(event?.clientX) - rect.left) / rect.width;
  }

  function startViewportPan(event) {
    const viewport = $("display-preview-viewport");
    if (!viewport || viewport.dataset?.pannable !== "true") return;
    // 触屏沿用浏览器原生横向惯性滚动；鼠标与触控笔用拖动平移放大后的取景。
    if (event?.pointerType === "touch") return;
    if (typeof event?.button === "number" && event.button !== 0) return;
    viewportDragging = true;
    viewportDragPointerId = event?.pointerId ?? null;
    viewportDragStartX = Number(event?.clientX) || 0;
    viewportDragStartScroll = Number(viewport.scrollLeft) || 0;
    try { viewport.setPointerCapture?.(event?.pointerId); } catch { /* 忽略指针捕获失败。 */ }
    if (viewport.dataset) viewport.dataset.panning = "true";
    if (typeof viewport.focus === "function") {
      try { viewport.focus({ preventScroll: true }); } catch { /* 旧浏览器忽略 options，不影响拖动。 */ }
    }
    if (event?.preventDefault) event.preventDefault();
  }

  function moveViewportPan(event) {
    if (!viewportDragging) return;
    const viewport = $("display-preview-viewport");
    if (!viewport) return;
    if (viewportDragPointerId !== null && event?.pointerId !== undefined && event.pointerId !== viewportDragPointerId) return;
    const deltaX = (Number(event?.clientX) || 0) - viewportDragStartX;
    viewport.scrollLeft = viewportDragStartScroll - deltaX;
    if (event?.preventDefault) event.preventDefault();
    updatePreviewWindow();
  }

  function endViewportPan(event) {
    if (!viewportDragging) return;
    if (viewportDragPointerId !== null && event?.pointerId !== undefined && event.pointerId !== viewportDragPointerId) return;
    const viewport = $("display-preview-viewport");
    viewportDragging = false;
    viewportDragPointerId = null;
    if (viewport?.dataset) viewport.dataset.panning = "false";
    if (event?.pointerId !== undefined) {
      try { viewport?.releasePointerCapture?.(event.pointerId); } catch { /* 捕获已释放。 */ }
    }
  }

  function updatePreview() {
    const evalResult = evaluate();
    renderIssues(evalResult.issues);
    if (!evalResult.ok) return;
    const canvas = $("display-preview-canvas");
    if (!canvas || typeof canvas.getContext !== "function") return;
    const now = Date.now();
    let model;
    let badge;
    let note;
    if (previewSource === "real") {
      const real = buildRealPreviewModel(statusData, now);
      if (real.available) {
        model = real.model;
        badge = "真实状态";
        note = "当前后台状态；保存前不会影响 Flexbar。";
      } else {
        model = buildSampleModel("printing", now);
        badge = "样例 · 正常打印";
        note = "暂无可用真实状态，已回退到正常打印样例。";
      }
    } else {
      const meta = SAMPLE_META.find((item) => item.id === previewSource) || SAMPLE_META[0];
      model = buildSampleModel(meta.id, now);
      badge = `样例 · ${meta.label}`;
      note = "手写脱敏样例，用于检查排版与状态。";
    }
    try {
      renderCustomDashboard(canvas, model, evalResult.normalized, { width: DISPLAY_WIDTH });
      const overview = $("display-preview-overview");
      if (overview && typeof overview.getContext === "function" && overview.getContext("2d")) {
        renderCustomDashboard(overview, model, evalResult.normalized, { width: DISPLAY_WIDTH });
      }
      setText("display-preview-badge", badge);
      setText("display-preview-note", note);
      applyPreviewScale({ preserveCenter: previewScaleApplied });
      previewScaleApplied = true;
    } catch (error) {
      setText("display-preview-badge", "预览失败");
      setText("display-preview-note", "预览绘制失败，请检查布局或刷新页面。");
    }
  }

  function createIcon(name, className = "") {
    const node = create("span", `display-icon${className ? ` ${className}` : ""}`);
    node.setAttribute("aria-hidden", "true");
    node.innerHTML = ICONS[name] || "";
    return node;
  }

  function createButton(className, text, label, handler, disabled = false) {
    const button = create("button", className, text);
    if (typeof button === "object") {
      button.type = "button";
      if (label) button.setAttribute("aria-label", label);
      button.disabled = disabled;
      on(button, "click", handler);
    }
    return button;
  }

  function renderModuleItem(mod, { enabledGroup, detected, visibleRail, issueIds }) {
    const titleText = moduleTitle(mod, detected);
    const item = create("li", `display-module-item${mod.id === selectedId ? " is-selected" : ""}${!enabledGroup ? " is-hidden-group" : ""}${issueIds.has(mod.id) ? " has-issue" : ""}`);
    item.dataset.moduleId = mod.id;
    const movable = enabledGroup && RAIL_TYPES.has(mod.type);
    if (movable) {
      item.draggable = true;
      on(item, "dragstart", (event) => {
        draggingId = mod.id;
        if (event?.dataTransfer) {
          try { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", mod.id); } catch { /* ignore */ }
        }
        item.className = `${item.className} is-dragging`;
      });
      on(item, "dragend", () => { draggingId = null; renderDraftUI(); });
      on(item, "dragover", (event) => {
        if (!draggingId || draggingId === mod.id) return;
        const source = draft.modules.find((entry) => entry.id === draggingId);
        if (!source || !source.enabled || !RAIL_TYPES.has(source.type)) return;
        if (event?.preventDefault) event.preventDefault();
        item.className = `${item.className.replace(/\s*is-drop-target/g, "")} is-drop-target`;
      });
      on(item, "dragleave", () => { item.className = item.className.replace(/\s*is-drop-target/g, ""); });
      on(item, "drop", (event) => {
        if (event?.preventDefault) event.preventDefault();
        const sourceId = draggingId;
        draggingId = null;
        if (!sourceId || sourceId === mod.id) return;
        reorderBefore(sourceId, mod.id);
      });

      // 拖动是直接操作；同一个手柄支持方向键，无需额外的上下按钮。
      const handle = create("button", "display-drag-handle");
      handle.type = "button";
      handle.id = `display-drag-handle-${mod.id}`;
      handle.setAttribute("aria-label", `调整 ${titleText} 的顺序：拖动，或按上、下方向键移动`);
      handle.setAttribute("title", "拖动排序，或按 ↑ ↓ 移动");
      handle.appendChild(createIcon("grip"));
      on(handle, "keydown", (event) => {
        if (event?.key !== "ArrowUp" && event?.key !== "ArrowDown") return;
        const direction = event.key === "ArrowUp" ? -1 : 1;
        const index = visibleRail.findIndex((entry) => entry.id === mod.id);
        if (direction < 0 && index <= 0) return;
        if (direction > 0 && (index < 0 || index >= visibleRail.length - 1)) return;
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        pendingFocusId = handle.id;
        moveSelected(mod.id, direction);
      });
      item.appendChild(handle);
    } else {
      item.appendChild(create("span", "display-drag-spacer"));
    }
    const info = create("button", "display-module-info");
    info.type = "button";
    info.appendChild(create("span", "display-module-title", titleText));
    info.appendChild(create("span", "display-module-meta", moduleMeta(mod, detected)));
    on(info, "click", () => {
      selectedId = mod.id;
      renderDraftUI();
      if (mod.enabled) revealModuleInPreview(mod.id);
    });
    item.appendChild(info);

    const actions = create("div", "display-module-actions");
    const toggle = create("button", "display-icon-btn display-toggle-btn");
    toggle.type = "button";
    toggle.setAttribute("aria-label", `${enabledGroup ? "隐藏" : "显示"} ${titleText}`);
    toggle.setAttribute("title", enabledGroup ? "从轨道隐藏" : "显示到轨道");
    toggle.appendChild(createIcon(enabledGroup ? "eyeOff" : "eye"));
    on(toggle, "click", () => {
      const wasEnabled = mod.enabled;
      const oldIndex = visibleRail.findIndex((entry) => entry.id === mod.id);
      draft = ops.toggleModule(draft, mod.id);
      serverIssues = [];
      if (!wasEnabled) {
        activeGroup = "enabled";
        selectedId = mod.id;
      } else if (selectedId === mod.id) {
        const nextRail = draft.modules.filter((entry) => entry.enabled && RAIL_TYPES.has(entry.type));
        const next = nextRail[Math.min(Math.max(oldIndex, 0), nextRail.length - 1)]
          || draft.modules.find((entry) => entry.enabled && entry.id !== mod.id)
          || null;
        selectedId = next ? next.id : null;
      }
      afterChange();
      if (!wasEnabled) revealModuleInPreview(mod.id);
    });
    actions.appendChild(toggle);
    item.appendChild(actions);
    return item;
  }

  function renderList(detected, issueIds) {
    const enabledList = $("display-enabled-list");
    const hiddenList = $("display-hidden-list");
    if (!enabledList || !hiddenList || !draft) return;
    clear(enabledList);
    clear(hiddenList);
    const enabledModules = draft.modules.filter((mod) => mod.enabled);
    const enabledRail = enabledModules.filter((mod) => RAIL_TYPES.has(mod.type));
    const hiddenModules = draft.modules.filter((mod) => !mod.enabled);
    setText("display-enabled-count", enabledModules.length);
    setText("display-hidden-count", hiddenModules.length);
    const enabledTab = $("display-group-enabled");
    const hiddenTab = $("display-group-hidden");
    if (enabledTab) enabledTab.setAttribute("aria-pressed", String(activeGroup === "enabled"));
    if (hiddenTab) hiddenTab.setAttribute("aria-pressed", String(activeGroup === "hidden"));
    enabledList.hidden = activeGroup !== "enabled";
    hiddenList.hidden = activeGroup !== "hidden";
    if (!enabledModules.length) enabledList.appendChild(create("li", "display-list-empty", "轨道为空，仅保留固定系统栏。"));
    for (const mod of enabledModules) {
      enabledList.appendChild(renderModuleItem(mod, {
        enabledGroup: true,
        detected,
        visibleRail: enabledRail,
        issueIds,
      }));
    }
    if (!hiddenModules.length) hiddenList.appendChild(create("li", "display-list-empty", "没有隐藏的模块。"));
    for (const mod of hiddenModules) {
      hiddenList.appendChild(renderModuleItem(mod, {
        enabledGroup: false, detected, visibleRail: [], issueIds,
      }));
    }
  }

  function setActiveGroup(group) {
    if (group !== "enabled" && group !== "hidden") return;
    if (activeGroup === group) return;
    activeGroup = group;
    if (draft) {
      const candidates = draft.modules.filter((mod) => mod.enabled === (group === "enabled"));
      if (!candidates.some((mod) => mod.id === selectedId)) selectedId = candidates[0]?.id || selectedId;
    }
    renderDraftUI();
    if (group === "enabled" && selectedId) revealModuleInPreview(selectedId);
  }

  function renderSettings(detected) {
    const container = $("display-module-settings");
    if (!container) return;
    clear(container);
    const mod = selectedModule();
    if (!mod || !draft) {
      setText("display-selected-name", "");
      container.appendChild(create("p", "display-placeholder-hint", "从轨道模块中选择一项查看设置。"));
      return;
    }
    setText("display-selected-name", moduleTitle(mod, detected));

    if (mod.type !== "fault") {
      const sizeField = create("fieldset", "display-size-field");
      sizeField.id = "display-size-setting";
      sizeField.appendChild(create("legend", "", "宽度档位"));
      const sizeOptions = create("div", "display-size-options");
      for (const size of SIZES) {
        const option = create("button", "display-size-option");
        option.type = "button";
        option.dataset.size = size;
        option.setAttribute("aria-pressed", String(mod.size === size));
        option.appendChild(create("span", `display-size-glyph is-${size}`));
        option.appendChild(create("span", "display-size-label", SIZE_LABELS[size]));
        on(option, "click", () => {
          if (draft.modules.find((entry) => entry.id === mod.id)?.size === size) return;
          draft = ops.setModuleSize(draft, mod.id, size);
          serverIssues = [];
          showEditorMessage("", "");
          afterChange();
        });
        sizeOptions.appendChild(option);
      }
      sizeField.appendChild(sizeOptions);
      container.appendChild(sizeField);
    }

    const optionDefs = MODULE_OPTIONS[mod.type] || {};
    const optionFields = Object.keys(optionDefs);
    if (optionFields.length) {
      const optionsSection = create("div", "display-options-section");
      optionsSection.appendChild(create("h4", "display-section-title", "显示内容"));
      const optionList = create("div", "display-option-list");
      for (const field of optionFields) {
        const optionRow = create("label", "display-option-row");
        optionRow.setAttribute("for", `display-option-${field}`);
        const checkbox = create("input", "display-option-check");
        checkbox.id = `display-option-${field}`;
        checkbox.type = "checkbox";
        checkbox.checked = mod[field] !== false;
        on(checkbox, "change", () => {
          draft = ops.setModuleOption(draft, mod.id, field, Boolean(checkbox.checked));
          serverIssues = [];
          showEditorMessage("", "");
          afterChange();
        });
        optionRow.appendChild(checkbox);
        optionRow.appendChild(create("span", "display-option-label", optionDefs[field].label));
        optionList.appendChild(optionRow);
      }
      optionsSection.appendChild(optionList);
      container.appendChild(optionsSection);
    }

    if (mod.type === "fault") {
      container.appendChild(create("p", "display-placeholder-hint", "故障详情仅在原始故障或新鲜失败时按需接管；关闭后仍会保留活跃故障的紧凑警告。"));
      return;
    }

    if (mod.type === "ams") {
      const section = create("div", "display-ams-section");
      section.appendChild(create("h4", "display-section-title", "AMS 单元"));
      const unitField = create("div", "field");
      const unitLabel = create("label", "", "AMS 单元 ID");
      const unitInput = create("input", "display-ams-unit-input");
      unitInput.id = "display-ams-unit-setting";
      unitInput.type = "number";
      unitInput.min = "0";
      unitInput.step = "1";
      unitInput.value = mod.unitId;
      unitLabel.setAttribute("for", unitInput.id);
      on(unitInput, "change", () => {
        try {
          const renamed = ops.changeAmsUnitId(draft, mod.id, unitInput.value);
          const changed = renamed.modules.find((entry) => entry.type === "ams" && entry.unitId === String(Number(unitInput.value)));
          draft = renamed;
          if (changed) selectedId = changed.id;
          serverIssues = [];
          showEditorMessage("", "");
          afterChange();
        } catch (error) {
          showEditorMessage(error.message, "error");
          unitInput.value = mod.unitId;
        }
      });
      unitField.appendChild(unitLabel);
      unitField.appendChild(unitInput);
      section.appendChild(unitField);
      const detectedText = detected.find((unit) => unit.id === mod.unitId);
      section.appendChild(create("p", `display-ams-status${detectedText ? "" : " is-missing"}`, detectedText
        ? `当前检测到：${detectedText.label} · ${detectedText.id}`
        : "当前未检测到该单元；Flexbar 保留位置并显示中性占位。"));
      container.appendChild(section);
      const remove = create("button", "danger display-remove-btn");
      remove.type = "button";
      remove.appendChild(createIcon("trash"));
      remove.appendChild(create("span", "", "删除 AMS 模块"));
      on(remove, "click", () => {
        draft = ops.removeAmsModule(draft, mod.id);
        const next = draft.modules.find((entry) => entry.enabled && RAIL_TYPES.has(entry.type))
          || draft.modules.find((entry) => entry.enabled)
          || draft.modules[0];
        selectedId = next ? next.id : null;
        serverIssues = [];
        afterChange();
      });
      container.appendChild(remove);
      container.appendChild(create("p", "display-settings-hint", "真实型号、槽位与空槽规则不可改写；Lite 始终不显示余量。"));
      return;
    }

    const fieldDefs = TEXT_FIELDS[mod.type] || {};
    const fields = Object.keys(fieldDefs);
    if (!fields.length) {
      container.appendChild(create("p", "display-placeholder-hint", "该模块没有可自定义的文字；状态值、风扇与原始数据保持内置文案。"));
      return;
    }
    const row = create("div", "display-text-fields");
    for (const field of fields) {
      const definition = fieldDefs[field];
      const limit = TEXT_LIMITS[definition.kind];
      const wrap = create("div", "field display-text-field");
      const labelRow = create("div", "display-field-label");
      const labelNode = create("label", "", definition.title);
      const input = create("input", "");
      input.id = `display-text-${field}`;
      input.type = "text";
      input.maxLength = limit;
      input.value = mod[field] || "";
      let placeholder = definition.placeholder;
      if (mod.type === "temperature" && mod.showTargets === false && field === "nozzleLabel") placeholder = "默认：喷嘴";
      if (mod.type === "temperature" && mod.showTargets === false && field === "bedLabel") placeholder = "默认：热床";
      input.placeholder = placeholder;
      const count = create("span", "display-char-count", `${Array.from(input.value).length}/${limit}`);
      labelNode.setAttribute("for", input.id);
      on(input, "input", () => {
        draft = ops.setModuleText(draft, mod.id, field, input.value);
        count.textContent = `${Array.from(input.value || "").length}/${limit}`;
        serverIssues = [];
        afterInputChange();
      });
      labelRow.appendChild(labelNode);
      labelRow.appendChild(count);
      wrap.appendChild(labelRow);
      wrap.appendChild(input);
      row.appendChild(wrap);
    }
    container.appendChild(row);
    container.appendChild(create("p", "display-settings-hint", "仅单行纯文本，不改写状态值、AMS 与风扇身份或故障原始码。"));
  }

  function renderAddDetected(detected) {
    const container = $("display-ams-detected");
    if (!container || !draft) return;
    clear(container);
    const existing = new Set(draft.modules.filter((mod) => mod.type === "ams").map((mod) => mod.unitId));
    const available = detected.filter((unit) => !existing.has(unit.id));
    if (!available.length) {
      container.appendChild(create("span", "hint", detected.length ? "当前检测到的 AMS 单元均已添加。" : "当前未检测到 AMS 单元，可在下方手动指定单元 ID。"));
      return;
    }
    for (const unit of available) {
      const button = createButton("secondary", `${unit.label} · ${unit.id}`, `添加 ${unit.label} 单元 ${unit.id}`, () => addAms(unit.id));
      container.appendChild(button);
    }
  }

  function renderDraftUI() {
    if (!draft) return;
    const detected = detectedAms();
    const evalResult = evaluate();
    const issueIds = new Set();
    for (const issue of evalResult.issues) {
      if (issue.moduleId) issueIds.add(issue.moduleId);
      if (Array.isArray(issue.moduleIds)) issue.moduleIds.forEach((id) => issueIds.add(id));
    }
    renderList(detected, issueIds);
    renderSettings(detected);
    renderAddDetected(detected);
    renderIssues(evalResult.issues);
    refreshButtons();
    if (pendingFocusId) {
      const target = $(pendingFocusId);
      pendingFocusId = null;
      if (target && typeof target.focus === "function") target.focus();
    }
  }

  function afterChange() {
    renderDraftUI();
    updatePreview();
  }
  function afterInputChange() {
    refreshButtons();
    updatePreview();
  }

  function reorderBefore(sourceId, targetId) {
    if (!draft || sourceId === targetId) return;
    const next = cloneDisplay(draft);
    const indices = next.modules
      .map((mod, index) => ({ mod, index }))
      .filter(({ mod }) => mod.enabled && RAIL_TYPES.has(mod.type));
    const from = indices.findIndex(({ mod }) => mod.id === sourceId);
    const to = indices.findIndex(({ mod }) => mod.id === targetId);
    if (from < 0 || to < 0) return;
    const ordered = indices.map(({ mod }) => mod);
    const [moved] = ordered.splice(from, 1);
    const insertAt = from < to ? to - 1 : to;
    ordered.splice(insertAt, 0, moved);
    indices.forEach(({ index }, position) => { next.modules[index] = ordered[position]; });
    draft = next;
    serverIssues = [];
    afterChange();
  }

  function moveSelected(id, direction) {
    draft = ops.moveModule(draft, id, direction);
    serverIssues = [];
    afterChange();
  }

  function addAms(rawId) {
    const errorNode = $("display-add-error");
    const fail = (message) => {
      if (errorNode) { errorNode.textContent = message; errorNode.hidden = false; }
    };
    const text = String(rawId ?? "").trim();
    if (!/^\d+$/.test(text)) { fail("请输入非负整数作为 AMS 单元 ID"); return false; }
    const numeric = Number(text);
    if (!Number.isSafeInteger(numeric)) { fail("AMS 单元 ID 超出安全整数范围"); return false; }
    try {
      draft = ops.addAmsModule(draft, String(numeric));
      selectedId = `ams:${numeric}`;
      serverIssues = [];
      if (errorNode) errorNode.hidden = true;
      const manual = $("display-ams-manual-id");
      if (manual) manual.value = "";
      showEditorMessage("", "");
      afterChange();
      revealModuleInPreview(`ams:${numeric}`);
      return true;
    } catch (error) {
      fail(error.message);
      return false;
    }
  }

  function adopt(remote) {
    saved = cloneDisplay(remote);
    draft = cloneDisplay(remote);
    baseRevision = remote.revision;
    latestRemote = null;
    conflict = null;
    if (!selectedId || !draft.modules.some((mod) => mod.id === selectedId)) {
      selectedId = draft.modules.find((mod) => mod.enabled && RAIL_TYPES.has(mod.type))?.id || draft.modules[0]?.id || null;
    }
  }

  async function saveDraft({ overwrite = false } = {}) {
    const state = getState();
    if (!draft || state.busy) return null;
    serverIssues = [];
    const evalResult = evaluate();
    if (!evalResult.ok) { afterChange(); return null; }
    state.busy = true;
    renderer.setBusy(true);
    refreshButtons();
    showEditorMessage("", "");
    try {
      const payload = { display: draft, baseRevision };
      if (overwrite) payload.overwrite = true;
      const response = await api.action("saveDisplay", payload);
      const result = response?.result || {};
      if (result.status === "success" && result.display) {
        adopt(result.display);
        conflict = null;
        renderConflict();
        renderDraftUI();
        updatePreview();
        showEditorMessage("已保存并应用到 Flexbar。", "success");
        if (typeof loadStatus === "function") await loadStatus({ silent: true, fresh: true });
        return result;
      }
      if (result.status === "conflict") {
        conflict = { display: result.display };
        latestRemote = result.display || null;
        renderConflict();
        refreshButtons();
        return result;
      }
      if (Array.isArray(result.issues) && result.issues.length) serverIssues = result.issues;
      showEditorMessage(result.message || "保存显示布局失败", "error");
      renderIssues([]);
      return result;
    } catch (error) {
      showEditorMessage(error?.message || "保存显示布局失败", "error");
      return null;
    } finally {
      state.busy = false;
      renderer.setBusy(false);
      refreshButtons();
      updatePreview();
    }
  }

  function loadLatest() {
    const remote = conflict?.display || latestRemote;
    if (!remote) return;
    adopt(remote);
    renderConflict();
    renderDraftUI();
    updatePreview();
    showEditorMessage("已载入最新布局，草稿已替换为最新已保存内容。", "success");
  }

  async function overwriteDraft() {
    if (!askConfirm("确认用当前草稿覆盖最新已保存的显示布局？")) return null;
    return saveDraft({ overwrite: true });
  }

  function discardDraft() {
    if (!draft || !draftDirty()) return;
    if (!askConfirm("放弃未保存的显示布局修改？")) return;
    const remote = conflict?.display || latestRemote || saved;
    adopt(remote);
    renderConflict();
    renderDraftUI();
    updatePreview();
    showEditorMessage("已放弃未保存修改，恢复到已保存布局。", "");
  }

  function resetDefault() {
    if (!draft) return;
    if (!askConfirm("恢复默认模板将替换当前草稿；点击「保存并应用」后才会改变 Flexbar。继续？")) return;
    const template = createDefaultDisplay(baseRevision);
    draft = template;
    serverIssues = [];
    activeGroup = "enabled";
    selectedId = draft.modules.find((mod) => mod.enabled && RAIL_TYPES.has(mod.type))?.id || null;
    showEditorMessage("已载入内置默认模板；点击「保存并应用」后生效。", "");
    afterChange();
  }

  function onStatus(data) {
    statusData = data;
    const remote = data?.displayLayout || createDefaultDisplay(0);
    if (!saved || !draft) {
      adopt(remote);
      renderConflict();
      renderDraftUI();
      updatePreview();
      detectedSignature = signatureOfDetected();
      return;
    }
    // 忽略保存前已发出、保存后才返回的旧版本快照；非法配置回退的默认版本例外。
    const staleSnapshot = !data?.displayInvalid && saved.revision > remote.revision;
    if (!staleSnapshot) {
      if (!draftDirty()) {
        const remoteChanged = remote.revision !== baseRevision || ops.isDirty(saved, remote);
        if (remoteChanged) {
          adopt(remote);
          renderConflict();
          renderDraftUI();
        }
      } else if (remote.revision !== baseRevision || ops.isDirty(saved, remote)) {
        latestRemote = remote;
      }
    }
    const signature = signatureOfDetected();
    if (signature !== detectedSignature) {
      detectedSignature = signature;
      if (draft && !draggingId) renderDraftUI();
    }
    refreshButtons();
    updatePreview();
  }

  function signatureOfDetected() {
    return JSON.stringify(detectedAms().map((unit) => [unit.id, unit.label]));
  }

  function confirmLeave(name) {
    if (!draft) return true;
    if (getState().activeTab === "display" && name !== "display" && draftDirty()) {
      return askConfirm("当前显示布局有未保存修改，离开不会应用到 Flexbar（草稿仍会保留）。确定离开？");
    }
    return true;
  }

  function onTabSelected(name) {
    if (name === "display") {
      if (draft) { renderDraftUI(); updatePreview(); }
    }
  }

  function bind() {
    if (initialized) return;
    initialized = true;
    const source = $("display-preview-source");
    if (source) {
      for (const item of [{ id: "real", label: "真实状态（不可用时回退样例）" }, ...SAMPLE_META.map((meta) => ({ id: meta.id, label: `样例：${meta.label}` }))]) {
        const option = create("option", "", item.label);
        option.value = item.id;
        source.appendChild(option);
      }
      source.value = previewSource;
      on(source, "change", () => { previewSource = source.value; updatePreview(); });
    }
    const viewport = $("display-preview-viewport");
    // 全览画布自身 pointer-events:none；交互绑定在可见的定位条容器上，矩形仍取画布坐标。
    const overviewTrack = $("display-overview");
    on(viewport, "scroll", updatePreviewWindow, { passive: true });
    on(viewport, "pointerdown", startViewportPan);
    on(viewport, "pointermove", moveViewportPan);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      on(viewport, type, endViewportPan);
    }
    on(overviewTrack, "pointerdown", (event) => {
      const ratio = pointerRatio(event);
      if (ratio === null) return;
      minimapDragging = true;
      try { overviewTrack.setPointerCapture?.(event.pointerId); } catch { /* 忽略指针捕获失败。 */ }
      if (event?.preventDefault) event.preventDefault();
      scrollToRatio(ratio);
    });
    on(overviewTrack, "pointermove", (event) => {
      if (!minimapDragging) return;
      const ratio = pointerRatio(event);
      if (ratio !== null) scrollToRatio(ratio);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      on(overviewTrack, type, () => { minimapDragging = false; });
    }
    for (const value of PREVIEW_ZOOMS) {
      on($(`display-zoom-${value}`), "click", () => setPreviewZoom(value));
    }
    on($("display-group-enabled"), "click", () => setActiveGroup("enabled"));
    on($("display-group-hidden"), "click", () => setActiveGroup("hidden"));
    updateZoomButtons();
    on($("display-save-btn"), "click", () => { saveDraft().catch(() => {}); });
    on($("display-reset-btn"), "click", resetDefault);
    on($("display-discard-btn"), "click", discardDraft);
    on($("display-conflict-load"), "click", loadLatest);
    on($("display-conflict-overwrite"), "click", () => { overwriteDraft().catch(() => {}); });
    on($("display-add-ams-open"), "click", () => {
      const panel = $("display-add-ams-panel");
      if (!panel) return;
      panel.hidden = !panel.hidden;
      const addButton = $("display-add-ams-open");
      if (addButton) addButton.setAttribute("aria-expanded", String(!panel.hidden));
      const errorNode = $("display-add-error");
      if (errorNode) errorNode.hidden = true;
      if (!panel.hidden) renderAddDetected(detectedAms());
    });
    on($("display-ams-add-confirm"), "click", () => {
      const input = $("display-ams-manual-id");
      addAms(input ? input.value : "");
    });
    on($("display-ams-manual-id"), "keydown", (event) => {
      if (event?.key === "Enter") { if (event.preventDefault) event.preventDefault(); const input = $("display-ams-manual-id"); addAms(input ? input.value : ""); }
    });
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("beforeunload", (event) => {
        if (!draft || !draftDirty()) return;
        event.preventDefault();
        event.returnValue = "";
      });
      window.addEventListener("resize", () => applyPreviewScale({ preserveCenter: true }));
    }
    refreshButtons();
  }

  bind();

  return {
    onStatus,
    confirmLeave,
    onTabSelected,
    saveDraft,
    discardDraft,
    resetDefault,
    loadLatest,
    overwriteDraft,
    addAms,
    hasUnsaved: () => Boolean(draft && draftDirty()),
    get draft() { return draft; },
    get saved() { return saved; },
    get conflict() { return conflict; },
    get previewZoom() { return previewZoom; },
    get activeGroup() { return activeGroup; },
  };
}

module.exports = { createDisplayEditor };
