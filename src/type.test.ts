import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const SURFACES = ["./styles.css", "./menu/menu.css", "./panel/panel.css", "./settings/settings.css", "./widgets/network.css"];
// Icon-font rules move to the shared symbols in Phase 3.6 step 2.
const GLYPH_RULE = /Segoe Fluent|MDL2|Segoe UI Emoji|^\.np-(art|btn)\b|^\.glyph\b/;
const rules = (css: string) => css.split("}").map((r) => r.trim()).filter(Boolean);

it("defines Inter and the macOS text styles, weights and density once", () => {
  const css = read("./type.css");
  expect(css).toMatch(/@font-face\s*\{[^}]*font-family:\s*"Inter"[^}]*url\("\.\/fonts\/InterVariable\.woff2"\)/);
  const steps = { large: [26, 32], title1: [22, 26], title2: [17, 22], title3: [15, 20], body: [13, 16], callout: [12, 15], sub: [11, 14], caption: [10, 13] };
  for (const [name, [size, lh]] of Object.entries(steps)) {
    expect(css).toContain(`--text-${name}: ${size}px;`);
    expect(css).toContain(`--lh-${name}: ${lh}px;`);
    const track = (-0.0223 + 0.185 * Math.exp(-0.1745 * size)).toFixed(4);
    expect(css).toContain(`--track-${name}: ${track}em;`);
  }
  for (const [name, w] of [["regular", 400], ["semibold", 600], ["bold", 700]] as const) expect(css).toContain(`--weight-${name}: ${w};`);
  for (const [name, px] of [["menu", 22], ["sidebar", 28], ["setting", 36]] as const) expect(css).toContain(`--row-${name}: ${px}px;`);
});

it("loads the shared type in every window", () => {
  for (const entry of ["./main.tsx", "./menu/main.tsx", "./panel/main.tsx", "./settings/main.tsx"]) {
    expect(read(entry), entry).toMatch(/import "(\.\.\/|\.\/)type\.css";/);
  }
});

it("sets text in Inter on the ramp everywhere, leaving icon glyphs for step 2", () => {
  for (const path of SURFACES) {
    const css = read(path);
    expect(css, path).not.toMatch(/"Geist"|"Segoe UI Variable|font:[^;]*"Segoe UI", sans-serif/);
    for (const rule of rules(css)) {
      if (GLYPH_RULE.test(rule)) continue;
      expect(rule, `${path}: ${rule.slice(0, 60)}`).not.toMatch(/font(-size)?:[^;]*\b\d+px/);
    }
  }
});

it("uses macOS density for menu items, the Settings sidebar and Settings rows", () => {
  const menu = rules(read("./menu/menu.css")).find((r) => r.startsWith(".popup-item {"))!;
  expect(menu).toContain("height: var(--row-menu)");
  const settings = rules(read("./settings/settings.css"));
  expect(settings.find((r) => r.startsWith(".nav-item {"))).toContain("height: var(--row-sidebar)");
  expect(settings.find((r) => r.startsWith(".row {"))).toContain("min-height: var(--row-setting)");
});
