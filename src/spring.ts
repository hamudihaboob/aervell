/** Normalized travel, units per second, response in seconds, damping as a ratio to critical. */
export type State = { x: number; v: number };
export type Spring = { response: number; ratio: number };
export const BALANCED: Spring = { response: .28, ratio: .85 };

/** Closed form of x'' + 2ζωx' + ω²(x - goal) = 0. No fixed refresh rate or time step. */
export function solve({ x, v }: State, goal: number, t: number, { response, ratio }: Spring): State {
  if (t <= 0) return { x, v };
  const w = 2 * Math.PI / response, a = ratio * w, d = x - goal;
  const b = w * Math.sqrt(Math.abs((1 - ratio) * (1 + ratio)));
  let C: number, S: number;
  if (ratio === 1) {
    C = Math.exp(-a * t);
    S = t * C;
  } else if (ratio < 1) {
    const decay = Math.exp(-a * t);
    C = decay * Math.cos(b * t);
    S = decay * Math.sin(b * t) / b;
  } else {
    // Separate real roots avoid overflow. expm1 retains accuracy near critical damping.
    const slow = Math.exp(-w * w * t / (a + b));
    C = slow * (1 + Math.exp(-2 * b * t)) / 2;
    S = -slow * Math.expm1(-2 * b * t) / (2 * b);
  }
  return { x: goal + d * C + (v + a * d) * S, v: v * C - (w * w * d + a * v) * S };
}
