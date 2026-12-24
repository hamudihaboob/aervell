import { speed } from "../ui/shellMotion";
import { timing } from "../ui/tokens";
import { isLeft } from "../topbar/menus";
import type { PanelKind } from "./open";

// MacBar.qml barPopupScale, using the current monitor's logical work surface.
export function popupScale(barHeight: number, width: number, height: number) {
  const ui = Math.max(.7, Math.min(1, width / 1920, height / 1080));
  return Math.max(.5, Math.min(1.25, (1 + (barHeight - 28) / 60) * ui));
}

export const isControl = (kind: PanelKind) => !kind.startsWith("dock:") && !isLeft(kind);

export function handoff(from: PanelKind, to: PanelKind) {
  return isControl(from) && isControl(to);
}

/** MacShell-style back easing. Keep the glass within the native window at the spring peak. */
export function controlPose(t: number, opening: boolean, from = 1) {
  const x = t - 1;
  const p = opening ? 1 + 2.5 * x ** 3 + 1.5 * x ** 2 : from * (1 - t) ** 3;
  return { scale: .94 + .06 * Math.min(1, p), opacity: Math.min(1, p * 2.2) };
}


export const tileDelay = (row: number, col: number) => Math.min(timing.limit, row * timing.row + col * timing.column);

export function tilePose(ms: number) {
  if (ms <= 0) return { y: 16, opacity: 0 };
  const x = Math.min(1, ms / timing.tile) - 1;
  const p = 1 + x * x * (2.8 * x + 1.8);
  return { y: (1 - p) * 16, opacity: Math.min(1, p * 1.6) };
}

// The close continues from the exact scale reached by the opening.
const progress = new WeakMap<HTMLElement, number>();

export function popControls(box: HTMLElement, opening: boolean, sync: () => void) {
  const factor = speed();
  if (!factor) { sync(); return; }
  const from = progress.get(box) ?? 1;
  const root = box.closest<HTMLElement>(".root")!;
  const grid = box.querySelector(".qs-top");
  const calendar = box.classList.contains("calendar");
  // Read layout once. Use actual slots so a missing brightness slider doesn't delay later rows.
  const parts = Array.from(box.querySelectorAll<HTMLElement>(".island"), el => ({
    el, delay: tileDelay(Math.round(el.offsetTop / 72), Math.round(el.offsetLeft / 76.5)),
  }));
  const entrance = calendar ? timing.calendar : grid ? timing.grid : timing.panel;
  const tileSpeed = .8;
  const duration = opening ? Math.max(entrance, ...parts.map(p => (p.delay + timing.tile) * tileSpeed)) : timing.close;
  const start = performance.now();
  let raf = 0;
  const frame = (now: number) => {
    const ms = Math.max(0, now - start) / factor;
    const t = Math.min(1, ms / (opening ? entrance : timing.close));
    const light = opening && calendar;
    const { scale, opacity } = light
      ? { scale: 1 - .04 * (1 - t) ** 3, opacity: Math.min(1, ms / timing.enter) }
      : controlPose(t, opening, from);
    const amount = Math.min(1, (scale - .94) / .06);
    if (opening) progress.set(box, amount);
    box.style.transform = scale === 1 ? "" : `scale(${scale})`;
    root.style.opacity = String(opacity);
    if (opening) {
      for (const { el, delay } of parts) {
        const pose = tilePose(ms / tileSpeed - delay);
        el.style.translate = pose.y ? `0 ${pose.y}px` : "";
        el.style.opacity = pose.opacity === 1 ? "" : String(pose.opacity);
      }
    }
    sync();
    if (ms < duration && (grid || light || !opening || scale < 1)) raf = requestAnimationFrame(frame);
  };
  frame(start);
  return () => {
    cancelAnimationFrame(raf);
    if (!opening) {
      progress.delete(box);
      for (const { el } of parts) el.style.translate = el.style.opacity = "";
    }
    root.style.opacity = box.style.transform = "";
  };
}

type Bounds = Pick<DOMRect, "x" | "y" | "width" | "height">;

export function mixBounds(a: Bounds, b: Bounds, t: number) {
  const mix = (x: number, y: number) => x + (y - x) * t;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), width: mix(a.width, b.width), height: mix(a.height, b.height) };
}

export function islandBounds(el: Element) {
  return (el.querySelector(":scope > .control-face") ?? el).getBoundingClientRect();
}

/** DOMRects are viewport pixels. CSS translate is measured before the panel's zoom. */
export function tileOffset(tile: Bounds, glass: Bounds, zoom: number) {
  return [(glass.x - tile.x + (glass.width - tile.width) / 2) / zoom,
    (glass.y - tile.y + (glass.height - tile.height) / 2) / zoom];
}

// Cache geometry once. Both the arriving content and the inert copy follow the
// very same rectangles sent to the shader, without stretching type or artwork.
function tileFollowers(box: HTMLElement) {
  if (!box.classList.contains("quick")) return [];
  const zoom = parseFloat(getComputedStyle(box).zoom) || 1;
  return Array.from(box.querySelectorAll<HTMLElement>(".island"), (tile, i) => {
    const initial = islandBounds(tile);
    const previous = tile.style.translate;
    return (rects?: DOMRect[]) => {
      if (!rects) { tile.style.translate = previous; return; }
      const [x,y] = tileOffset(initial, rects[i] ?? rects[0], zoom);
      tile.style.translate = x + "px " + y + "px";
    };
  });
}

