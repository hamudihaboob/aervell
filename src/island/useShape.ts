import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { solve, type Spring, type State } from "../spring";
import { PRESS, RELEASE, step, stretch, SWELL_X, SWELL_Y } from "../ui/gel";
import { speed } from "../ui/shellMotion";
import { cornersOf, pullOf, swellOf, WINDOW } from "./logic";

/** A little more travel in it than a button: the island is the thing that moves. */
const SPRING: Spring = { response: .38, ratio: .78 };
const JELLY = [SWELL_X, SWELL_Y, PRESS];
const rest = (x: number): State => ({ x, v: 0 });

export type Shape = { size: readonly [number, number]; shown: boolean; gap: number; floats: boolean; scale: number; over: boolean; pressed: boolean };

/** Springs the box to `size`, `gap` below the edge, or up out of the screen, and between notch and island. Under the pointer
 *  it swells and wobbles like the other buttons (ui/gel.ts). That is part of the outline and not a stretch of it, so the
 *  corners stay right. Nothing runs at rest. Returns what a grab calls with the pointer's way so far, and null to let go. */
export function useShape(box: RefObject<HTMLElement | null>, { size: [w, h], shown, gap, floats, scale, over, pressed }: Shape) {
  const at = useRef<State[] | null>(null), jelly = useRef([rest(0), rest(0), rest(0)]);
  const pulled = useRef([rest(0), rest(0)]), grab = useRef<readonly [number, number] | null>(null);
  const goals = useRef<number[]>([]), aims = useRef<number[]>([]), run = useRef<{ raf: number; last: number }>({ raf: 0, last: 0 });
  const draw = useRef(() => {});
  draw.current = () => {
    const el = box.current, still = !run.current.raf, px = devicePixelRatio;
    if (!el || !at.current) return;
    const [w, h, y, f] = at.current.map(s => s.x), float = Math.max(0, Math.min(1, f));
    const [sx, sy] = swellOf(jelly.current[0].x, jelly.current[1].x, jelly.current[2].x);
    // A notch stays at the edge it grows from and swells only sideways and down.
    // At rest its straight sides are on whole screen pixels, or they would look soft.
    const snap = (v: number) => still ? Math.round(v * px) / px : v;
    // A pull carries an island along and stretches it. A notch cannot leave the edge, so down it only grows longer.
    const [tugX, tugY] = pulled.current, [kx, ky] = stretch(tugX, tugY, w, h);
    const broad = (w + 2 * sx) * kx, tall = h + sy * (1 + float), long = tall * (1 + (ky - 1) * float) + Math.max(0, tugY.x) * (1 - float);
    const width = snap(broad), height = snap(long), { top, bottom, wide, bend } = cornersOf(height, float, scale);
    el.style.width = width + "px";
    el.style.height = height + "px";
    el.style.left = snap((WINDOW[0] - width) / 2 + tugX.x) + "px";
    el.style.top = snap(float ? y + (tugY.x - sy - (long - tall) / 2) * float : Math.min(0, y)) + "px";
    for (const [name, value] of Object.entries({ "--float": float, "--top": top + "px", "--foot": bottom + "px", "--wide": wide, "--bend": bend,
      // What is in it grows with it as one piece, about its middle, and no further than its tighter direction allows.
      "--even": Math.min(width / w, height / h), "--drop": (height - h) / 2 + "px" })) el.style.setProperty(name, String(value));
  };
  const go = useRef(() => {});
  go.current = () => {
    const factor = speed();
    if (!at.current || !factor) {
      at.current = goals.current.map(rest);
      jelly.current = JELLY.map(() => rest(0));
      pulled.current = [rest(0), rest(0)];
      draw.current();
      return;
    }
    if (run.current.raf) return;
    run.current.last = performance.now();
    const frame = (now: number) => {
      const rate = speed(), dt = Math.min(.05, Math.max(0, now - run.current.last) / 1000);
      if (!rate) { run.current.raf = 0; go.current(); return; }
      run.current.last = now;
      const spring = { ...SPRING, response: SPRING.response * rate };
      at.current = at.current!.map((s, i) => solve(s, goals.current[i], dt, spring));
      const moving = at.current.some((s, i) => Math.abs(s.x - goals.current[i]) > (i === 3 ? .005 : .1) || Math.abs(s.v) > (i === 3 ? .05 : 2));
      if (!moving) at.current = goals.current.map(rest);
      const wobbles = jelly.current.map((s, i) => step(s, aims.current[i], dt / rate, JELLY[i])).some(Boolean);
      const to = grab.current ?? [0, 0], hold = grab.current ? { response: .18 + 5e-4 * at.current[0].x, ratio: 1 } : RELEASE;
      const drags = pulled.current.map((s, i) => step(s, to[i], dt / rate, hold)).some(Boolean);
      run.current.raf = moving || wobbles || drags ? requestAnimationFrame(frame) : 0;
      draw.current();
    };
    run.current.raf = requestAnimationFrame(frame);
  };
  useLayoutEffect(() => {
    goals.current = [w, h, shown ? gap : -(h + 8), floats ? 1 : 0];
    aims.current = [Number(over), Number(over), Number(pressed)];
    go.current();
  }, [w, h, shown, gap, floats, scale, over, pressed]);
  useEffect(() => () => { cancelAnimationFrame(run.current.raf); run.current.raf = 0; }, []);
  return useRef((way: readonly [number, number] | null) => {
    if (!speed() || (!way && !grab.current)) return;
    grab.current = way && pullOf(...way);
    go.current();
  }).current;
}
