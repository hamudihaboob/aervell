import { FINISHES, pick, readDesignNumber, type Settings } from "./design-tokens";

export function optics(s: Settings) {
  const finish = pick(s, "general.finish", FINISHES, "Clear");
  return {
    tint: readDesignNumber(s, finish === "Clear" ? "general.clearTint" : "general.tintedTint") / 100,
    blur: readDesignNumber(s, "general.blur") / 100,
    refract: readDesignNumber(s, "general.refraction") / 100,
  };
}

// A webview can own more than one lens (the Dock and its Network tooltip).
type Listener = (value: ReturnType<typeof optics>, eco: boolean) => void;
const listeners = new Set<Listener>();
let current = optics({}), eco = false;
export function watchOptics(fn: Listener) {
  listeners.add(fn);
  fn(current, eco);
  return () => { listeners.delete(fn); };
}
export function setOptics(settings: Settings) {
  const next = optics(settings);
  if (next.tint === current.tint && next.blur === current.blur && next.refract === current.refract) return current;
  current = next;
  listeners.forEach(fn => fn(current, eco));
  return current;
}
export function setEco(enabled: boolean) {
  if (eco === enabled) return;
  eco = enabled;
  listeners.forEach(fn => fn(current, eco));
}

export function shadeFor(_surface: "popup" | "dock", luma: number, tint: number) {
  const t = Math.min(1, Math.max(0, (luma - .14) / .72));
  return .13 + .38 * t * t * (3 - 2 * t) + .36 * tint;
}

/** Smooth luminance independently of texture uploads. A repeated target never restarts the clock. */
export class Adaptation {
  private from = .5;
  private to = .5;
  private start = 0;
  private duration = 0;
  private first = true;
  private tracking = false;
  get active() { return this.duration > 0; }

  target(value: number, now: number, reduced = false) {
    if (!this.first && !reduced && Math.abs(value - this.to) < .008) return;
    this.from = this.at(now);
    // A moving target needs a nonzero starting slope. A fresh change still eases in.
    this.tracking = this.active && (value - this.to) * (this.to - this.from) > 0;
    this.start = now;
    this.to = value;
    const delta = Math.abs(value - this.from);
    this.duration = this.first || reduced || delta < .008 ? 0 : delta > .3 ? 120 : 250;
    this.first = false;
  }

  /** Whether glass drawn at brightness `drawn` has to be drawn again: a step nobody sees waits, the last one never does. */
  due(now: number, drawn: number) {
    const value = this.at(now);
    return !this.active || Math.abs(value - drawn) >= .008;
  }

  at(now: number) {
    if (!this.duration || now >= this.start + this.duration) {
      this.duration = 0;
      return this.to;
    }
    const t = Math.max(0, (now - this.start) / this.duration);
    const blend = this.tracking ? 1 - (1 - t) ** 3 : t * t * (3 - 2 * t);
    return this.from + (this.to - this.from) * blend;
  }
}
