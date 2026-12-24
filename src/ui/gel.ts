import { solve, type Spring, type State } from "../spring";
import { speed } from "./shellMotion";
import { KnobGlass } from "./knobGlass";
import { discSlot } from "./discs";

// Jelly motion for the Control Center's tiles, the small buttons of the other menus and widgets, and every slider and
// switch knob. Springs, reach and stretch
// follow Liquid Glass UI (MIT (c) Bilal Gursen, github.com/bilalgursen/liquid-glass: controls/glass/physics.ts and
// PULL in engine.ts). Only the motion comes from there; src/glass.ts draws the glass.
const omega = (w: number, ratio: number): Spring => ({ response: 2 * Math.PI / w, ratio });
/** Width and height swell at different speeds, so they overshoot out of phase and the glass wobbles. */
export const SWELL_X = omega(17, .42), SWELL_Y = omega(12, .34), PRESS = omega(16, .6);
const GLIDE: Spring = { response: .38, ratio: .68 };
export const RELEASE: Spring = { response: .5, ratio: .58 };
const VALUE = omega(30, 1), KNOB = omega(15, .7);
/** How much a hovered knob grows; a pressed one that is not glass grows as much again. */
const HOVER = .12;

/** Resisted travel: never further than `limit`. */
export const rubberBand = (offset: number, limit: number) =>
  Math.sign(offset) * limit * (1 - 1 / (Math.abs(offset) * .55 / limit + 1));

/** Stretch along the pull and thin across it, so the glass keeps its area. */
export function stretch(x: State, y: State, w: number, h: number) {
  const most = Math.max(w, h) <= 72 ? .2 : .12;
  const along = (s: State, size: number) => Math.min(most, .5 * Math.abs(s.x) / size + 7e-5 * Math.abs(s.v));
  const kx = along(x, w), ky = along(y, h);
  return [(1 + kx) / Math.sqrt(1 + ky), (1 + ky) / Math.sqrt(1 + kx)] as const;
}

/** Unchanged up to half the room, then eases to a stop short of its end. */
export function soft(edge: number, room: number) {
  const knee = room / 2;
  return edge <= knee ? edge : room <= 0 ? 0 : room - knee * Math.exp(1 - edge / knee);
}

/** Travel and scale of one axis, with both edges kept inside the free room beside the tile. `origin` is the scale's pivot. */
export function confine(travel: number, scale: number, size: number, origin: number, before: number, after: number) {
  let low = soft(origin * (scale - 1) - travel, before), high = soft((size - origin) * (scale - 1) + travel, after);
  // The far edge waits for the stopped one, so a held tile never shrinks.
  const least = size * Math.min(0, scale - 1);
  if (travel > 0) low = Math.max(low, Math.min(before, least - high)); else high = Math.max(high, Math.min(after, least - low));
  const fit = 1 + (low + high) / size;
  return [high - (size - origin) * (fit - 1), fit] as const;
}

/** How far a point of the print moves when it travels and grows about `pivot`. */
export const ride = (at: number, pivot: number, travel: number, scale: number) => travel + (at - pivot) * (scale - 1);

/** One step; snaps to the goal once the rest is too small to see. */
export function step(s: State, goal: number, dt: number, spring: Spring) {
  Object.assign(s, solve(s, goal, dt, spring));
  if (Math.abs(s.x - goal) < 1e-3 && Math.abs(s.v) < .02) { s.x = goal; s.v = 0; return false; }
  return true;
}

type Rgba = [number, number, number, number];
/** A held knob for the glass shader, in CSS px of the page: it bends its rail and the backdrop. */
export type Knob = {
  x: number; y: number; hx: number; hy: number; press: number;
  rail: [x: number, width: number, height: number]; ink: Rgba; fill: number; fillInk: Rgba;
  /** What the page paints over the glass there. */
  cover: Rgba;
  /** The symbols it slides over, bent by it too: mask, middle and opacity, their size, and the colour on the white knob and off it. */
  marks?: { at: [slot: number, x: number, y: number, alpha: number][]; size: number; ink: Rgba; fg: Rgba };
};

