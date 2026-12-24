/** While the person moves a slider, and until what they set has reached the device, readings of the old
 *  value must not pull it back. */
export function hold(ms: number, now = () => performance.now()) {
  let until = -Infinity;
  return { touch: () => { until = now() + ms; }, drop: () => { until = -Infinity; }, free: () => now() >= until };
}

/** Volume lands at once. A monitor reports a new brightness only after a moment. */
export const HOLD = { volume: 300, brightness: 1200 };

type Levels = { volume: [number, boolean] | null; brightness: number | null };

/** The newer state, with the levels being set right now left as they are. */
export function take<T extends Levels>(old: T, next: Partial<T>, free: { volume: boolean; brightness: boolean }): T {
  const s = { ...old, ...next };
  if (!free.volume) s.volume = old.volume;
  if (!free.brightness) s.brightness = old.brightness;
  return JSON.stringify(s) === JSON.stringify(old) ? old : s;
}
