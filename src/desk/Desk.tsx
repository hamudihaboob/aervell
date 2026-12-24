// The desktop widget layer of one monitor: widgets at rest, the right-click menu and edit mode.
// After MacShell's MacWidgets.qml (MIT, (c) 2026 Rickky, github.com/0-ss/MacShell).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Divider, Icon, IconButton, Menu, MenuRow } from "../ui";
import { Glass } from "../glass";
import { pop } from "../ui/motion";
import { useLook } from "../look";
import { glassParams, timeFormat, type Settings } from "../settings-bar";
import { followSettings } from "../design";
import { draw } from "./kinds";
import { pairs, RATES } from "./Extras";
import { storedWidgets, BOTTOM, DIMS, gridOf, move, place, resize, settle, fitSize, keepOverflow, type Placed, type Style } from "./layout";
import { weatherWhere, type Place } from "./data";
import { cover } from "./covered";
import { fillHoles, wallpaperPixels, whileStarting } from "./wallpaper";

const STYLES: { style: Style; name: string }[] = [{ style: "glass", name: "Glass" }, { style: "dark", name: "Dark" }, { style: "light", name: "Light" }];
const SETTLE_MS = 420;
/** Photos and Picture draw their own face instead of glass (glass would peek past its edge) and keep the glass edge
 *  highlight (faces.css). */
const pictured = (p: Placed) => p.kind === "photos" || p.kind === "image";
/** Less than this and a press in edit mode was a click, not a drag. */
const TAP = 4;

/** The value nearest `to`, going from `from` (which passes), that still passes `ok` (a free spot). */
export function reach(from: number, to: number, ok: (v: number) => boolean) {
  if (ok(to)) return to;
  let lo = 0, hi = 1;
  for (let i = 0; i < 10; i++) { const t = (lo + hi) / 2; if (ok(from + (to - from) * t)) lo = t; else hi = t; }
  return from + Math.trunc((to - from) * lo);
}

type Drag = { id: string; mode: "move" | "size"; dx: number; dy: number; x: number; y: number; w: number; h: number; moved?: boolean };
type MenuAt = { id: string; x: number; y: number; sub: "style" | null };

function useViewport() {
  const [size, set] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => set({ w: innerWidth, h: innerHeight });
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, []);
  return size;
}

function createLayer(canvas: HTMLCanvasElement) {
  try { return new Glass(canvas, getCurrentWebviewWindow().label, false, "widget"); }
  catch (error) { console.error("Glass unavailable", error); return null; }
}