const TILE = ".quick .tile:enabled, .quick .row.island, .quick .page-bar .round-sm, " +
  // Buttons that move as a whole (.gel in control-motion.css). While widgets are arranged a pull moves the widget.
  ".gel:enabled:not(.editing *)";
/** What a pulled button must not run into, and the area that holds it. */
const NEAR = ".island, .gel-near, " + TILE, AREA = ".quick, .panel, .widget";
const TEXT = ":scope > * > .ink";
/** The print is laid out this much larger (.ink in panel.css), which also enlarges the px it is given. */
const INK = 2;
const SLIDER = ".controls .slider-root:not([data-disabled]), .prefs .slider-root:not([data-disabled])";
const SWITCH = ".switch:enabled";
/** A row of symbols with one knob under the picked one. */
const CHOICE = ".icon-choice", ITEM = ".icon-choice-item";
const ANY = [TILE, SLIDER, SWITCH, CHOICE].join(", ");
/** Px a pulled tile always keeps from its neighbours. */
const CLEAR = 2;
/** How far a long button's ends reach along it, in radii (--r-cap-long, src/glass.ts CAP). */
const CAP = 1.2;

const zero = (): State => ({ x: 0, v: 0 });
type Body = {
  el: HTMLElement; host: HTMLElement; kind: "tile" | "slider" | "switch" | "choice"; w: number; h: number; hover: boolean;
  swellX: State; swellY: State; press: State; x: State; y: State;
  /** How much a hovered knob grows, across and up. */
  grow: [number, number];
  /** Free px to the nearest neighbour on the left, right, top and bottom; where the scale pivots across. */
  room: number[]; pivot: number;
  /** How far right of the pivot its icon sits. */
  icon: number;
  /** Its printed text and where that starts in it, so it rides on the glass. */
  text: { el: HTMLElement; x: number; y: number }[];
  /** The travel it shows, after its neighbours stopped it. */
  at: [number, number];
  /** The part that moves inside a button that stays put (a tray picture), else the button. */
  part: HTMLElement;
  held?: { id: number; x: number; y: number; nowX: number; nowY: number; moved: boolean; since: number };
};
const bodies = new WeakMap<HTMLElement, Body>();
const awake = new Set<Body>();
let raf = 0, last = 0;

/** The knob drawn as glass; the page hides its own meanwhile. `own`: on its own canvas, not in the popup's glass. */
let lens: { body: Body; at: State; size: [number, number]; shown: Knob; own: KnobGlass | null } | null = null;
export const heldKnob = () => lens && !lens.own ? lens.shown : null;

/** One small canvas per window, made at the first press that needs it. */
let knobGlass: KnobGlass | null = null;
function ownGlass() {
  try {
    if (!knobGlass || knobGlass.lost) knobGlass = new KnobGlass();
  } catch (error) {
    console.error("Knob glass unavailable", error);
    return null;
  }
  return knobGlass;
}

/** Any computed colour. Settings' roles are oklch, and a cross-fade passes through oklab: let a canvas convert those. */
let swatch: CanvasRenderingContext2D | null = null;
function rgba(color: string): Rgba {
  if (color.startsWith("rgb")) {
    const n = color.match(/[\d.]+/g)!.map(Number);
    return [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1];
  }
  swatch ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
  swatch.clearRect(0, 0, 1, 1);
  swatch.fillStyle = color;
  swatch.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = swatch.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255, a / 255];
}

