import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SYMBOLS } from "./symbols";
import { Icon } from "./settings/Icon";
import { Glyph } from "./widgets/Chip";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

// Every name the app asks for today (Phase 3.6 step 2 inventory).
const USED = ["search", "x", "plus", "circle-plus", "check", "chevron-up", "chevron-down", "chevron-left", "chevron-right",
  "down", "power", "house", "settings", "app-window", "layout-dashboard", "layout-grid", "panel-bottom", "panel-left",
  "keyboard", "bell", "user", "lock", "log-out", "file", "folder", "globe", "wifi", "offline", "ethernet", "bluetooth",
  "plane", "cast", "monitor", "moon", "leaf", "sunset", "sun", "volume", "volume-off", "accessibility", "battery",
  "charging", "timer", "music", "lyrics", "play", "pause", "next",
  // Desktop widgets (MacShell's Player, Batteries, Weather and Image)
  "previous", "laptop", "headphones", "mouse", "gamepad", "location", "photo", "cloud", "cloud-sun", "cloud-moon", "rain",
  "snow", "storm", "fog",
  "noise-off", "noise-cancel", "noise-transparent", "noise-adaptive"];

it("has an original symbol for every name in use", () => {
  for (const n of USED) expect(SYMBOLS[n], n).toMatch(/<(path|circle|rect|ellipse)/);
});

it("draws Icon and Glyph from the shared set at the regular stroke", () => {
  for (const html of [renderToStaticMarkup(<Icon name="wifi" />), renderToStaticMarkup(<Glyph name="wifi" />)]) {
    expect(html).toContain('stroke-width="1.75"');
    expect(html).toContain(SYMBOLS.wifi);
  }
  expect(renderToStaticMarkup(<Icon name="wifi" />)).toContain('class="icon"');
});

it("ships no Lucide paths or licence", () => {
  expect(existsSync(new URL("./settings/icons", import.meta.url))).toBe(false);
  for (const f of ["./settings/Icon.tsx", "./widgets/Chip.tsx"]) expect(read(f)).not.toMatch(/Lucide|<path d=/);
});

it("uses symbols instead of Segoe icon-font glyphs in the dock", () => {
  for (const f of ["./App.tsx", "./widgets/NowPlaying.tsx"]) expect(read(f)).not.toMatch(/[-]|\\uE[0-9A-F]{3}/i);
  expect(read("./styles.css")).not.toMatch(/^\.glyph \{/m);
});

it("only refers to names that exist", () => {
  const src = ["./App.tsx", "./widgets/NowPlaying.tsx", "./panel/Quick.tsx", "./widgets/System.tsx"].map(read).join("\n");
  for (const m of src.matchAll(/(?:name|icon)=\{?[^"}]*"([a-z0-9-]+)"(?:\s*:\s*"([a-z0-9-]+)")?/g))
    for (const n of [m[1], m[2]].filter(Boolean)) expect(SYMBOLS[n], n).toBeDefined();
});
