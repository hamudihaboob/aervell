import { rubberBand } from "../ui/gel";

// What the Dynamic Island shows and its timer.

/** Milliseconds. `end` is set while it runs; `left` is what a paused one still has (0: not started). */
export type Timer = { length: number; end: number | null; left: number };
export const IDLE: Timer = { length: 10 * 60_000, end: null, left: 0 };

export const start = (t: Timer, now: number): Timer => ({ ...t, end: now + (t.left || t.length), left: 0 });
export const left = (t: Timer, now: number) => t.end === null ? t.left : Math.max(0, t.end - now);
export const pause = (t: Timer, now: number): Timer => ({ ...t, end: null, left: left(t, now) });

/** A second shows until it is over. */
export function timeLabel(ms: number) {
  const s = Math.ceil(ms / 1000), two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** The stored timer. One that ended more than a minute ago is no news any more. */
export function load(text: string | null, now: number): Timer {
  try {
    const t = JSON.parse(text ?? "") as Timer;
    if (!(t.length > 0) || !(t.left >= 0) || !(t.end === null || t.end > 0)) return IDLE;
    return t.end !== null && t.end < now - 60_000 ? { ...IDLE, length: t.length } : t;
  } catch { return IDLE; }
}

export type Page = "shelf" | "music" | "timer" | "controls" | "airpods" | "download" | "event";
export type NoticeKind = "volume" | "note" | "battery" | "done" | "airpods" | "quiet" | "download" | "saved" | "event";
export type View = "shelf" | "rest" | "music" | "timer" | "both" | NoticeKind | `open-${Page}`;

/** Music and a timer keep the small island. A download or an appointment stays only where neither is; it was announced once. */
export function viewOf(s: { open: Page | null; notice: NoticeKind | null; music: boolean; timer: boolean; download?: boolean; event?: boolean; shelf?: boolean }): View {
  if (s.notice === "done") return "done";
  if (s.open) return `open-${s.open}`;
  if (s.notice) return s.notice;
  return s.music ? s.timer ? "both" : "music" : s.timer ? "timer" : s.download ? "download" : s.event ? "event" : s.shelf ? "shelf" : "rest";
}

/** SIZE in src-tauri/src/island.rs, CSS px. */
export const WINDOW = [460, 300] as const;
export const SIZE: Record<View, readonly [number, number]> = {
  shelf: [148, 24], "open-shelf": [380, 240],
  rest: [120, 24], music: [176, 24], timer: [148, 24], both: [176, 24],
  volume: [232, 38], battery: [232, 38], note: [360, 64], done: [348, 64],
  airpods: [232, 38], quiet: [232, 38], download: [232, 38], event: [232, 38], saved: [360, 64],
  "open-music": [380, 186], "open-timer": [380, 186], "open-controls": [380, 156], "open-airpods": [380, 174], "open-download": [380, 146], "open-event": [380, 140],
};
/** An iPhone's (393 x 852 pt), 1 pt as 1 px. Apple's Live Activities guideline: 52.33 x 36.67 on each side of the camera,
 *  open 371 x 84 to 160, here more by the row that changes the page. The camera's own 126 x 37 is measured by others, Apple does not give it. Widths are even here. */
export const FLOATING: Record<View, readonly [number, number]> = {
  shelf: [188, 37], "open-shelf": [372, 240],
  rest: [126, 37], music: [230, 37], timer: [230, 37], both: [230, 37],
  volume: [230, 37], battery: [230, 37], note: [372, 84], done: [372, 84],
  airpods: [230, 37], quiet: [230, 37], download: [230, 37], event: [230, 37], saved: [372, 84],
  "open-music": [372, 186], "open-timer": [372, 186], "open-controls": [372, 160], "open-airpods": [372, 178], "open-download": [372, 152], "open-event": [372, 146],
};
const LYRICS = 62;
/** How large the island is on a 1080 px high screen, as a share of an iPhone's. The one value to change its size.
 *  1 looked too big. */
const SHARE = .75;
/** A screen's scale from its shorter side in CSS px, so Windows' display scaling counts too. */
export const scaleFor = (side: number) => Math.max(.65, Math.min(.85, SHARE * side / 1080));
/** What opens shrinks less, or its small text could not be read. */
export const openScale = (scale: number) => 1 - .6 * (1 - scale);
export const isPill = (view: View) => FLOATING[view][1] === 37;

export function sizeOf(view: View, lyrics: boolean, floats: boolean, scale = 1): readonly [number, number] {
  const [w, h] = (floats ? FLOATING : SIZE)[view], tall = view === "open-music" && lyrics ? h + LYRICS : h;
  return floats ? [2 * Math.round(w * scale / 2), Math.round(tall * scale)] : [w, tall];
}
/** An island's gap to the screen's top edge. An iPhone has 11, but here that would hang further over the windows. */
export const GAP = 6;

/** The outline's corners at height `h`. `float` 0: a notch, square where it meets the edge. 1: an island. `wide` is how much
 *  further a corner reaches along the island than up it, `bend` CSS's superellipse(). A pill has the app's long button ends
 *  (--r-cap-long, --cap-shape), a panel the widgets' corner (--desk-shape), and in between it goes from one to the other, so
 *  the curve always runs into the straight side without a kink. */
export function cornersOf(h: number, float: number, scale = 1) {
  // On that curve 61 looks as round as an iPhone's 44.
  const most = 61 * scale, round = Math.min(most, h / 2), foot = Math.min(24, h * .42);
  const tall = Math.max(0, Math.min(1, (round / most - .3) / .7));
  return { top: round * float, bottom: foot + (round - foot) * float, wide: 1 + .2 * (1 - tall) * float, bend: 1.17 + .38 * tall * float };
}

/** Jelly under the pointer: px it grows on each side, from the springs' states. */
export const swellOf = (x: number, y: number, press: number) =>
  [4 * x + 1.4 * press, 3 * y + 1.4 * press] as const;

/** How far a grabbed island follows the pointer: less and less, like the small buttons. Up there is only the gap to the screen's edge. */
export const pullOf = (dx: number, dy: number) => [rubberBand(dx, 12), rubberBand(dy, dy < 0 ? .5 : 12)] as const;

/** As Windows counts them: 1 KB is 1024 bytes. */
export function bytesLabel(n: number) {
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1000 && i < 3) { v /= 1024; i++; }
  return `${v < 10 && i ? v.toFixed(1) : Math.ceil(v)} ${units[i]}`;
}

