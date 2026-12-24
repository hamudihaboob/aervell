import { timing, reducedMotion } from "../ui/tokens";
/** The pop of everything that grows out of the dock (its panels, the Taskbar Studio logo), as set in
 *  General > Motion: "Balanced", "Jelly" (Liquid Glass style), "Smooth" or "Off". Times in ms at 100 % speed.
 *
 *  Jelly: two damped springs, one per axis. The axis away from the dock leads, so the glass stretches
 *  out of the pill first, then the other axis swings past while the first settles back (a squash),
 *  and both settle. The wobble (0..1) sets how far each overshoots: 0 none, 0.5 about 5 %, 1 about 10 %. */
import { BALANCED, solve, type State } from "../spring";
import type { PopStyle } from "../design-tokens";

/** When each axis peaks (the same at every wobble). */
const LEAD_PEAK = timing.lead, LAG_PEAK = timing.lag;
/** Smooth: an even ease-out, no overshoot. */
export const SMOOTH_MS = timing.smooth;

/** Damping for an overshoot of `wobble` x 10 % of the travel. */
function zeta(wobble: number): number {
  const l = Math.log(Math.max(0.001, 0.1 * Math.min(1, Math.max(0, wobble))));
  return -l / Math.sqrt(Math.PI * Math.PI + l * l);
}

/** Progress 0..1 (past 1 while it overshoots) of a damped spring released at 0 that peaks at `peak`. */
function spring(t: number, peak: number, z: number): number {
  if (t <= 0) return 0;
  const response = 2 * peak * Math.sqrt(1 - z * z) / 1000;
  return solve({ x: 0, v: 0 }, 1, t / 1000, { response, ratio: z }).x;
}

/** When the jelly is taken as settled: the slower axis is within 0.2 % of open. */
export function jellyEnd(wobble = 0.5): number {
  const z = zeta(wobble), k = z / Math.sqrt(1 - z * z);
  return Math.ceil(Math.log(Math.sqrt(1 + k * k) / 0.002) / (k * Math.PI / LAG_PEAK));
}

/** [away from the dock, along the dock] progress `t` ms after the pop starts. */
export function jelly(t: number, wobble = 0.5): [number, number] {
  const z = zeta(wobble);
  return t >= jellyEnd(wobble) ? [1, 1] : [spring(t, LEAD_PEAK, z), spring(t, LAG_PEAK, z)];
}

/** Smooth: ease-out cubic, both axes together. */
export function smooth(t: number): number {
  return t >= SMOOTH_MS ? 1 : t <= 0 ? 0 : 1 - (1 - t / SMOOTH_MS) ** 3;
}

/** The pop as this page's settings have it: style, wobble, speed, and its length in real ms (0 when off). */
function popNow() {
  const root = document.documentElement;
  const style = (root.dataset.pop ?? "Balanced") as PopStyle;
  const speed = parseFloat(root.style.getPropertyValue("--speed")) || 1;
  const wobble = parseFloat(root.style.getPropertyValue("--pop-wobble"));
  const w = Number.isFinite(wobble) ? wobble : 0.5;
  const off = style === "Off" || reducedMotion();
  const spring = {
    response: parseFloat(root.style.getPropertyValue("--spring-response")) || BALANCED.response,
    ratio: parseFloat(root.style.getPropertyValue("--spring-ratio")) || BALANCED.ratio,
  };
  const ms = style === "Smooth" ? SMOOTH_MS : jellyEnd(w);
  return { style, speed, w, off, spring, ms: off ? 0 : ms * speed };
}

export { cssMs, motionMs } from "../ui/tokens";

// On a React layout-effect reversal, hand off position and wall-clock velocity
// to the next segment on this element only. A later fresh open starts at rest.
const interrupted = new WeakMap<HTMLElement, State>();

export function playPop(el: HTMLElement, opening: boolean, sideways: boolean, onFrame?: () => void): () => void {
  const { style, speed, w, off, spring, ms } = popNow();
  if (off || (!opening && style !== "Balanced")) return () => {};
  const from = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pop-from")) || (style === "Balanced" ? .94 : .4);
  const transition = el.style.transitionProperty;
  el.style.transitionProperty = "margin, opacity";
  if (style === "Balanced") {
    const start = performance.now(), goal = Number(opening);
    const prev = interrupted.get(el);
    interrupted.delete(el);
    const initial = prev ? { x: prev.x, v: prev.v * speed } : { x: 1 - goal, v: 0 };
    const sample = (now: number) => solve(initial, goal, Math.max(0, now - start) / (1000 * speed), spring);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0;
    const frame = (now: number) => {
      const { x, v } = sample(now);
      const done = reduced.matches || (Math.abs(goal - x) < .0001 && Math.abs(v) < .001);
      el.style.transform = done ? "" : "scale(" + (from + (1 - from) * x) + ")";
      onFrame?.();
      if (done) {
        raf = 0;
        el.style.transitionProperty = transition;
      } else raf = requestAnimationFrame(frame);
    };
    frame(start);
    return () => {
      if (!raf) return;
      cancelAnimationFrame(raf);
      const { x, v } = sample(performance.now());
      const state = { x, v: v / speed };
      interrupted.set(el, state);
      queueMicrotask(() => { if (interrupted.get(el) === state) interrupted.delete(el); });
      el.style.transform = "";
      el.style.transitionProperty = transition;
    };
  }
  const end = ms / speed;
  const pose = (t: number) => {
    const [lead, lag] = (style === "Smooth" ? [smooth(t), smooth(t)] : jelly(t, w)).map((p) => from + (1 - from) * p);
    el.style.transform = t >= end ? "" : sideways ? `scale(${lead}, ${lag})` : `scale(${lag}, ${lead})`;
    onFrame?.();
  };
  pose(0);
  const t0 = performance.now();
  let raf = 0;
  const frame = (now: number) => {
    const t = (now - t0) / speed;
    pose(t);
    if (t < end) raf = requestAnimationFrame(frame);
    else el.style.transitionProperty = transition;
  };
  raf = requestAnimationFrame(frame);
  return () => { cancelAnimationFrame(raf); el.style.transform = ""; el.style.transitionProperty = transition; };
}