function bodyOf(el: HTMLElement) {
  let b = bodies.get(el);
  if (!b) {
    const kind = el.matches(SLIDER) ? "slider" : el.matches(SWITCH) ? "switch" : el.matches(CHOICE) ? "choice" : "tile";
    bodies.set(el, b = { el, kind, host: kind === "slider" ? el.closest<HTMLElement>(".slider") ?? el : el,
      w: 1, h: 1, hover: false, swellX: zero(), swellY: zero(), press: zero(), x: zero(), y: zero(), grow: [HOVER, HOVER],
      room: [Infinity, Infinity, Infinity, Infinity], pivot: 0, icon: 0, text: [], at: [0, 0], part: el });
  }
  b.part = b.kind === "tile" ? el.querySelector<HTMLElement>(":scope > .gel-part") ?? el : el;
  b.w = b.part.offsetWidth || 1;
  b.h = b.part.offsetHeight || 1;
  const thumb = b.kind === "choice" && el.querySelector<HTMLElement>(".icon-choice-thumb");
  // Hovered, it fills the gap round it and no more, so it never reaches the item beside it.
  if (thumb) b.grow = [thumb.offsetWidth / thumb.clientWidth - 1, thumb.offsetHeight / thumb.clientHeight - 1];
  if (b.kind === "tile") {
    if (!awake.has(b) && !b.hover) b.at = [0, 0];
    look(b);
  }
  return b;
}

/** A neighbour's box without the swell or pull it may still be coming back from. */
function restBox(el: HTMLElement, z: number) {
  const o = el.getBoundingClientRect(), n = bodies.get(el);
  if (!n || n.kind !== "tile" || n.part !== el || el.querySelector(":scope > .control-face")) return o;
  return new DOMRect(o.x + o.width / 2 - (n.at[0] + n.w / 2) * z, o.y + o.height / 2 - (n.at[1] + n.h / 2) * z, n.w * z, n.h * z);
}

/** Reads the free space round a tile. Tiles keep their own box still; only small buttons move themselves. */
function look(b: Body) {
  const face = b.el.querySelector<HTMLElement>(":scope > .control-face");
  b.pivot = face ? parseFloat(getComputedStyle(face).transformOrigin) : b.w / 2;
  const icon = face?.firstElementChild as HTMLElement | null | undefined;
  b.icon = icon ? icon.offsetLeft + icon.offsetWidth / 2 - b.pivot : 0;
  b.text = [...b.el.querySelectorAll<HTMLElement>(TEXT)].filter(el => el.offsetWidth)
    .map(el => ({ el, x: el.parentElement!.offsetLeft, y: el.parentElement!.offsetTop }));
  const r = b.part.getBoundingClientRect(), own = face ? 0 : 1;
  // The panel's zoom, read from a box that jelly motion does not scale.
  const still = face ? b.el : b.part.parentElement!, z = still.getBoundingClientRect().width / (still.offsetWidth || 1) || 1;
  const cx = r.x + r.width / 2 - own * b.at[0] * z, cy = r.y + r.height / 2 - own * b.at[1] * z;
  const left = cx - b.w * z / 2, right = cx + b.w * z / 2, top = cy - b.h * z / 2, bottom = cy + b.h * z / 2;
  const room = [Infinity, Infinity, Infinity, Infinity];
  for (const el of (b.el.closest(AREA) ?? document).querySelectorAll(NEAR)) {
    if (el.contains(b.el) || b.el.contains(el)) continue;
    const box = restBox(el, z);
    // A .gel-free button shows no edge of its own: only the text in its middle half counts.
    const inset = el.matches(".gel-free") ? .25 : 0;
    const o = new DOMRect(box.x + inset * box.width, box.y + inset * box.height, (1 - 2 * inset) * box.width, (1 - 2 * inset) * box.height);
    if (o.top < bottom && o.bottom > top) {
      if (o.left >= cx) room[1] = Math.min(room[1], o.left - right); else room[0] = Math.min(room[0], left - o.right);
    }
    if (o.left < right && o.right > left) {
      if (o.top >= cy) room[3] = Math.min(room[3], o.top - bottom); else room[2] = Math.min(room[2], top - o.bottom);
    }
  }
  b.room = room.map(px => Math.max(0, px / z - CLEAR));
}