type Power = [percent: number, plugged: boolean];
export const batteryNews = (was: Power, is: Power) =>
  was[1] !== is[1] || (!is[1] && [20, 10].some(low => was[0] > low && is[0] <= low));

/** The cover's liveliest colour from its RGBA pixels, as hue and saturation in %. Null for a grey or very dark cover.
 *  Not coverTint's average: two colours would mix there into one that is not on the cover. */
export function coverHue(px: ArrayLike<number>): { h: number; s: number } | null {
  const bins = Array.from({ length: 18 }, () => [0, 0, 0, 0]);
  let all = 0;
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255], top = Math.max(r, g, b), c = top - Math.min(r, g, b);
    if (!c) continue;
    const h = 60 * (top === r ? ((g - b) / c + 6) % 6 : top === g ? (b - r) / c + 2 : (r - g) / c + 4), w = c * c, turn = h * Math.PI / 180;
    const bin = bins[Math.floor(h / 20) % 18];
    bin[0] += w; bin[1] += w * Math.cos(turn); bin[2] += w * Math.sin(turn); bin[3] += w * c / top;
    all += w;
  }
  if (all / (px.length / 4) < .004) return null;
  // A colour can sit on the border of two parts of the circle, so each counts with its neighbours.
  const near = (i: number) => [-1, 0, 1].map(d => bins[(i + d + 18) % 18]).reduce((a, b) => a.map((v, k) => v + b[k]));
  const [w, x, y, s] = bins.map((_, i) => near(i)).reduce((a, b) => b[0] > a[0] ? b : a);
  return { h: Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360), s: Math.round(Math.min(95, 45 + 50 * s / w)) };
}