export default function Desk() {
  const { w: vw, h: vh } = useViewport();
  const g = useMemo(() => gridOf(vw, vh), [vw, vh]);
  const [device, setDevice] = useState<string | null>(null);
  const [list, setList] = useState<Placed[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [leaving, setLeaving] = useState<string[]>([]);
  const look = useLook();
  // No WebGL on this graphics card: the solid cards, or the text would stand on nothing.
  const [noGlass, setNoGlass] = useState(false);
  const solid = noGlass || look?.mode === "Solid";
  const canvas = useRef<HTMLCanvasElement>(null);
  const glass = useRef<Glass | null>(null);
  const canvasTop = useRef<HTMLCanvasElement>(null);
  const glassTop = useRef<Glass | null>(null);
  const menus = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const settleUntil = useRef(0);
  const [twelve, setTwelve] = useState(true);
  const [city, setCity] = useState<Place | string>("");
  const [fahrenheit, setFahrenheit] = useState(false);
  const [symbols, setSymbols] = useState<string[]>(RATES);
  const lastRects = useRef("");
  const lastPills = useRef("");
  const lastMask = useRef("");
  const previous = useRef<Set<string> | null>(null);

  // Which monitor this is, then its saved widgets (first run: a Clock and a Calendar).
  useEffect(() => {
    // A desk can boot before Rust assigns its display. Subscribe first, then
    // read both values on placement and every edit request, including retries.
    let revision = 0;
    let retry: number | undefined;
    let active = true;
    const refresh = async () => {
      const current = ++revision;
      const [monitor, open] = await Promise.all([
        invoke<string | null>("desk_monitor"), invoke<boolean>("desk_editing"),
      ]);
      if (!active || current !== revision) return;
      if (!monitor) {
        if (current < 6) retry = window.setTimeout(refresh, SETTLE_MS);
        return;
      }
      setDevice(monitor);
      setEditing(open);
      // Follow the controls while they grow in: their click areas are measured from the screen.
      if (open) settleUntil.current = performance.now() + 1500;
      if (!open) setDrag(null);
      setMenu(null);
    };
    const offEdit = listen("desk:edit", refresh);
    void offEdit.then(refresh);
    const offCovered = getCurrentWebviewWindow().listen<boolean>("desk:covered", e => cover(e.payload));
    const block = (e: Event) => e.preventDefault();
    addEventListener("contextmenu", block);
    return () => { active = false; clearTimeout(retry); void offEdit.then(f => f()); void offCovered.then(f => f()); removeEventListener("contextmenu", block); };
  }, []);
  const key = device && `desk.widgets.${device}`;
  useEffect(() => followSettings((s, changed) => {
    if (key && (!changed || changed === key)) {
      setDrag(null);
      setMenu(null);
      setList(storedWidgets(s[key], gridOf(innerWidth, innerHeight)));
    }
    const where = weatherWhere(s);
    setCity(c => JSON.stringify(c) === JSON.stringify(where) ? c : where);
    setFahrenheit(s["desk.tempUnit"] === "Fahrenheit");
    setSymbols(pairs(s["desk.rates"]));
    const h = timeFormat(s as Settings).hour12;
    setTwelve(h ?? /^h1[12]$/.test(new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle ?? ""));
  }).dispose, [key]);
  const shown = useMemo(() => list && settle(list, g), [list, g]);
  const hasGlass = !solid && !!shown?.some(w => w.style === "glass");
  const baseLayer = hasGlass;
  const controlsLayer = !solid && !!menu;
  const needsGlass = baseLayer || controlsLayer;
  const save = useCallback((next: Placed[]) => {
    settleUntil.current = performance.now() + SETTLE_MS;
    const saved = keepOverflow(list ?? [], shown ?? [], next);
    setList(saved);
    if (key) void invoke("set_setting", { id: key, value: saved });
  }, [key, list, shown]);

  // A monitor with no glass uses no WebGL contexts. Context menus
  // can mount independently without rebuilding the desktop's shader.
  type Frame = [number, number, Uint8Array];
  const frame = useRef<Frame | null>(null);
  // The live desktop (Wallpaper Engine included) arrives here even while this screen has no glass (desk.rs samples
  // it slowly then), so a glass widget added later refracts the live wallpaper from its first frame.
  const live = useRef(false);
  useEffect(() => {
    const me = getCurrentWebviewWindow();
    let busy = false, again = false, alive = true, shared: ArrayBuffer | undefined;
    // The wallpaper under app windows, where a captured frame is empty. Without it a restart behind open windows
    // left the glass flat until something on the open desktop was drawn again.
    let under: Promise<Uint8Array | null> | undefined;
    const offPicture = listen("desk:wallpaper", () => { under = undefined; });
    // Frames come through shared memory (capture.rs); glass:// only serves those before it is there.
    const wv = (window as any).chrome?.webview;
    const receive = (e: any) => {
      if (e.additionalData?.label !== me.label) return;
      if (shared) wv.releaseBuffer(shared);
      shared = e.getBuffer();
    };
    wv?.addEventListener("sharedbufferreceived", receive);
    void invoke("glass_shared").catch(() => {});
    const fromShared = (): Frame | null => {
      if (!shared || shared.byteLength < 16) return null;
      const v = new DataView(shared), w = v.getUint32(4, true), h = v.getUint32(8, true), size = w * h * 4;
      if (!v.getUint32(0, true) || 16 + size > shared.byteLength) return null;
      // Copied: the frame outlives this buffer.
      const old = frame.current?.[2], px = live.current && old?.length === size ? old : new Uint8Array(size);
      px.set(new Uint8Array(shared, 16, size));
      return [w, h, px];
    };
    const fetched = async (): Promise<Frame | null> => {
      const buf = await fetch(convertFileSrc(me.label, "glass")).then(r => r.arrayBuffer()).catch(() => null);
      if (!buf || buf.byteLength <= 8) return null;
      const v = new DataView(buf);
      return [v.getUint32(0, true), v.getUint32(4, true), new Uint8Array(buf, 8)];
    };
    const take = async () => {
      if (busy) { again = true; return; }
      busy = true;
      const next = fromShared() ?? await fetched();
      if (next && fillHoles(next[2])) fillHoles(next[2], await (under ??= wallpaperPixels(next[0], next[1]).catch(() => null)));
      busy = false;
      if (!alive) return;
      // On a wallpaper that stands still no later frame would make up for one missed meanwhile.
      if (again) { again = false; void take(); return; }
      if (!next) return;
      frame.current = next;
      live.current = true;
      if (glass.current) drawLayer(glass.current, "--r-desk");
      if (glassTop.current) drawLayer(glassTop.current, "--r-menu");
    };
    const off = me.listen("glass:frame", take);
    const settled = whileStarting(() => { if (live.current) { under = undefined; void take(); } });
    return () => {
      alive = false;
      settled();
      void off.then(f => f());
      void offPicture.then(f => f());
      wv?.removeEventListener("sharedbufferreceived", receive);
      if (shared) wv.releaseBuffer(shared);
    };
  }, [device]);
  // Decode the wallpaper ahead as a fallback (a still wallpaper, or before the first live frame).
  useEffect(() => {
    if (frame.current) return;
    const [w, h] = [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio)];
    void wallpaperPixels(w, h).then(px => { if (px && !frame.current) frame.current = [w, h, px]; }, () => {});
  }, [device]);
  const drawLayer = useCallback((layer: Glass, radius: string) => {
    const px = frame.current;
    layer.setParams({ ...glassParams({}), radius: parseFloat(getComputedStyle(document.documentElement).getPropertyValue(radius)), backdrop: !!px });
    if (px) layer.upload(...px);
    const surface = layer === glass.current ? canvas.current : canvasTop.current;
    if (surface) {
      if (px) layer.flushFrame();
      surface.toggleAttribute("data-backdrop", !!px);
    }
  }, []);
  useLayoutEffect(() => {
    if (!baseLayer || !canvas.current) return;
    const layer = createLayer(canvas.current);
    if (!layer) return setNoGlass(true);
    glass.current = layer;
    lastPills.current = "";
    drawLayer(layer, "--r-desk");
    return () => { glass.current = null; layer.dispose(); };
  }, [baseLayer, drawLayer]);
  useLayoutEffect(() => {
    if (!controlsLayer || !canvasTop.current) return;
    const layer = createLayer(canvasTop.current);
    if (!layer) return setNoGlass(true);
    glassTop.current = layer;
    lastMask.current = "";
    drawLayer(layer, "--r-menu");
    return () => { glassTop.current = null; layer.dispose(); };
  }, [controlsLayer, drawLayer]);
  useLayoutEffect(() => {
    if (!needsGlass || (!glass.current && !glassTop.current)) return;
    const show = (next: Frame | null) => {
      frame.current = next;
      if (glass.current) drawLayer(glass.current, "--r-desk");
      if (glassTop.current) drawLayer(glassTop.current, "--r-menu");
    };
    let alive = true, generation = 0;
    const load = async (keep = false) => {
      if (live.current) return;
      const surface = canvas.current ?? canvasTop.current;
      if (!surface) return;
      const request = ++generation;
      const [w, h] = [surface.width, surface.height];
      const px = await wallpaperPixels(w, h).catch(() => null);
      if (!alive || live.current || request !== generation) return;
      if (px || !keep) show(px ? [w, h, px] : null);
    };
    // The last frame outlives the layer: a glass widget added after the last one was removed draws on it at once,
    // not as an empty veil until the next capture arrives.
    show(frame.current);
    if (!frame.current) void load();
    const off = listen("desk:wallpaper", () => { live.current = false; void load(); });
    const onResize = () => { glass.current?.resize(); glassTop.current?.resize(); live.current = false; void load(); };
    addEventListener("resize", onResize);
    const settled = whileStarting(() => void load(true));
    return () => {
      alive = false;
      settled();
      removeEventListener("resize", onResize); void off.then(f => f());
    };
  }, [needsGlass, drawLayer, device]);
  useLayoutEffect(() => { if (menu && menus.current) return pop(menus.current, { from: "submenu", opening: true, sync }); }, [menu?.id]);

  // Every frame something moves: glass pills follow the widgets, and the shell learns where they are.
  const sync = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const glassy = Array.from(el.querySelectorAll<HTMLElement>(".desk-glass"));
    const pills = glassy.map(w => w.getBoundingClientRect());
    // A leaving widget's glass fades with it (shader visibility), so it never ends as a small disc that cuts off.
    const fades = glassy.map(w => w.classList.contains("leaving") ? +getComputedStyle(w).opacity : 1);
    const boxes = Array.from(el.querySelectorAll<HTMLElement>(".desk-menu"), w => w.getBoundingClientRect());
    const coords = (r: DOMRect) => [r.x, r.y, r.width, r.height].map(Math.round);
    const key = JSON.stringify([pills.map(coords), fades.map(f => Math.round(f * 100))]);
    const mask = JSON.stringify(boxes.map(coords));
    const top = canvasTop.current;
    if (key !== lastPills.current) {
      lastPills.current = key;
      glass.current?.setPills(pills, 0, fades);
      glass.current?.flushFrame();
    }
    if (top && mask !== lastMask.current) {
      lastMask.current = mask;
      glassTop.current?.setPills(boxes);
      glassTop.current?.flushFrame();

    }
    // An open menu takes the whole layer (a click elsewhere closes it); otherwise only widgets, and in edit mode
    // the controls (which reach a little outside their widget), take the pointer.
    const hits = menu ? [[0, 0, innerWidth, innerHeight]]
      : Array.from(el.querySelectorAll<HTMLElement>(".desk > .widget:not(.leaving), .controls > *"), w => {
        const r = w.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round);
      });
    const staying = Array.from(el.querySelectorAll<HTMLElement>(".desk-glass:not(.leaving)"), w => w.getBoundingClientRect());
    const glassRects = [...staying, ...boxes].map(coords);
    const sent = JSON.stringify([glassRects, hits]);
    if (sent !== lastRects.current) { lastRects.current = sent; void invoke<boolean>("desk_rects", { rects: hits, glass: glassRects }).then(cover); }
  }, [menu, editing, hasGlass]);
  useLayoutEffect(() => {
    if (!shown) return;
    if (editing && previous.current) {
      for (const el of root.current?.querySelectorAll<HTMLElement>("[data-id]") ?? []) {
        if (!previous.current.has(el.dataset.id!)) {
          el.classList.add("arriving");
          settleUntil.current = performance.now() + SETTLE_MS;
        }
      }
    }
    previous.current = new Set(shown.map(p => p.id));
  }, [shown, editing]);
  useLayoutEffect(() => {
    sync();
    let raf = 0;
    const step = () => { sync(); if (performance.now() < settleUntil.current) raf = requestAnimationFrame(step); };
    if (performance.now() < settleUntil.current) raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [sync, shown, drag, editing, baseLayer, controlsLayer, vw, vh, leaving]);

  if (!shown) return <div ref={root} className="desk" />;

  const box = (p: Placed) => {
    if (drag?.id !== p.id) return place(p, g);
    if (drag.mode === "move") return { ...place(p, g), x: drag.x, y: drag.y };
    return { ...place(p, g), w: drag.w, h: drag.h };
  };
  const done = () => void invoke("desk_edit", { on: false });
  // Removing morphs the whole widget away, its glass included: the box shrinks (the glass pill follows it every
  // frame while it settles) and its content fades, then the layout lets it go.
  const remove = (id: string) => {
    if (leaving.includes(id)) return;
    const quiet = matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.pop === "Off";
    if (quiet) { save(shown.filter(o => o.id !== id)); return; }
    settleUntil.current = performance.now() + SETTLE_MS;
    setLeaving(l => [...l, id]);
  };
  const left = (id: string) => {
    setLeaving(l => l.filter(o => o !== id));
    save(shown.filter(o => o.id !== id));
  };
  // A dragged or resized widget stays inside the grid (clear of the Dock) and never covers another widget: it
  // slides along whatever it meets.
  const others = (id: string) => shown.filter(o => o.id !== id).map(o => place(o, g));
  const free = (id: string, x: number, y: number, w: number, h: number) =>
    x >= g.left && y >= g.top && x + w <= vw - g.left && y + h <= vh - BOTTOM
    && others(id).every(o => x >= o.x + o.w || x + w <= o.x || y >= o.y + o.h || y + h <= o.y);
  const startDrag = (e: ReactPointerEvent, p: Placed, mode: Drag["mode"]) => {
    if (!editing || e.button !== 0) return;
    e.stopPropagation();
    if (menu) { setMenu(null); return; }
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* a pointer that is already up */ }
    const b = place(p, g);
    setDrag({ id: p.id, mode, dx: e.clientX - b.x, dy: e.clientY - b.y, x: b.x, y: b.y, w: b.w, h: b.h });
  };
  const moveDrag = (e: ReactPointerEvent) => {
    if (!drag) return;
    const widget = shown.find(p => p.id === drag.id);
    if (!widget) { setDrag(null); return; }
    const b = place(widget, g);
    if (!drag.moved && Math.hypot(e.clientX - b.x - drag.dx, e.clientY - b.y - drag.dy) < TAP) return;
    if (drag.mode === "move") {
      const x = Math.min(Math.max(e.clientX - drag.dx, g.left), vw - g.left - drag.w);
      const y = Math.min(Math.max(e.clientY - drag.dy, g.top), vh - BOTTOM - drag.h);
      // As far as it can go towards the pointer, across first, then down, so it rests against what it meets.
      const nx = reach(drag.x, x, v => free(drag.id, v, drag.y, drag.w, drag.h));
      const ny = reach(drag.y, y, v => free(drag.id, nx, v, drag.w, drag.h));
      setDrag({ ...drag, moved: true, x: nx, y: ny });
      return;
    }
    // Follow the pointer continuously from the grab point, even when grabbed inside the arc.
    const w = Math.min(DIMS.medium[0] * g.scale, Math.max(DIMS.small[0] * g.scale, b.w + e.clientX - b.x - drag.dx));
    const h = Math.min(DIMS.large[1] * g.scale, Math.max(DIMS.small[1] * g.scale, b.h + e.clientY - b.y - drag.dy));
    const nw = reach(drag.w, w, v => free(drag.id, b.x, b.y, v, drag.h));
    setDrag({ ...drag, moved: true, w: nw, h: reach(drag.h, h, v => free(drag.id, b.x, b.y, nw, v)) });
  };
  const endDrag = () => {
    if (!drag) return;
    const p = shown.find(p => p.id === drag.id);
    // A click in edit mode is for changing the widget: its menu, or straight to the picker when it has no picture.
    if (p && !drag.moved) {
      if (drag.mode === "move") {
        if (p.kind === "image" && !p.src) pick(p.id);
        else setMenu({ id: p.id, x: drag.x + drag.dx, y: drag.y + drag.dy, sub: null });
      }
    } else if (p) save(drag.mode === "move" ? move(shown, drag.id, drag.x, drag.y, g)
      : resize(shown, drag.id, fitSize(shown, p, drag.w, drag.h, g), g));
    setDrag(null);
  };
  // Edit controls come in one widget after another, in reading order (--i, desk.css).
  const order = [...shown].sort((a, b) => a.row - b.row || a.col - b.col).map(p => p.id);
  const target = menu && shown.find(p => p.id === menu.id);
  // The Image widget's picture: the Windows file picker, then saved on the widget.
  /** The picture of an Image widget, or the folder of a Photos widget. */
  const pick = (id: string) => {
    const folder = shown?.find(o => o.id === id)?.kind === "photos";
    void invoke<string | null>("desk_pick_image", { folder }).then(src => {
      if (src && shown) save(shown.map(o => o.id === id ? { ...o, src } : o));
    });
  };

  return <div ref={root} className={`desk${editing ? " editing" : ""}${solid ? " solid" : ""}`}
    onPointerDown={e => { if (e.target === e.currentTarget) { if (menu) setMenu(null); else if (editing) done(); } }}>
    {baseLayer && <canvas ref={canvas} className="desk-canvas" />}
    {controlsLayer && <canvas ref={canvasTop} className="desk-canvas top" />}
    {shown.map(p => {
      const b = box(p), size = drag?.id === p.id && drag.mode === "size" ? fitSize(shown, p, drag.w, drag.h, g) : p.size;
      const going = leaving.includes(p.id);
      return <div key={p.id} data-id={p.id} className={`widget ${p.style}${drag?.id === p.id ? " dragging" : ""}${going ? " leaving" : ""}${p.style === "glass" && !solid && !pictured(p) ? " desk-glass" : ""}`}
        onAnimationEnd={e => { if (going && e.target === e.currentTarget) left(p.id); }}
        style={{ left: b.x, top: b.y, width: b.w, height: b.h, transitionProperty: drag?.id === p.id && drag.mode === "size" ? "none" : undefined }}
        onPointerDown={e => startDrag(e, p, "move")} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={() => setDrag(null)}
        onContextMenu={e => { e.preventDefault(); setDrag(null); setMenu({ id: p.id, x: e.clientX, y: e.clientY, sub: null }); }}>
        {/* Keyed by size: a new size fades in from a blur while the box morphs. */}
        <div key={size} className="face">
          {draw(p.kind, { size, width: b.w, height: b.h, scale: g.scale, twelve, city, fahrenheit, symbols, src: p.src, onPick: () => pick(p.id), id: p.id })}
        </div>
      </div>;
    })}

    {editing && shown.map(p => {
      const b = box(p);
      return <div key={p.id} data-id={p.id} className={`controls ${p.style}${drag?.id === p.id || leaving.includes(p.id) ? " hidden" : ""}`}
        style={{ left: b.x, top: b.y, width: b.w, height: b.h, ["--i" as string]: order.indexOf(p.id) }}>
        <IconButton className="remove" aria-label={`Remove ${p.kind}`} onPointerDown={e => e.stopPropagation()}
          onClick={() => remove(p.id)}><Icon name="minus" size="sm" /></IconButton>
        <span className="grip" aria-hidden onPointerCancel={() => setDrag(null)} onPointerDown={e => startDrag(e, p, "size")} onPointerMove={moveDrag} onPointerUp={endDrag}>
          <svg viewBox="0 0 46 46" fill="none" strokeLinecap="round" shapeRendering="geometricPrecision">
            <path className="grip-rim" d="M10 38.5C29 38.5 38.5 29 38.5 10" />
          </svg>
        </span>
      </div>;
    })}
    {target && <div ref={menus} className="desk-menus" style={{ left: Math.min(menu.x, vw - 380), top: Math.min(menu.y, vh - 270) }}>
      <Menu className="desk-menu mlist" role="menu" aria-label="Widget">
        {!editing && <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })} onClick={() => {
          setMenu(null);
          void invoke<number>("bar_monitor").then(monitor => emit("widgets:open", monitor));
        }}>Edit Widgets</MenuRow>}
        {(target.kind === "image" || target.kind === "photos") && <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); pick(target.id); }}>{target.kind === "image" ? (target.src ? "Change Picture…" : "Choose Picture…") : "Choose Folder…"}</MenuRow>}
        {target.kind === "photos" && <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); dispatchEvent(new CustomEvent("desk:next-photo", { detail: target.id })); }}>Next Photo</MenuRow>}
        {target.kind === "photos" && target.src && <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); save(shown.map(o => o.id === target.id ? { ...o, src: undefined } : o)); }}>Use Pictures Folder</MenuRow>}
        {(target.kind === "notes" || target.kind === "reminders") && <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); void invoke("desk_text_open", { name: target.kind }); }}>Open {target.kind}.md in Editor</MenuRow>}
        {(target.kind === "weather" || target.kind === "stocks") && <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); void invoke("open_settings", { route: "widgets" }); }}>{target.kind === "weather" ? "Change Location…" : "Change Symbols…"}</MenuRow>}
        <MenuRow aria-haspopup="menu" aria-expanded={menu.sub === "style"} onPointerEnter={() => setMenu({ ...menu, sub: "style" })}
          onClick={() => setMenu({ ...menu, sub: menu.sub === "style" ? null : "style" })}>Style<Icon name="chevron-right" size="sm" /></MenuRow>
        <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); void invoke("open_settings", { route: "widgets" }); }}>Widget Settings…</MenuRow>
        <Divider />
        <MenuRow onPointerEnter={() => setMenu({ ...menu, sub: null })}
          onClick={() => { setMenu(null); remove(target.id); }}>Remove Widget</MenuRow>
      </Menu>
      {menu.sub === "style" && <Menu className="desk-menu mlist" role="menu" aria-label="Style">
        {STYLES.map(s => <MenuRow key={s.style} role="menuitemradio" aria-checked={target.style === s.style}
          onClick={() => { setMenu(null); save(shown.map(o => o.id === target.id ? { ...o, style: s.style } : o)); }}>
          {s.name}{target.style === s.style && <Icon name="check" size="sm" />}</MenuRow>)}
      </Menu>}
    </div>}
  </div>;
}
