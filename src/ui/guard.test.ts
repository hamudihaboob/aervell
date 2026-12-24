import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { countRaw, scan } from "./guard";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const ALLOWLIST = fileURLToPath(new URL("./guard-allowlist.json", import.meta.url));

it("counts raw values by kind in CSS", () => {
  expect(countRaw(".a{color:#fff;transition:opacity 150ms cubic-bezier(.2,.8,.2,1);border-radius:6px;font-size:12px}", "css"))
    .toEqual({ colour: 1, duration: 1, curve: 1, radius: 1, fontSize: 1 });
});

it("ignores tokens, comments and zero durations", () => {
  expect(countRaw("/* 150ms #fff */ .a{color:var(--c-fg);transition-delay:0s}", "css"))
    .toEqual({ colour: 0, duration: 0, curve: 0, radius: 0, fontSize: 0 });
});

it("counts only string literals in TS", () => {
  expect(countRaw('const ms = 150; el.style.color = "#0a84ff"; const t = `200ms`;', "ts"))
    .toMatchObject({ colour: 1, duration: 1 });
});

it("no file has more raw values than the allowlist", () => {
  const now = scan(SRC), allowed = JSON.parse(readFileSync(ALLOWLIST, "utf8"));
  for (const [file, kinds] of Object.entries(now))
    for (const [kind, n] of Object.entries(kinds))
      expect(n, `${file} ${kind}: use a token from src/ui/tokens.css`).toBeLessThanOrEqual(allowed[file]?.[kind] ?? 0);
});

it("the allowlist is lowered when raw values are removed", () => {
  const now = scan(SRC), allowed = JSON.parse(readFileSync(ALLOWLIST, "utf8"));
  for (const [file, kinds] of Object.entries(allowed))
    for (const [kind, n] of Object.entries(kinds as Record<string, number>))
      expect(n, `${file} ${kind}: lower the allowlist to ${now[file]?.[kind] ?? 0}`).toBe(now[file]?.[kind] ?? 0);
});

it("guards inline React sizes, including numeric px, without counting token references", () => {
  expect(countRaw('style={{borderRadius: "9px", fontSize: 13, borderTopLeftRadius: 4}}', "tsx"))
    .toMatchObject({ radius: 2, fontSize: 1 });
  expect(countRaw('style={{borderRadius: "var(--r-md)", fontSize: size}}', "tsx"))
    .toMatchObject({ radius: 0, fontSize: 0 });
});

it("screens use the shared buttons, icons, switches and sliders", () => {
  for (const file of readdirSync(SRC, { recursive: true }) as string[]) {
    const path = file.replace(/\\/g, "/");
    if (path.startsWith("ui/") || !path.endsWith(".tsx") || path.includes(".test.")) continue;
    const source = readFileSync(join(SRC, file), "utf8");
    expect(source, path).not.toMatch(/<button\b|<Sym\b|<input\b[^>]*type="range"|@radix-ui\/react-(?:slider|switch)/);
  }
});

it("keeps shell animation calls and structural layers in the shared kit", () => {
  const files = ["App.tsx", "topbar/TopBar.tsx", "panel/Panel.tsx", "panel/BarMenus.tsx",
    "panel/Quick.tsx", "panel/DockMenu.tsx", "panel/Calendar.tsx", "panel/Tray.tsx"];
  for (const file of files) {
    const source = readFileSync(join(SRC, file), "utf8");
    expect(source, file).not.toMatch(/\.animate\(|className="(?:control-face|lift)"|<DockBody\b|prefers-reduced-motion/);
  }
});
