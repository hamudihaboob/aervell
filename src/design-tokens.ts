import { BALANCED } from "./spring";

/** Version 1 reads the original flat keys. Deriving tokens never rewrites the settings file. */
export type Settings = Record<string, unknown>;
export const num = (s: Settings, id: string, min: number, max: number, def: number) => {
  const v = s[id];
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
};

export const pick = <T extends string>(s: Settings, id: string, allowed: readonly T[], def: T): T =>
  allowed.includes(s[id] as T) ? (s[id] as T) : def;


export const FINISHES = ["Clear", "Tinted"] as const;
export const designRanges = {
  "general.clearTint": [0, 100, 15],
  "general.tintedTint": [0, 100, 65],
  "general.refraction": [0, 200, 100],
  "general.blur": [0, 200, 100],
  "general.glassOpacity": [0, 100, 100],
  "general.solidOpacity": [0, 100, 84],
  "general.roundness": [0, 26, 26],
  "general.animSpeed": [50, 200, 100],
  "general.springResponse": [200, 800, BALANCED.response * 1000],
  "general.springDamping": [55, 135, BALANCED.ratio * 100],
  "general.popWobble": [0, 100, 50],
} as const;
export const POP_STYLES = ["Balanced", "Jelly", "Smooth", "Off"] as const;
export type PopStyle = (typeof POP_STYLES)[number];

export const readDesignNumber = (s: Settings, id: keyof typeof designRanges) => {
  const [min, max, fallback] = designRanges[id];
  return num(s, id, min, max, fallback);
};

/** Tahoe corners at 100 %: panels 36 px, modules inset 12 px 24 px, a 72 px Dock
 *  29 px. The 44 px bar keeps its height, so its ends clamp to half of it. */
export const TAHOE = { panel: 36, pad: 12, dock: 29, bar: 44 } as const;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** A nested corner: the outer radius less the padding, never past half the short side. */
export const insetCorner = (outer: number, padding: number, short: number) =>
  Math.max(0, Math.min(outer - padding, short / 2));

/** Roundness is saved as 0-26 px (the old scale) and read as a percent of Tahoe: saved 26 is 100 %. */
export const surfaceStyle = (s: Settings) => {
  const [, max] = designRanges["general.roundness"];
  const scale = readDesignNumber(s, "general.roundness") / max;
  const radius = r2(TAHOE.panel * scale);
  return {
    glass: readDesignNumber(s, "general.glassOpacity") / 100,
    solid: readDesignNumber(s, "general.solidOpacity") / 100,
    percent: Math.round(scale * 100),
    radius,
    inset: r2(insetCorner(radius, TAHOE.pad, Infinity)),
    dock: r2(Math.min(TAHOE.dock * scale, TAHOE.bar / 2)),
  };
};

export function designTokens(s: Settings) {
  const speed = readDesignNumber(s, "general.animSpeed");
  return {
    version: 1, surface: surfaceStyle(s), speed, durationScale: 100 / speed,
    pop: pick(s, "general.popStyle", POP_STYLES, POP_STYLES[0]),
    spring: {
      response: readDesignNumber(s, "general.springResponse") / 1000,
      ratio: readDesignNumber(s, "general.springDamping") / 100,
    },
    wobble: readDesignNumber(s, "general.popWobble") / 100,
  } as const;
}
