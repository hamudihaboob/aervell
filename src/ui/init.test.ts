import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { initUi } from "./init";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

it("initUi declares the surface and window on the root", () => {
  const root = { dataset: {} as DOMStringMap } as HTMLElement;
  initUi("solid", "settings", root);
  expect(root.dataset.surface).toBe("solid");
  expect(root.dataset.window).toBe("settings");
});

// The Start menu window's ground is the settings palette (settings.css); its glass panel marks itself glass.
const ENTRIES = {
  "../main.tsx": ["glass", "dock"],
  "../panel/main.tsx": ["glass", "panel"],
  "../menu/main.tsx": ["solid", "menu"],
  "../settings/main.tsx": ["solid", "settings"],
  "../topbar/main.tsx": ["bar", "topbar"],
  "../lock/main.tsx": ["glass", "lock"],
  "../island/main.tsx": ["glass", "island"],
};

it("every entry imports tokens.css first and calls initUi", () => {
  for (const [path, [surface, win]] of Object.entries(ENTRIES)) {
    const src = read(path);
    expect(src.match(/import "([^"]+\.css)"/)?.[1], path).toMatch(/ui\/tokens\.css$/);
    expect(src, path).toContain(`initUi("${surface}", "${win}")`);
    expect(src.indexOf("initUi("), path).toBeLessThan(src.indexOf("createRoot("));
  }
});

it("menu keeps settings.css before menu.css", () => {
  const src = read("../menu/main.tsx");
  expect(src.indexOf('"../settings/settings.css"')).toBeGreaterThan(0);
  expect(src.indexOf('"../settings/settings.css"')).toBeLessThan(src.indexOf('"./menu.css"'));
});
