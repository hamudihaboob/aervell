import { setOptics } from "./optics";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { designTokens, type Settings } from "./design-tokens";

type Change = (id: string, value: unknown) => void;
const subscribe = (change: Change) =>
  listen<{ id: string; value: unknown }>("settings:changed", ({ payload }) => change(payload.id, payload.value));

/** One subscription per webview. Register first so a delayed snapshot cannot undo a preview. */
export function followSettings(
  publish: (settings: Settings, changedId?: string) => void,
  watch = subscribe,
  read = () => invoke<Settings>("get_settings"),
) {
  let closed = false;
  let stop: (() => void) | undefined;
  let current: Settings | undefined;
  const pending: Settings = Object.create(null);
  const ready = (async () => {
    stop = await watch((id, value) => {
      if (closed) return;
      if (!current) { pending[id] = value; return; }
      current = { ...current, [id]: value };
      publish(current, id);
    }).catch(error => { console.error("Settings subscription failed", error); return undefined; });
    if (closed) { stop?.(); return; }
    const saved = await read().catch(error => { console.error("Settings load failed", error); return {}; });
    if (closed) return;
    current = { ...saved, ...pending };
    publish(current);
  })();
  return { ready, dispose() {
    if (closed) return;
    closed = true;
    stop?.();
  } };
}

/** Keep material and motion values synchronized before a popup shader reads its corner. */
export function applyDesign(
  settings: Settings,
  root = document.documentElement,
  notifyCorner: () => void = () => window.dispatchEvent(new Event("surface-corner")),
) {
  const d = designTokens(settings);
  const lens = setOptics(settings);
  const set = (name: string, value: string) => {
    if (root.style.getPropertyValue(name) === value) return false;
    root.style.setProperty(name, value);
    return true;
  };
  if (root.dataset.pop !== d.pop) root.dataset.pop = d.pop;
  set("--glass-blur", String(lens.blur));
  set("--glass-opacity", String(d.surface.glass));
  set("--solid-opacity", String(d.surface.solid));
  set("--speed", String(d.durationScale));
  set("--spring-response", String(d.spring.response));
  set("--spring-ratio", String(d.spring.ratio));
  set("--pop-wobble", String(d.wobble));
  const inset = set("--inset-corner", d.surface.inset + "px");
  if (set("--surface-corner", d.surface.radius + "px") || inset) notifyCorner();
}
