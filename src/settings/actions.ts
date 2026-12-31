import { designRanges } from "../design-tokens";
// One entry point for every control. A setting the app applies is saved through the backend
// (`set_setting`), which tells every window. An id nothing handles is a bug: it is logged, not shown.
// Wire an action (a button) with `handle("<feature id>", fn)`.
import { invoke } from "@tauri-apps/api/core";
import { applyDesign, followSettings } from "../design";
import { COMMANDS } from "./commands";

type Handler = (value?: unknown) => void;
const handlers = new Map<string, Handler>();
const listeners = new Set<(text: string) => void>();
/** Last value per feature id, so a setting shown in two places (Home and its page) agrees. */
const values = new Map<string, unknown>();
const watchers = new Map<string, Set<(v: unknown) => void>>();
const isTauri = "__TAURI_INTERNALS__" in window;

/** Setting ids the app applies. Only these are saved. */
export const APPLIED = new Set<string>([
  // The dock applies these live (src/settings-bar.ts, src/widgets).
  "general.menuSwitch", "general.barVisibility", "general.barBackground", "general.barStyle", "general.edge", "general.clock", "general.position", "general.visibility", "general.animSpeed",
  "general.popStyle", "general.popWobble", "general.springResponse", "general.springDamping",
  "general.finish", "general.clearTint", "general.tintedTint", "general.refraction", "general.blur",
  "general.ecoGlass", "general.glassOpacity", "general.solidOpacity", "general.roundness", "widgets.list", "widgets.networkDisplay", "widgets.appsShown", "widgets.appOrder", "widgets.appsOnDock", "widgets.volumeStep",
  "general.batterySaver", "dock.snap", "menu.captures", "desk.weatherCity", "desk.weatherPlace", "desk.tempUnit", "desk.rates", "desk.wallpaper", "desk.fpsMode", "desk.fps", "dock.special", "dock.folders", "dock.size", "dock.zoom", "dock.bulge",
  // Spotlight saves its pins and launch counts (src/menu).
  "menu.pins", "menu.usage",
  // The backend applies these (src-tauri/src/main.rs on_setting).
  "keys.win", "keys.winS", "keys.winA", "keys.winN", "keys.winB", "keys.altSpace", "general.windows", "general.everyScreen",
  "general.glassEveryScreen", "general.launchAtSignIn", "general.earPause", "dock.genie", "island.on", "island.style", "island.calendar", "lock.idle", "lock.exit", "lock.glassClock",
]);

/** Ids shown in two places that save one setting. None since the strip-down; kept for the rebuild. */
const ALIASES: Record<string, string> = {};
export const real = (id: string) => ALIASES[id] ?? id;

export const handle = (id: string, fn: Handler) => { handlers.set(id, fn); };
/** Listens for `say` messages (the settings toast). */
export const onSay = (fn: (text: string) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** A short message in the settings toast (recipe results and the like). */
export const say = (text: string) => listeners.forEach((l) => l(text));
export const valueOf = <T,>(id: string, fallback: T): T => (values.has(real(id)) ? (values.get(real(id)) as T) : fallback);

/** Calls `fn` whenever another window (or this one) changes `id`. */
export function onSetting(id: string, fn: (v: unknown) => void): () => void {
  const set = watchers.get(id) ?? new Set();
  set.add(fn);
  watchers.set(id, set);
  return () => { set.delete(fn); };
}

/** Fills the saved values before the first render and keeps them current. */
export async function loadSettings(): Promise<void> {
  if (!isTauri) return;
  await followSettings((settings, id) => {
    applyDesign(settings);
    if (id === undefined) {
      for (const [k, v] of Object.entries(settings)) values.set(k, v);
    } else {
      values.set(id, settings[id]);
      watchers.get(id)?.forEach(fn => fn(settings[id]));
    }
  }).ready;
}

/** `preview` broadcasts without saving (a slider while it is dragged). */
export function run(id: string, value?: unknown, opts?: { preview?: boolean }) {
  const key = real(id);
  if (value !== undefined) values.set(key, value);
  const fn = handlers.get(id) ?? handlers.get(key) ?? COMMANDS[id] ?? COMMANDS[key];
  if (fn) return fn(value);
  if (value !== undefined && APPLIED.has(key) && isTauri) {
    invoke("set_setting", { id: key, value, preview: opts?.preview ?? false }).catch((e) => console.error("set_setting", key, e));
    return;
  }
  if (!opts?.preview) console.warn("[unhandled setting]", key, value);
}

/** Reset preferences only. Leave pins, order and other personal data alone. */
export async function resetPreferences(visible:Record<string,unknown>) {
  const saved = isTauri ? await invoke<Record<string,unknown>>("get_settings") : Object.fromEntries(values);
  const defaults = {
    "general.launchAtSignIn":true, ...visible,
    ...Object.fromEntries(Object.entries(designRanges).map(([id,range])=>[id,range[2]])),
    "general.position":"Bottom", "general.visibility":"Always", "general.windows":"Reserve space",
    "general.everyScreen":true, "general.glassEveryScreen":true, "general.finish":"Clear",
    "general.popStyle":"Balanced", "dock.zoom":50, "dock.bulge":50,
    "widgets.appsShown":"Pinned and running", "widgets.appsOnDock":"Every screen",
    "widgets.appOrder":Array.isArray(saved["dock.order"]) ? "Custom" : "Pinned first",
    "widgets.volumeStep":5, "keys.win":"Start menu", "keys.winA":true, "keys.winN":true,
    "keys.winS":true, "keys.winB":true, "keys.altSpace":false,
  };
  for (const [id,value] of Object.entries(defaults)) {
    if (value === undefined) continue;
    if (isTauri && Object.hasOwn(saved,id) && saved[id]!==value) {
      await invoke("set_setting",{id,value,preview:false});
    }
    values.set(id,value);
  }
  say("Default settings restored");
}
