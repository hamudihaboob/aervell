import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (selector: string) => css.match(new RegExp(`\\[data-surface="${selector}"\\]\\s*\\{([^}]*)\\}`))?.[1] ?? "";

// Roles each surface uses today: glass = panel and menu palettes, solid = settings, bar = top bar.
const ROLES = {
  glass: ["fg", "fg-2", "fg-3", "hover", "separator", "track", "module", "module-hover", "accent", "danger", "focus", "today"],
  solid: ["fg", "fg-2", "hover", "separator", "track", "module", "accent", "on-accent", "danger", "focus"],
  bar: ["fg", "hover", "pressed"],
};

it("defines every colour role for glass, solid and bar", () => {
  for (const [surface, roles] of Object.entries(ROLES))
    for (const role of roles) expect(block(surface), `${surface} --c-${role}`).toMatch(new RegExp(`--c-${role}:`));
});

it("every duration token is in ms", () => {
  const values = [...css.matchAll(/--d-[\w-]+:\s*([^;]+);/g)].map((m) => m[1].trim());
  expect(values.length).toBeGreaterThan(5);
  for (const v of values) expect(v).toMatch(/^\d*\.?\d+ms$/);
});

it("keeps the five shared motion steps", () => {
  for (const step of ["--d-instant: 90ms", "--d-fast: 150ms", "--d-base: 220ms", "--d-pop: 340ms", "--d-fold: 260ms"]) expect(css).toContain(step);
});

it("does not hard-code settings variables", () => {
  for (const name of ["--surface-corner:", "--inset-corner:", "--speed:", "--spring-", "--glass-opacity:", "--solid-opacity:", "--pop-wobble:"])
    expect(css).not.toContain(name);
});

it("reads token times and icon sizes for TS", async () => {
  const { cssMs, tokenMs, ICON } = await import("./tokens");
  expect(cssMs("150ms")).toBe(150);
  expect(cssMs(".3s")).toBe(300);
  const values: Record<string, string> = { "--d-fast": "150ms", "--speed": "2" };
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (n: string) => values[n] ?? "" }));
  expect(tokenMs("--d-fast", {} as Element)).toBe(300);
  vi.unstubAllGlobals();
  expect(ICON.md).toBe(14);
});
