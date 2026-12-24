import { SYMBOLS, symStroke } from "../symbols";

// One alpha mask per circular glass action, then the symbols a glass knob slides over (IconChoice).
// Zero leaves the SVG fallback visible.
const names = ["leaf", "sunset", "cast", "monitor", "accessibility", "settings", "widgets",
  "noise-off", "noise-transparent", "noise-adaptive", "noise-cancel"];
export const discSlot = (name?: string) => name ? names.indexOf(name) + 1 : 0;
export const discCount = names.length;
/** Texels per icon: enough for a grown icon at 200% scaling. */
export const discPx = 192;
export const discStroke = 2.25;
export function discArt(name: string) {
  if (name === "wifi") return SYMBOLS["mb-wifi"];
  return SYMBOLS["cc-" + name] ?? SYMBOLS[name] ?? "";
}

// Rasterize once at high density, then let the GPU filter down to the actual pixel size.
export function discSheet() {
  const groups = names.map((name, i) => `<g transform="translate(${i * 24} 0)"${name.startsWith("noise-") ? ` stroke-width="${symStroke}"` : ""}>${discArt(name)}</g>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${discPx * discCount}" height="${discPx}"
    viewBox="0 0 ${24 * discCount} 24" fill="none" stroke="currentColor"
    stroke-width="${discStroke}" stroke-linejoin="round" stroke-linecap="round">${groups.join("")}</svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
