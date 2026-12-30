import { gridOf, storedWidgets, type Placed } from "../desk/layout";
import { PAGES } from "./features";

export type Screen = [device: string, width: number, height: number];
type Settings = Record<string, unknown>;
type Tile = Omit<Placed, "id" | "src">;
export type Preset = { version: 1; options: Settings; screens: Tile[][] };

// An allowlist, independent of the settings file. Never include paths, account data or device ids.
const keys = ["dock.size", "dock.special", "general.edge", "general.visibility", "general.barVisibility",
  "general.barBackground", "island.on", "island.style", "lock.glassClock"];
const features = PAGES.flatMap(p => p.sections.flatMap(s => s.features));
const kinds = ["clock", "calendar", "weather", "player", "notes", "reminders", "batteries", "stocks", "photos", "image"];
function invalid(): never { throw new Error("Invalid desktop preset"); }

function options(s: Settings, defaults: boolean) {
  return Object.fromEntries(keys.map(key => {
    const c = features.find(f => f.id === key)!.control;
    const fallback = c.kind === "toggle" ? !!c.on : "value" in c ? c.value : undefined;
    const v = defaults ? s[key] ?? fallback : s[key];
    const valid = c.kind === "choice" ? typeof v === "string" && c.options.includes(v)
      : c.kind === "toggle" ? typeof v === "boolean"
      : c.kind === "slider" && typeof v === "number" && Number.isInteger(v) && v >= c.min && v <= c.max;
    if (!valid) invalid();
    return [key, v];
  }));
}

function tiles(value: unknown): Tile[] {
  if (!Array.isArray(value) || value.length > 128) invalid();
  return value.map(({ kind, size, style, col, row }) => {
    if (!kinds.includes(kind) || !["small", "medium", "large"].includes(size)
      || !["glass", "dark", "light"].includes(style)
      || ![col, row].every(n => Number.isInteger(n) && n >= 0 && n < 256)) invalid();
    return { kind, size, style, col, row };
  });
}

export function parsePreset(text: string): Preset {
  const data = JSON.parse(text);
  if (data?.version !== 1 || !Array.isArray(data.screens) || !data.screens.length || data.screens.length > 16) invalid();
  return { version: 1, options: options(data.options, false), screens: data.screens.map(tiles) };
}

const keyOf = (device: string) => "desk.widgets." + device;

export function makePreset(s: Settings, screens: Screen[]): Preset {
  return { version: 1, options: options(s, true), screens: screens.map(([device, w, h]) =>
    tiles(storedWidgets(s[keyOf(device)], gridOf(w, h)))) };
}

export function changes(preset: Preset, s: Settings, screens: Screen[]): Settings {
  const result = { ...preset.options };
  screens.slice(0, preset.screens.length).forEach(([device], i) => {
    const key = keyOf(device);
    const previous: Placed[] = Array.isArray(s[key]) ? [...s[key] as Placed[]] : [];
    result[key] = preset.screens[i].map(tile => {
      const match = previous.findIndex(p => p.kind === tile.kind);
      const local = match < 0 ? undefined : previous.splice(match, 1)[0];
      return { ...tile, id: local?.id ?? crypto.randomUUID(), ...(local?.src ? { src: local.src } : {}) };
    });
  });
  return result;
}