function wake(b: Body) {
  awake.add(b);
  if (b.kind === "tile") b.el.dataset.gel = "";
  if (!raf) { last = performance.now() - 8; raf = requestAnimationFrame(tick); }
}

/** Whether the popup's glass canvas is there to draw the knob. */
const glassy = (b: Body) => !!b.host.closest(".controls") && document.documentElement.dataset.surface === "glass" && !document.documentElement.classList.contains("opaque");

const items = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>(ITEM)];
/** Where a knob rests: 0 or 1 for a switch, the picked item for a row (-1: none). */
const place = (b: Body) => b.kind === "choice" ? items(b.el).findIndex(i => i.dataset.state === "checked") : Number(b.el.dataset.state === "checked");
/** The usable place nearest to `at`, or -1. */
export const nearest = (usable: boolean[], at: number) =>
  usable.reduce((best, ok, i) => ok && (best < 0 || Math.abs(i - at) < Math.abs(best - at)) ? i : best, -1);
/** The place under the pointer, in items from the first one's middle. */
function under(row: HTMLElement, count: number, x: number) {
  const r = row.getBoundingClientRect();
  return Math.max(0, Math.min(count - 1, (x - r.x) / r.width * count - .5));
}

/** A row's knob answers only to its own item, not to the ones beside it. */
const pointed = (el: HTMLElement) => el.matches(CHOICE)
  ? !!el.querySelector(ITEM + '[data-state="checked"]:is(:hover, :focus-visible)')
  : el.matches(":hover, :focus-visible") || !!el.querySelector(":focus-visible");

function grab(b: Body) {
  if (lens && lens.body !== b) drop();
  if (lens) return;
  // Its symbols are on the page: a canvas over them would hide them, so in Solid the page's own knob slides.
  if (b.kind === "choice" && (!glassy(b) || place(b) < 0)) return;
  const own = glassy(b) ? null : ownGlass();
  if (!own && !glassy(b)) return;
  const knob = b.kind === "slider" ? sliderParts(b).knob
    : getComputedStyle(b.el.querySelector(".switch-thumb, .icon-choice-thumb")!);
  // A row's knob has a clear border (panel.css).
  const edge = b.kind === "choice" ? 2 * parseFloat(knob.borderTopWidth) : 0;
  lens = { body: b, at: { x: b.kind === "slider" ? NaN : place(b), v: 0 },
    size: [parseFloat(knob.width) - edge, parseFloat(knob.height) - edge], shown: null!, own };
  measure(0);
  own?.draw(lens.shown);
  b.host.dataset.lens = "";
}
function drop() {
  if (lens) delete lens.body.host.dataset.lens;
  lens?.own?.hide();
  lens = null;
}

/** Control Center draws rail, fill and knob on the slider's wrapper; Settings uses Radix's own parts. */
function sliderParts(b: Body) {
  const fill = b.host.querySelector(".slider-fill");
  if (fill) {
    const f = fill.getBoundingClientRect(), r = b.host.getBoundingClientRect();
    return { knob: getComputedStyle(fill, "::after"), x: f.right, y: f.y + f.height / 2, rail: [r.x, r.width, f.height] as Knob["rail"],
      ink: getComputedStyle(b.host, "::before").backgroundColor, fillInk: getComputedStyle(fill).backgroundColor };
  }
  const track = b.el.querySelector(".slider-track")!, thumb = b.el.querySelector(".slider-thumb")!;
  const r = track.getBoundingClientRect(), t = thumb.getBoundingClientRect();
  return { knob: getComputedStyle(thumb), x: t.x + t.width / 2, y: r.y + r.height / 2, rail: [r.x, r.width, r.height] as Knob["rail"],
    ink: getComputedStyle(track).backgroundColor, fillInk: getComputedStyle(b.el.querySelector(".slider-range")!).backgroundColor };
}

