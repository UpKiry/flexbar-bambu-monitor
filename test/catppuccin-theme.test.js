const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { COLORS } = require("../src/display/custom-renderer");
const { BACKGROUNDS, FOREGROUNDS } = require("../src/display/key-renderer");

const ROOT = path.join(__dirname, "..");

test("网页后台使用 Catppuccin Mocha token，组件不残留硬编码旧配色", () => {
  const css = fs.readFileSync(path.join(ROOT, "com.upkiry.bambumonitor.plugin/resources/admin/style.css"), "utf8");
  const palette = {
    crust: "#11111b", mantle: "#181825", base: "#1e1e2e", surface0: "#313244",
    surface1: "#45475a", surface2: "#585b70", overlay0: "#6c7086", overlay1: "#7f849c",
    overlay2: "#9399b2", subtext0: "#a6adc8", subtext1: "#bac2de", text: "#cdd6f4",
    rosewater: "#f5e0dc", flamingo: "#f2cdcd", pink: "#f5c2e7", mauve: "#cba6f7",
    red: "#f38ba8", maroon: "#eba0ac", peach: "#fab387", yellow: "#f9e2af",
    green: "#a6e3a1", teal: "#94e2d5", sky: "#89dceb", sapphire: "#74c7ec",
    blue: "#89b4fa", lavender: "#b4befe",
  };
  for (const [name, hex] of Object.entries(palette)) {
    assert.ok(css.includes(`--ctp-${name}: ${hex};`), `缺少 Catppuccin Mocha ${name}`);
  }
  for (const mapping of [
    "--bg: var(--ctp-crust);", "--surface: var(--ctp-base);", "--accent: var(--ctp-mauve);",
    "--success: var(--ctp-green);", "--warning: var(--ctp-yellow);", "--danger: var(--ctp-red);",
    "--info: var(--ctp-blue);",
  ]) {
    assert.ok(css.includes(mapping), `缺少语义映射 ${mapping}`);
  }
  const componentRules = css.slice(css.indexOf("\n}\n", css.indexOf(":root {")) + 3);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(componentRules), false, "组件规则应只消费 token 或 color-mix，不直接写色值");
  assert.equal(/%23[0-9a-f]{6}/i.test(componentRules.replace("%239399b2", "")), false);
});

test("Flexbar Direct Draw 与普通按键采用 Catppuccin Mocha 色板", () => {
  assert.deepEqual(COLORS, {
    background: "#1e1e2e", foreground: "#cdd6f4", secondary: "#a6adc8",
    divider: "#313244", accent: "#cba6f7", green: "#a6e3a1", amber: "#f9e2af",
    red: "#f38ba8", stale: "#9399b2", alertBackground: "#3e2937",
  });
  assert.deepEqual(BACKGROUNDS, {
    muted: "#181825", normal: "#1e1e2e", positive: "#1e1e2e", warning: "#3a303d", critical: "#3d2a39",
  });
  assert.deepEqual(FOREGROUNDS, {
    muted: "#9399b2", normal: "#a6e3a1", positive: "#a6e3a1", warning: "#f9e2af", critical: "#f38ba8",
  });
});