function shapes(box: HTMLElement) {
  const tiles = box.querySelectorAll(".island");
  return tiles.length ? Array.from(tiles, islandBounds) : [box.getBoundingClientRect()];
}

const live = new WeakMap<HTMLElement, { rects: DOMRect[]; outer: Bounds }>();

// Keep the departing pixels without mounting a second live copy of its controls or listeners.
export function snapshot(box: HTMLElement) {
  if (!speed()) return null;
  const root = box.closest<HTMLElement>(".root")!;
  const ghost = document.createElement("div");
  ghost.className = "stage departing";
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.left = box.parentElement!.style.left;
  const copy = box.cloneNode(true) as HTMLElement;
  // cloneNode copies canvas dimensions but leaves the bitmap empty.
  const originals = box.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((canvas, i) => {
    const source = originals[i];
    if (source.width && source.height) canvas.getContext("2d")?.drawImage(source, 0, 0);
  });
  // A reversal can clone a partially translated grid. Measure its resting layout
  // before applying the live rectangles, otherwise the offset is applied twice.
  if (copy.classList.contains("quick")) {
    for (const tile of copy.querySelectorAll<HTMLElement>(".island")) tile.style.translate = "";
  }
  copy.style.opacity = String(Number(root.style.opacity || 1) * Number(box.style.opacity || 1));
  ghost.append(copy);
  root.append(ghost);
  return { ghost, ...(live.get(box) ?? { rects: shapes(box), outer: box.getBoundingClientRect() }) };
}

export const morphTime = (left: boolean, factor: number) => (left ? timing.left : timing.right) * factor;

export function morphControls(box: HTMLElement, source: NonNullable<ReturnType<typeof snapshot>>,
  paint: (rects: DOMRect[]) => void, finish: () => void) {
  const target = shapes(box);
  let end = box.getBoundingClientRect();
  // A device list can arrive after the first measurement. Redirect the
  // remaining motion from the current pixels without restarting the clock.
  let origin = source.rects, outerOrigin = source.outer, redirectedAt = 0;
  let changed = false;
  const observer = new ResizeObserver(() => { changed = true; });
  if (box.classList.contains("calendar") || box.querySelector(".page-bar")) observer.observe(box);
  const arriving = tileFollowers(box);
  const departing = tileFollowers(source.ghost.firstElementChild as HTMLElement);
  const left = !!box.closest(".left-menu");
  const start = performance.now(), duration = morphTime(left, speed());
  const count = Math.max(source.rects.length, target.length);
  const root = box.closest<HTMLElement>(".root")!;
  const solid = document.documentElement.classList.contains("opaque");
  const fills: HTMLElement[] = [];
  if (solid) {
    root.classList.add("morph-solid");
    for (let i = 0; i < count; i++) {
      const fill = document.createElement("div");
      fill.className = "morph-fill";
      root.prepend(fill);
      fills.push(fill);
    }
  }
  let raf = 0;
  const clear = () => {
    observer.disconnect();
    cancelAnimationFrame(raf);
    arriving.forEach(move => move());
    source.ghost.remove();
    root.classList.remove("morph-solid");
    fills.forEach(fill => fill.remove());
    live.delete(box);
    box.style.opacity = box.style.clipPath = "";
  };
  const frame = (now: number) => {
    const t = duration ? Math.min(1, Math.max(0, (now - start) / duration)) : 1;
    if (t >= 1) { clear(); finish(); return; }
    // Move the glass, never stretch text. A single sheet splits into the destination
    // tiles, or the tiles converge on one sheet. Preserve intermediate bounds on reversal.
    if (changed) {
      changed = false;
      const bounds = box.getBoundingClientRect();
      const current = live.get(box);
      if (current && bounds.height !== end.height) {
        origin = current.rects;
        outerOrigin = current.outer;
        redirectedAt = t;
        target[0] = end = bounds;
      }
    }
    const p = 1 - ((1 - t) / (1 - redirectedAt)) ** 3;
    const rects = Array.from({ length: count }, (_, i) => {
      const r = mixBounds(origin[i] ?? origin[0], target[i] ?? target[0], p);
      if (fills[i]) Object.assign(fills[i].style, {
        left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px",
      });
      return new DOMRect(r.x, r.y, r.width, r.height);
    });
    const outer = mixBounds(outerOrigin, end, p);
    live.set(box, { rects, outer });
    const fade = Math.min(1, t * 3);
    source.ghost.style.opacity = String(1 - fade);
    arriving.forEach(move => move(rects));
    if (departing.length) departing.forEach(move => move(rects));
    else source.ghost.style.translate = (outer.x - source.outer.x) * .35 + "px 0";
    box.style.opacity = String(Math.max(0, Math.min(1, (t - .12) * 2.2)));
    const clip = [outer.y - end.y, end.right - outer.x - outer.width, end.bottom - outer.y - outer.height, outer.x - end.x];
    box.style.clipPath = "inset(" + clip.map((v, i) => Math.max(0, v) / (i % 2 ? end.width : end.height) * 100 + "%").join(" ") + ")";
    paint(rects);
    raf = requestAnimationFrame(frame);
  };
  frame(start);
  return clear;
}