/** How far a switch's knob slides, and where its middle is when off, in page px. The knob is inset equally all round. */
function slide(el: HTMLElement, r = el.getBoundingClientRect()) {
  const z = r.width / (el.offsetWidth || 1), knob = el.querySelector<HTMLElement>(".switch-thumb")!;
  const inset = (r.height - knob.offsetHeight * z) / 2;
  return { travel: r.width - 2 * inset - knob.offsetWidth * z, off: inset + knob.offsetWidth * z / 2 };
}

/** Moves the lens and reads where its rail is now. Returns whether the knob still travels. */
function measure(dt: number) {
  const { body: b, at, size } = lens!;
  const r = b.host.getBoundingClientRect(), z = r.width / (b.host.offsetWidth || 1);
  const p = Math.max(-.12, Math.min(1.15, b.press.x));
  const module = b.host.closest(".module");
  const cover: Rgba = module ? rgba(getComputedStyle(module).backgroundColor) : [0, 0, 0, 0];
  let x: number, moving: boolean, rail: Knob["rail"], marks: Knob["marks"], ink: Rgba, fillInk: Rgba, y = r.y + r.height / 2, grow: number[], pull = 1;
  if (b.kind === "slider") {
    const s = sliderParts(b);
    if (Number.isNaN(at.x)) at.x = s.x;
    moving = step(at, s.x, dt, VALUE);
    x = at.x;
    y = s.y;
    rail = s.rail;
    ink = rgba(s.ink);
    fillInk = rgba(s.fillInk);
    grow = [1.86, 1.76];
    pull = 1 + Math.min(.12, 9e-5 * Math.abs(at.v));
  } else if (b.kind === "choice") {
    const h = b.held, all = items(b.el), count = all.length;
    moving = step(at, h?.moved ? under(b.el, count, h.nowX) : Math.max(0, place(b)), dt, h?.moved ? { response: .16, ratio: 1 } : KNOB);
    x = r.x + r.width / count * (at.x + .5);
    rail = [r.x, r.width, r.height];
    ink = rgba(getComputedStyle(b.el).getPropertyValue("--round-bg"));
    fillInk = [0, 0, 0, 0];
    const symbols = all.map(i => ({ i, box: i.querySelector("svg")!.getBoundingClientRect() }));
    const own = getComputedStyle(b.el);
    marks = { size: symbols[0].box.width, ink: rgba(own.getPropertyValue("--c-controls-on-ink")), fg: rgba(own.color),
      at: symbols.map(({ i, box }) => [discSlot(i.dataset.symbol), box.x + box.width / 2, box.y + box.height / 2,
        i.dataset.state === "checked" ? 1 : Number(getComputedStyle(i).opacity)]) };
    // Kept clear of the items beside it while it rests.
    grow = [1.06, 1.26];
    pull = 1 + Math.min(.14, .012 * Math.abs(at.v));
  } else {
    const h = b.held, { travel, off } = slide(b.el, r);
    const from = Number(b.el.dataset.state === "checked");
    const goal = h?.moved ? Math.max(0, Math.min(1, from + (h.nowX - h.x) / travel)) : from;
    moving = step(at, goal, dt, h?.moved ? { response: .16, ratio: 1 } : KNOB);
    x = r.x + off + travel * at.x;
    rail = [r.x, r.width, r.height];
    // The page keeps cross-fading the hidden track's colour.
    ink = fillInk = rgba(getComputedStyle(b.el).backgroundColor);
    grow = [1.32, 1.5];
  }
  // The page draws boxes on whole device pixels. The rail must too, or it turns thicker and softer while held.
  const px = devicePixelRatio, snap = (v: number) => Math.round(v * px) / px;
  const left = snap(rail[0]), top = snap(y - rail[2] / 2), bottom = snap(y + rail[2] / 2);
  rail = [left, snap(rail[0] + rail[1]) - left, bottom - top];
  y = (top + bottom) / 2;
  // Starts and ends at the size the page's own hovered knob has, so the swap does not show.
  const half = (i: number) => size[i] * z / 2 * (1 + b.grow[i] * [b.swellX.x, b.swellY.x][i] + (grow[i] - 1 - b.grow[i]) * p);
  lens!.shown = { x, y, hx: half(0) * pull, hy: half(1) / Math.sqrt(pull), press: Math.max(0, Math.min(1, p)), rail, ink, fill: x, fillInk, cover, marks };
  return moving;
}

