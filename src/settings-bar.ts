// The bar's view of the saved settings: glass shader parameters and the CSS variables the dock uses.
// Pure, so it can be tested without a window.

import { num, pick, surfaceStyle, type Settings } from "./design-tokens";
export { num, pick, surfaceStyle, type Settings } from "./design-tokens";
export type GlassParams = {
  refract: number; clarity: number; frost: number; rim: number; vibrancy: number; tint: number;
  tintRgb: [number, number, number]; radius: number; outline: boolean; clear: boolean; backdrop: boolean;
};

/** The "Calibrated" preset: the shader's original constants. */
export const DEFAULTS: GlassParams = {
  refract: 36.4, clarity: 0.644, frost: 0.2, rim: 1.05, vibrancy: 1.38, tint: 0.0236,
  tintRgb: [16, 18, 24], radius: 22, outline: true, clear: false, backdrop: true,
};

/** Hover strength from the Dock page's sliders (0-100 %, default 50 %): zoom is the icon's extra scale under
 *  the cursor, deform how far the glass bulges toward it. 50 % is the strength we settled on
 *  (2026-12-08), 100 % the original one before it was halved. */
export const MAX_ZOOM = 0.6;
export const hoverStrength = (s: Settings) => ({
  zoom: Math.round(num(s, "dock.zoom", 0, 100, 50) * MAX_ZOOM * 10) / 1000,
  deform: Math.round(num(s, "dock.bulge", 0, 100, 50) * 10) / 1000,
});
export const bool = (s: Settings, id: string, def: boolean) => (typeof s[id] === "boolean" ? (s[id] as boolean) : def);

/** The Dock's tile size in px (setting dock.size, 32-96, default 56). */
export const dockTile = (s: Settings) => num(s, "dock.size", 32, 96, 56);
/** Keep the icon pitch and outer side gutters. Height matches shell::dock_height. */
export const dockMetrics = (tile: number) => {
  const pad = Math.round(tile / 12), height = tile + 2 * pad;
  return { tile, body: Math.round(tile / 1.3), pad, height, radius: Math.round(height * 4) / 10 };
};
/** The Dock's corner, scaled by the Roundness setting (100 % is the macOS corner). */
const dockRadius = (s: Settings) => Math.round(dockMetrics(dockTile(s)).radius * surfaceStyle(s).percent) / 100;
/** An icon's scale at `d` px from the pointer: a raised cosine over 2.5 tiles, `zoom` extra at the peak. */
export const magnifyScale = (d: number, tile: number, zoom: number) => {
  const r = 2.5 * tile;
  return Math.abs(d) >= r ? 1 : 1 + zoom * (Math.cos(Math.PI * d / r) + 1) / 2;
};

export const glassParams = (s: Settings): GlassParams => ({
  ...DEFAULTS, radius: dockRadius(s), tintRgb: [...DEFAULTS.tintRgb],
});

export const POSITIONS = ["Bottom", "Top", "Left", "Right"] as const;
export type Position = (typeof POSITIONS)[number];
export const vertical = (pos: Position) => pos === "Left" || pos === "Right";
type Box = { left: number; top: number; width: number; height: number };

/** The cursor in a pill's frame: `along` the dock (CSS px; canvas-up y on vertical docks, which is what the
 *  shader's hov.z expects) and `across` it, -1 at the screen-edge rim to +1 at the inner rim. */
export function hoverPoint(pos: Position, x: number, y: number, r: Box, innerHeight: number) {
  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  if (vertical(pos)) {
    const t = (x - (r.left + r.width / 2)) / (r.width / 2);
    return { along: innerHeight - y, across: clamp(pos === "Left" ? t : -t) };
  }
  const t = (y - (r.top + r.height / 2)) / (r.height / 2);
  return { along: x, across: clamp(pos === "Top" ? t : -t) };
}

/** A pill's hit rectangle [x, y, w, h], grown by `extra` toward the screen interior (the magnify headroom). */
export function hitRect(pos: Position, r: Box, extra: number): number[] {
  switch (pos) {
    case "Top": return [r.left, r.top, r.width, r.height + extra];
    case "Left": return [r.left, r.top, r.width + extra, r.height];
    case "Right": return [r.left - extra, r.top, r.width + extra, r.height];
    default: return [r.left, r.top - extra, r.width, r.height + extra];
  }
}

/** CSS variables and data attributes for the bar page. */
export function barStyle(s: Settings, full = false) {
  return {
    height: dockMetrics(dockTile(s)).height,
    edge: full ? 0 : num(s, "general.edge", 0, 32, 4),
    radius: full ? 0 : dockRadius(s),
    accent: "rgba(255,255,255,.55)",
    full,
    pos: pick(s, "general.position", POSITIONS, "Bottom"),
  };
}

/** The system's date locale (undefined) and the 12/24-hour clock choice. */
export function timeFormat(s: Settings): { locale?: string; hour12?: boolean } {
  const clock = pick(s, "general.clock", ["Auto", "12-hour", "24-hour"] as const, "Auto");
  return { locale: undefined, hour12: clock === "Auto" ? undefined : clock === "12-hour" };
}

export type DockAppLike = { id?:string; name: string; running: boolean; pinned?: boolean; opened?: number };
/** Apps shown and their order. Pinned apps are the ones the backend lists first (`pinned`). */
export function arrangeApps<T extends DockAppLike>(s: Settings, apps: T[]): T[] {
  const shown = pick(s, "widgets.appsShown", ["Pinned and running", "Pinned", "Running"] as const, "Pinned and running");
  const order = pick(s, "widgets.appOrder", ["Pinned first", "As opened", "By name", "Custom"] as const, "Pinned first");
  const list = apps.filter((a) => (shown === "Pinned" ? a.pinned : shown === "Running" ? a.running : true));
  // Windows enumerates foreground windows first. Keep the latest window data
  // but use the dock's first-seen sequence for slots that have no saved rank.
  const byOpening = (a: T, b: T) => (a.opened ?? Number.MAX_SAFE_INTEGER) - (b.opened ?? Number.MAX_SAFE_INTEGER);
  if (order === "Custom" && Array.isArray(s["dock.order"])) {
    const saved = s["dock.order"] as string[];
    const rank = new Map(saved.map((id, i) => [id, i]));
    const position = (app: T) => rank.get(app.id ?? "") ?? saved.length;
    return list.sort((a, b) => position(a) - position(b) || byOpening(a, b));
  }
  if (order === "By name") return list.sort((a, b) => a.name.localeCompare(b.name) || byOpening(a, b));
  if (order === "As opened") return list.sort(byOpening);
  return list.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || byOpening(a, b));
}

// Sine ease-in-out over 220 ms at default speed: soft start and landing, peak only ~1.57x linear speed.
export function mergeProgress(elapsed: number, speed: number, reduced: boolean) {
  if (reduced) return 1;
  const t = Math.min(1, Math.max(0, elapsed * speed / 22000));
  return t >= 1 ? 1 : (1 - Math.cos(Math.PI * t)) / 2;
}

/** Width wobble per side after the pills split, in px: a ~2.5 px swing, one smaller swing back, settled in 450 ms. */
export function wobble(elapsed: number, speed: number, reduced: boolean) {
  if (reduced) return 0;
  const u = elapsed * speed / 45000;
  if (u <= 0 || u >= 1) return 0;
  return 4 * Math.exp(-4 * u) * Math.sin(4 * Math.PI * u);
}
