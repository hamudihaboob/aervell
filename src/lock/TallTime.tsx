// The lock screen's date and time: tall digits, or one small line with the time in bold beside the date.
// One set of numbers places both and changes over time, so the digits stretch, shrink and move in one piece.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { tokenMs } from "../ui";
import { reducedMotion } from "../ui/tokens";
import { speed } from "../ui/shellMotion";
import { ClockGlass } from "./clockGlass";
import { drawable, layout, MIDDLE, SMALL, TALL } from "./digits";
import { scene } from "./scene";

export type ClockMode = "tall" | "middle" | "line";
/** Layout units (--u): the date's line, the space under it, the space between time and date in one line. */
const DATE = 33, BELOW = 14, BESIDE = 9;
/** How small the digits get in one line: as high as the date's own digits. */
const SHRUNK = .122;
/** The glass canvas: room for the tallest clock and its shadow. */
const WIDE = 640, HIGH = 640, ABOVE = 20;
/** Picture px per CSS px behind the glass, and how far it reaches past the canvas. */
const SHARE = .5, MARGIN = 48;

type Place = { height: number; scale: number; x: number; y: number; date: number; plain: number };
/** Where the time and the date go, for a clock `room` wide and a date `date` wide. */
export function placeFor(mode: ClockMode, text: string, room: number, date: number): Place {
  const height = { tall: TALL, middle: MIDDLE, line: SMALL }[mode], scale = mode === "line" ? SHRUNK : 1, width = layout(text, height).width * scale;
  return mode === "line"
    ? { height, scale, x: (room - width - BESIDE - date) / 2, y: (DATE - height * scale) / 2, date: (width + BESIDE) / 2, plain: 1 }
    : { height, scale, x: (room - width) / 2, y: DATE + BELOW, date: 0, plain: 0 };
}
function mix(a: Place, b: Place, t: number) {
  const p = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v + (b[k as keyof Place] - v) * t])) as Place;
  // The time leaves the line first and enters it last, or it would grow across the date.
  p.y = DATE + BELOW + ((DATE - SMALL * SHRUNK) / 2 - DATE - BELOW) * p.plain ** 12;
  return p;
}

/** The glass bends the background of the .lock it stands in. */
export function TallTime({ text, date, mode, glass }: { text: string; date: string; mode: ClockMode; glass: boolean }) {
  const box = useRef<HTMLDivElement>(null), day = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef<Place | null>(null), last = useRef(mode), latest = useRef({ text, mode });
  latest.current = { text, mode };
  const run = useRef<(move: boolean) => void>(() => {});
  const [failed, setFailed] = useState(false), drawn = drawable(text) && !failed;

  useLayoutEffect(() => {
    const el = box.current, label = day.current, slab = canvas.current, page = el?.closest<HTMLElement>(".lock");
    if (!drawn || !el || !label || !slab || !page) return;
    let shader: ClockGlass;
    try { shader = new ClockGlass(slab); } catch (e) { console.error("Clock drawing unavailable", e); setFailed(true); return; }
    const picture = new OffscreenCanvas(1, 1), pen = picture.getContext("2d")!;
    let raf = 0, begun = 0, until = 0, from: Place | null = null, seen = "";
    const frame = () => {
      raf = 0;
      const { text, mode } = latest.current, dpr = devicePixelRatio, r = el.getBoundingClientRect(), u = parseFloat(getComputedStyle(label).lineHeight) / DATE;
      const goal = placeFor(mode, text, r.width / u, label.offsetWidth / u), time = performance.now();
      const long = reducedMotion() || document.documentElement.dataset.pop === "Off" ? 0 : tokenMs("--d-lock") * speed();
      const t = from && long ? Math.min(1, (time - begun) / long) : 1;
      // As --e-out-quint.
      const p = now.current = t < 1 ? mix(from!, goal, 1 - (1 - t) ** 5) : goal;
      if (t === 1) from = null;
      label.style.translate = p.date ? `${p.date * u}px` : "";
      const w = Math.round(WIDE * u * dpr), h = Math.round(HIGH * u * dpr);
      if (slab.width !== w) slab.width = w;
      if (slab.height !== h) slab.height = h;
      // On whole device pixels, or the browser would blur it.
      const left = Math.round((r.x + r.width / 2) * dpr - w / 2) / dpr, top = Math.round((r.y - ABOVE * u) * dpr) / dpr;
      Object.assign(slab.style, { width: `${w / dpr}px`, height: `${h / dpr}px`, left: `${left - r.x}px`, top: `${top - r.y}px` });
      const behind = glass ? scene(page) : null, key = [behind?.key, left, top, w, h].join();
      if (behind && key !== seen) {
        seen = key;
        picture.width = Math.round((w / dpr + 2 * MARGIN) * SHARE);
        picture.height = Math.round((h / dpr + 2 * MARGIN) * SHARE);
        pen.setTransform(SHARE, 0, 0, SHARE, (MARGIN - left) * SHARE, (MARGIN - top) * SHARE);
        behind.paint(pen);
        shader.background(picture, MARGIN, SHARE);
      }
      shader.draw({ text, height: p.height, scale: p.scale * u * dpr, plain: glass ? p.plain : 1, x: (r.x + p.x * u - left) * dpr, y: (r.y + p.y * u - top) * dpr });
      if (from || time < until) raf = requestAnimationFrame(frame);
    };
    run.current = move => {
      if (move) { from = now.current; begun = performance.now(); }
      // The background behind the glass changes along with it, a cover a little later.
      if (glass) until = performance.now() + tokenMs("--d-lock") * speed() + 200;
      if (!raf) frame();
    };
    run.current(false);
    const again = () => run.current(false);
    const size = new ResizeObserver(again);
    size.observe(el);
    size.observe(label);
    const watch = new MutationObserver(again);
    if (glass) watch.observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "data-active", "data-ready"] });
    return () => {
      run.current = () => {};
      cancelAnimationFrame(raf);
      size.disconnect();
      watch.disconnect();
      shader.dispose();
    };
  }, [drawn, glass]);
  useLayoutEffect(() => { run.current(last.current !== mode); last.current = mode; }, [text, date, mode]);
  // The wallpaper arrives, then the screen fades in with it.
  useEffect(() => {
    const page = box.current?.closest(".lock"), again = (e: Event) => { if ((e.target as Element).matches(".lock, .lock-wall, .lock-backdrop, .lock-backdrop canvas")) run.current(false); };
    page?.addEventListener("transitionrun", again as EventListener);
    return () => page?.removeEventListener("transitionrun", again as EventListener);
  }, []);

  return <div ref={box} className="lock-clock" data-mode={mode} data-text={!drawn || undefined}>
    <span ref={day} className="lock-date">{date}</span>
    <time aria-label={text}>{drawn ? <canvas key={String(glass)} ref={canvas} aria-hidden /> : text}</time>
  </div>;
}