function tick(now: number) {
  // Above 120 Hz every second frame is enough, at half the GPU cost.
  if (now - last < 7.5) { raf = requestAnimationFrame(tick); return; }
  const rate = speed();
  const dt = rate ? Math.min(.05, (now - last) / 1000) / rate : 1e3;
  last = now;
  for (const b of awake) {
    if (!b.el.isConnected) { awake.delete(b); if (lens?.body === b) drop(); continue; }
    // The pick can change under a pointer that keeps still.
    if (b.kind === "choice") b.hover = pointed(b.el);
    const h = b.held, over = Number((b.hover || !!h) && (b.kind !== "tile" || rate > 0));
    // A switch or picked symbol turns to glass while it crosses, not only while it is held.
    const crossing = lens?.body === b && b.kind !== "slider" && Math.abs(lens.at.x - place(b)) > .08;
    let moving = [step(b.swellX, over, dt, SWELL_X), step(b.swellY, over, dt, SWELL_Y),
      step(b.press, Number(!!h || crossing), dt, PRESS)].some(Boolean);
    let sx: number, sy: number, tx = 0, ty = 0;
    if (b.kind === "tile") {
      const size = Math.max(b.w, b.h), small = size <= 72;
      if (h) {
        // Its neighbours may still be moving into place while the panel opens.
        if (now - h.since < 600) look(b);
        // Small glass follows from where it was pressed, larger glass once the pointer is past its edge.
        const r = b.part.getBoundingClientRect();
        const dx = small ? h.nowX - h.x : h.nowX - Math.max(r.left, Math.min(r.right, h.nowX));
        const dy = small ? h.nowY - h.y : h.nowY - Math.max(r.top, Math.min(r.bottom, h.nowY));
        const limit = small ? 4 + .15 * size : Math.min(10, 3 + .04 * size);
        tx = rubberBand(dx, limit);
        ty = rubberBand(dy, limit);
      }
      const spring = h ? { response: .18 + 5e-4 * size, ratio: 1 } : RELEASE;
      moving = [step(b.x, tx, dt, spring), step(b.y, ty, dt, spring)].some(Boolean) || moving;
      const [kx, ky] = stretch(b.x, b.y, b.w, b.h);
      // Per side in px.
      const grow = b.part === b.el ? Math.min(.08 * b.h, 2.4) : .125 * b.h, push = 1.4 * b.press.x;
      // A round button swells equally all round, so the tightest side decides.
      const near = b.el.classList.contains("gel") ? Math.min(...b.room) : Infinity;
      sx = (1 + 2 * soft((small ? grow : 1.4) * b.swellX.x + push, near) / b.w) * kx;
      sy = (1 + 2 * soft(grow * b.swellY.x + push, near) / b.h) * ky;
      [tx, sx] = confine(b.x.x, sx, b.w, b.pivot, b.room[0], b.room[1]);
      [ty, sy] = confine(b.y.x, sy, b.h, b.h / 2, b.room[2], b.room[3]);
      b.at = [tx, ty];
    } else {
      sx = 1 + b.grow[0] * (b.swellX.x + b.press.x);
      sy = 1 + b.grow[1] * (b.swellY.x + b.press.x);
      if (lens?.body === b) {
        const travels = measure(dt);
        lens.own?.draw(lens.shown);
        moving = travels || moving;
        // The slower hover wobble carries on in the page's own knob.
        if (!travels && !h && Math.abs(b.press.x) < .01 && Math.abs(b.press.v) < .1) drop();
      }
    }
    const style = b.host.style;
    if (!moving && !over) {
      style.removeProperty("--gel-scale");
      style.removeProperty("--gel-travel");
      style.removeProperty("--gel-radius");
      style.removeProperty("--gel-glyph");
      style.removeProperty("--gel-even");
      style.removeProperty("--gel-nudge");
      for (const t of b.text) t.el.style.removeProperty("--gel-text");
    } else {
      style.setProperty("--gel-scale", sx.toFixed(4) + " " + sy.toFixed(4));
      if (b.kind === "tile") {
        style.setProperty("--gel-travel", tx.toFixed(2) + "px " + ty.toFixed(2) + "px");
        // The outline the glass has at this size, undone by the stretch (capsuleEnds in src/glass.ts).
        const w = b.w * sx, tall = b.h * sy, round = Math.min(w, tall) / 2, reach = CAP * round;
        const rx = w > tall ? Math.min(w / 2, reach) : round, ry = tall > w ? Math.min(tall / 2, reach) : round;
        style.setProperty("--gel-radius", (rx / sx).toFixed(2) + "px / " + (ry / sy).toFixed(2) + "px");
        // Glyph and text are one rigid print on the glass: they travel and grow with it, never apart from each other.
        const even = Math.sqrt(sx * sy);
        style.setProperty("--gel-glyph", (even / sx).toFixed(4) + " " + (even / sy).toFixed(4));
        style.setProperty("--gel-nudge", (b.icon * (even / sx - 1)).toFixed(3) + "px");
        style.setProperty("--gel-even", even.toFixed(4));
        for (const t of b.text) t.el.style.setProperty("--gel-text",
          (ride(t.x, b.pivot, tx, even) / INK).toFixed(3) + "px " + (ride(t.y, b.h / 2, ty, even) / INK).toFixed(3) + "px");
      }
    }
    if (!moving) { awake.delete(b); delete b.el.dataset.gel; }
  }
  raf = awake.size ? requestAnimationFrame(tick) : 0;
  // The shared glass canvas paints in this same frame.
  document.dispatchEvent(new Event("gel"));
}

