import values from "virtual:studio-tokens";
// Typed read access to src/ui/tokens.css for TS (durations, icon sizes). The CSS stays the single source.

/** A CSS time in ms, in either unit: the build minifies `260ms` to `.26s`. */
export const cssMs = (v: string) => { const t = v.trim(), n = parseFloat(t) || 0; return t.endsWith("ms") ? n : t.endsWith("s") ? n * 1000 : n; };

/** A motion time variable (--fold-ms ...) of this page in real ms, at the Animation speed. */
export const motionMs = (name: string) =>
  cssMs(getComputedStyle(document.documentElement).getPropertyValue(name)) * (parseFloat(document.documentElement.style.getPropertyValue("--speed")) || 1);

/** A duration token in real ms, at the Animation speed (--speed) of `root`. */
export function tokenMs(name: `--d-${string}`, root: Element = document.documentElement): number {
  const style = getComputedStyle(root);
  return cssMs(style.getPropertyValue(name)) * (parseFloat(style.getPropertyValue("--speed")) || 1);
}

// Physics runs without a DOM in tests. Never read layout inside animation loops.
const constants = new Map<string, number>(values);
function constant(key: string) {
  const value = constants.get(key);
  if (value === undefined) throw new Error("Missing UI token --" + key);
  return value;
}
export const ICON = {
  back: constant("i-back"), bar: constant("i-bar"), transport: constant("i-transport"), art: constant("i-art"),
  sm: constant("i-sm"), md: constant("i-md"), lg: constant("i-lg"), xl: constant("i-xl"),
};
export const timing = {
  dockIn: constant("d-dock-in"), dockOut: constant("d-dock-out"), heading: constant("d-heading"),
  dockFollow: constant("d-dock-follow"),
  dockSettle: constant("d-launch") + constant("d-arrival-buffer"),
  dockRemove: constant("d-quit") + constant("d-departure-buffer"),
  bounce: constant("d-bounce"), pop: constant("d-pop"),
  lead: constant("d-jelly-lead"), lag: constant("d-jelly-lag"), smooth: constant("d-smooth"),
  tile: constant("d-tile"), row: constant("d-tile-row"), column: constant("d-tile-col"), limit: constant("d-tile-limit"),
  grid: constant("d-grid"), calendar: constant("d-page"), panel: constant("d-fold"), close: constant("d-fast"),
  left: constant("d-morph-left"), right: constant("d-morph-right"), enter: constant("d-highlight"),
  exit: constant("d-highlight-fade"), submenu: constant("d-fold-fade"),
  grace: constant("d-menu-grace"), intent: constant("d-menu-intent"),
};
export const SHADOW = {
  offset: constant("s-tile-offset"), inset: constant("s-tile-inset"), reach: constant("s-tile-reach"), alpha: constant("s-tile-alpha"),
};
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