const find = (t: EventTarget | null) => t instanceof Element ? t.closest<HTMLElement>(ANY) : null;

/** Leaves focus, values and clicks to Radix and the browser. */
export function enableGel() {
  // A switch dragged back to where it was must not toggle on release.
  let veto: HTMLElement | null = null;
  let holding: Body | null = null;
  const over = (e: Event) => {
    for (const el of new Set([find(e.target), find((e as PointerEvent | FocusEvent).relatedTarget)])) {
      if (!el) continue;
      // Its neighbours keep still while one is held, so the two cannot meet.
      const hover = (!holding || holding.el === el) && pointed(el);
      if (!hover && !bodies.has(el)) continue;
      const b = bodyOf(el);
      if (b.hover !== hover) { b.hover = hover; wake(b); }
    }
  };
  for (const type of ["pointerover", "pointerout", "focusin", "focusout"]) document.addEventListener(type, over, true);
  document.addEventListener("pointerdown", e => {
    veto = null;
    const el = e.isPrimary && e.button === 0 ? find(e.target) : null;
    if (!el || !speed() || (el.matches(CHOICE) && !(e.target as Element).closest(ITEM + ":enabled"))) return;
    const b = holding = bodyOf(el);
    b.held = { id: e.pointerId, x: e.clientX, y: e.clientY, nowX: e.clientX, nowY: e.clientY, moved: false, since: performance.now() };
    if (b.kind !== "tile") grab(b);
    // Captured, a pulled small button keeps its hover look and the one under the pointer stays quiet.
    if ((b.kind === "switch" && lens?.body === b) || el.classList.contains("gel")) el.setPointerCapture(e.pointerId);
    wake(b);
  }, true);
  window.addEventListener("pointermove", e => {
    const h = holding?.held;
    if (!h || h.id !== e.pointerId) return;
    h.nowX = e.clientX;
    h.nowY = e.clientY;
    if (!h.moved && Math.abs(h.nowX - h.x) >= 3) {
      h.moved = true;
      // Captured only now, so a plain click still reaches the item itself.
      if (holding!.kind === "choice" && lens?.body === holding) holding!.el.setPointerCapture(e.pointerId);
    }
    wake(holding!);
  }, true);
  const release = (e: Event) => {
    const b = holding;
    if (!b || (e instanceof PointerEvent && e.pointerId !== b.held?.id)) return;
    if (e.type === "pointerup" && b.kind === "switch" && b.held?.moved && lens?.body === b) {
      const on = b.el.dataset.state === "checked";
      const goal = Number(on) + (b.held.nowX - b.held.x) / slide(b.el).travel;
      if ((goal > .5) === on) veto = b.el;
    }
    if (e.type === "pointerup" && b.kind === "choice" && b.held?.moved && lens?.body === b) {
      const all = items(b.el);
      all[nearest(all.map(i => !i.disabled), under(b.el, all.length, b.held.nowX))]?.click();
    }
    // Let go outside, a captured button would still click.
    if (e instanceof PointerEvent && b.el.classList.contains("gel")) {
      const r = b.el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        veto = b.el;
        setTimeout(() => { veto = null; });
      }
    }
    b.held = undefined;
    holding = null;
    wake(b);
    const next = document.querySelector<HTMLElement>(":is(" + ANY + "):hover");
    if (next && next !== b.el) { const n = bodyOf(next); n.hover = true; wake(n); }
  };
  for (const type of ["pointerup", "pointercancel", "blur", "pagehide"]) window.addEventListener(type, e => {
    if (type !== "blur" || e.target === window) release(e);
  }, true);
  document.addEventListener("click", e => {
    if (veto && e.target instanceof Node && veto.contains(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); }
    veto = null;
  }, true);
}

/** Slides a chosen-item thumb to its new place like a drop: it stretches as it travels and settles with a wobble.
 *  `from` and `to` are in widths of the thumb. */
export function glide(el: HTMLElement, from: number, to: number) {
  const rate = speed();
  if (!rate || from === to) return;
  // Taken over mid-way: start where it is now.
  const track = el.parentElement!, inset = el.offsetLeft, z = track.getBoundingClientRect().width / (track.offsetWidth || 1) || 1;
  const now = el.getBoundingClientRect(), running = el.getAnimations().length > 0;
  const x: State = { x: running ? ((now.x + now.width / 2 - track.getBoundingClientRect().x) / z - inset) / el.offsetWidth - .5 : from, v: 0 };
  el.getAnimations().forEach(a => a.cancel());
  const last = Math.round(track.offsetWidth / el.offsetWidth) - 1, frames: Keyframe[] = [];
  for (let moving = true; moving && frames.length < 90; moving = step(x, to, 1 / 60, GLIDE)) {
    // Never out of its track: past the end it flattens against the edge instead.
    const pull = 1 + Math.min(.22, .035 * Math.abs(x.v)), over = Math.max(-x.x, x.x - last, 0);
    const wide = Math.max(.88, pull - over * 1.2), at = Math.max((wide - 1) / 2, Math.min(last - (wide - 1) / 2, x.x));
    frames.push({ translate: (at * 100).toFixed(2) + "% 0", scale: wide.toFixed(4) + " " + (1 / Math.sqrt(pull)).toFixed(4) });
  }
  el.animate([...frames, { translate: to * 100 + "% 0", scale: "1 1" }], { duration: frames.length * 1000 / 60 * rate });
}
