import { bounce, dockScale, speed as motionSpeed } from "./ui/shellMotion";
import { timing, reducedMotion } from "./ui/tokens";
import { Button } from "./ui/Button";
import { specials, specialOf, reorder, overSlot, withPins, type Pins, type Target } from "./dock-actions";
import { useLayoutEffect, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { followSettings, applyDesign } from "./design";
import { designTokens } from "./design-tokens";
import { useMaterial } from "./material";
import { shown as dockShown } from "./visibility";
import { darkInk, glassLuma } from "./colour";
import { arrangeApps, mergeProgress, wobble, barStyle, dockMetrics, dockTile, glassParams, hitRect, hoverPoint, hoverStrength, magnifyScale, MAX_ZOOM, timeFormat, vertical, type Position, type Settings } from "./settings-bar";
import { DockTile } from "./ui/DockTile";
import { bodyBox, separatorRatio } from "./dock-geometry";

/** The 2 px strip along the dock's screen edge that brings a peeked-away dock back. */
const edgeStrip = (pos: Position): number[] =>
  pos === "Top" ? [0, 0, innerWidth, 2] : pos === "Left" ? [0, 0, 2, innerHeight] : pos === "Right" ? [innerWidth - 2, 0, 2, innerHeight] : [0, innerHeight - 2, innerWidth, 2];
import studioLogo from "./assets/aervell.png";
import { solve } from "./spring";
import { pop } from "./ui/motion";
import { WidgetHost } from "./widgets";
import { dockIcon, iconPixels, PLATES, type IconBox } from "./icon";
import { appsFor, kept } from "./apps";
import { openFromKey, openPanel, type PanelKind } from "./panel/open";
import { folderName, folderPaths } from "./folders";
import { Icon } from "./ui/Icon";
import { trayHandlers, useTray } from "./tray";

/** A pinned tray icon in the dock's tray pill, CSS px. */
const TRAY_ICON = 16;

/** The live list with just-closed apps put back at their old slots, marked to fold away. */
function withLeaving(apps: DockApp[], leaving: { app: DockApp; at: number }[]) {
  const list = apps.map((app) => ({ app, out: false }));
  for (const { app, at } of [...leaving].sort((x, y) => x.at - y.at)) list.splice(Math.min(at, list.length), 0, { app, out: true });
  return list;
}

type DockApp = { id: string; name: string; path: string; running: boolean; count?: number; hwnd: number; pinned: boolean; monitor: number; src?: string; box?: IconBox; opened?: number };
type Pic = { src: string; box: IconBox };

const me = getCurrentWebviewWindow();
/** The Dock's tile size (setting dock.size), read when icons are rastered. */
let tileNow = 56;
/** Icons by path, shared across list refreshes, with how the Dock boxes them. */
const icons = new Map<string, Promise<Pic | undefined>>();
const iconFor = (path: string) => {
  // Sharp up to the Icon zoom slider's top, so moving the slider never needs new rasters; the shell's largest is 256 px.
  const px = Math.min(256, iconPixels(dockMetrics(tileNow).body, MAX_ZOOM, devicePixelRatio));
  const key = px + ":" + path;
  // A failed icon is dropped from the cache (retried next refresh) and never fails the whole list.
  if (!icons.has(key)) {
    icons.set(key, invoke<ArrayBuffer>("icon", { path }).then((b) => dockIcon(b, px, path)).catch(() => undefined).then((pic) => {
      if (!pic) icons.delete(key);
      return pic;
    }));
  }
  return icons.get(key)!;
};

const START_BOX: IconBox = PLATES ? { kind: "windows", size: .828, left: .086, top: .086 } : { kind: "bare", size: .96, left: .02, top: .02 };
// The bundled logo is centered and fills 95% of its width.
const STUDIO_BOX: IconBox = { kind: PLATES ? "dark" : "bare", size: 1, left: 0, top: 0 };
function FolderTile({ path, size }: { path: string; size: number }) {
  const [picture, setPicture] = useState<Pic>();
  useEffect(() => {
    let live = true;
    void iconFor(path).then(pic => { if (live) setPicture(pic); });
    return () => { live = false; };
  }, [path, size]);
  const name = folderName(path);
  return <Button className="ic" title={name} aria-label={name} aria-haspopup="dialog"
    onClick={e => context(e, { id: "folder", name, path, hwnd: 0, pinned: true })}
    onContextMenu={e => { e.preventDefault(); void invoke("launch", { path }); }}>
    <DockTile src={picture?.src} box={picture?.box}>{picture ? undefined : <Icon name="folder" />}</DockTile>
  </Button>;
}

function context(e: ReactMouseEvent<HTMLElement>, target: Target) {
  e.preventDefault();
  e.stopPropagation();
  openPanel(`dock:${JSON.stringify(target)}`, e.currentTarget);
}
/** The side pills (widgets; tray, Quick Settings and clock) are hidden for now. Their code and
 *  settings stay; Win+A/N/B open the panels from the Dock (panel/open.ts openFromKey). */
const SIDE_PILLS = false;
/** Envelope and y easing rate (1/s, settles in ~0.22 s) and the cursor spring's angular frequency (rad/s). */
const EASE = 18;
const CURSOR_SPRING = { response: 2 * Math.PI / 45, ratio: 1 };

/** Right-click opens the settings window (on Start: its system menu). */

/** One fixed 2x layer per icon. Hover never reflows the art inside it. */
const bodyVars = (st: CSSStyleDeclaration, tile: number) => {
  const b = bodyBox(tile, dockMetrics(tile).body, 1, devicePixelRatio || 1);
  st.setProperty("--bs", `${2*b.size}px`);
  st.setProperty("--bx", `${b.x}px`);
  st.setProperty("--by", `${b.y}px`);
};

const WindowsLogo = () => (
  <svg viewBox="0 0 24 24" width="24" height="24">
    {/* Without its blue plate the logo carries the blue itself. */}
    {!PLATES && <defs><linearGradient id="win-logo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#5fd0ff" /><stop offset="1" stopColor="#1a73e8" /></linearGradient></defs>}
    <path fill={PLATES ? "white" : "url(#win-logo)"} d="M2 2h9.5v9.5H2zM12.5 2H22v9.5h-9.5zM2 12.5h9.5V22H2zM12.5 12.5H22V22h-9.5z" />
  </svg>
);

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);

  const [joined, setJoined] = useState(false);
  const [solidBand, setSolidBand] = useState(false);
  const merge = useRef(0);
  const slosh = useRef(0);
  const lastHit = useRef("");
  // Where running apps' icons rest, for the minimize effect (src-tauri/src/window_fx.rs). After every render,
  // once the dock has settled; only changes are sent.
  const lastIcons = useRef("");
  useEffect(() => {
    if (cfg["dock.genie"] !== true) { lastIcons.current = ""; return; }
    const id = setTimeout(() => {
      const icons = [...document.querySelectorAll<HTMLElement>(".ic[data-hwnd]")].map((el) => {
        const r = (el.querySelector(".lift") ?? el).getBoundingClientRect();
        return [Number(el.dataset.hwnd), [r.x, r.y, r.width, r.height]];
      });
      const key = JSON.stringify([screenX, screenY, icons]);
      if (key !== lastIcons.current) { lastIcons.current = key; void invoke("dock_icons", { icons }).catch(() => {}); }
    }, 400);
    return () => clearTimeout(id);
  });
  const [apps, setApps] = useState<DockApp[]>([]);
  /** This dock's screen, refreshed with the app list (bars move when screens change). */
  const [barMonitor, setBarMonitor] = useState(0);
  // Apps that just closed, kept at their old slot while they fold away; ids that just arrived grow in.
  const [leaving, setLeaving] = useState<{ app: DockApp; at: number }[]>([]);
  const [arriving, setArriving] = useState<Set<string>>(new Set());
  const prevApps = useRef<DockApp[] | null>(null);
  const [now, setNow] = useState(new Date());
  const [cfg, setCfg] = useState<Settings>({});
  /** App tray icons; the pinned ones (Windows Settings shows them on the taskbar) sit in the tray pill. */
  const pinned = useTray(Math.ceil(TRAY_ICON * devicePixelRatio))?.filter((i) => i.pinned) ?? [];
  const restricted = me.label !== "bar" && cfg["general.glassEveryScreen"] === false;
  const { glass, solid, backdrop, canvasKey } = useMaterial(canvas, restricted);
  /** When each app first appeared, for the "As opened" order. */
  const firstSeen = useRef(new Map<string, number>());
  const [studioHwnd, setStudioHwnd] = useState(0);
  const studioOpen = studioHwnd !== 0;
  /** The dock's screen edge; read by the once-registered pointer handlers. */
  const pos = useRef<Position>("Bottom");
  /** Visibility (Desktop & Dock): `reveal` while the mouse is at the edge or on the dock; `desktop` while no window is in front. */
  const [reveal, setReveal] = useState(false);
  const [overlap, setOverlap] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const away = useRef(false);
  /** Hover strength from the Dock page's sliders (settings-bar.ts hoverStrength). */
  const strength = useRef(hoverStrength({}));
  // Text colour follows the glass's real brightness: a light surface over a dark desktop is still dark glass.
  const darkText = useRef(false);
  /** The Dock's tile size, read by the once-registered handlers. */
  const tile = useRef(56);
  const headroom = () => tile.current * strength.current.zoom;
  /** Magnification: the pointer along the Dock (null: resting), each tile's eased scale, the running frame loop. */
  const mag = useRef({ at: null as number | null, raf: 0, last: 0, scale: new WeakMap<HTMLElement, number>() });
  const refreshApps = useRef<() => void>(() => {});
  const [specialPic, setSpecialPic] = useState<Pic>();
  const [binPic, setBinPic] = useState<Pic>();
  const slot = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<"away" | "over" | null>(null);
  const [desktopDrag,setDesktopDrag] = useState(false);
  useEffect(()=>{
    // Explorer can still be delivering Drop when the mouse-up reaches our poller.
    let release = 0;
    const off = me.listen<boolean>("desktop:drag", e=>{
      clearTimeout(release);
      if(e.payload) setDesktopDrag(true);
      else release=window.setTimeout(()=>{setDesktopDrag(false);setDrag(null);},100);
    });
    return ()=>{ clearTimeout(release); void off.then(stop=>stop()); };
  },[]);
  useLayoutEffect(()=>{
    if (!desktopDrag || !slot.current) return;
    let last = "";
    const update = () => {
      const r=slot.current?.getBoundingClientRect();
      if(!r) return;
      const rect=[r.left,r.top,r.width,r.height].map(Math.round);
      const key=rect.join(",");
      if(key===last) return;
      last=key;
      void invoke("bin_target",{rect}).catch(console.error);
    };
    update();
    const observer=new ResizeObserver(update);
    observer.observe(slot.current);
    dock.current?.addEventListener("transitionend",update);
    const bar=dock.current;
    return ()=>{
      observer.disconnect();
      bar?.removeEventListener("transitionend",update);
      void invoke("bin_target",{rect:null}).catch(console.error);
    };
  },[desktopDrag]);
  const chosen = specialOf(cfg["dock.special"]);
  const chosenPath = specials[chosen];
  const special = drag || desktopDrag ? "Recycle Bin" : chosen;
  const showBin = special === "Recycle Bin" && !!binPic;
  const path = specials[special];
  const pins = useRef<Pins>({});
  useEffect(() => {
    pins.current = (cfg["dock.pins"] as Pins) ?? {};
    refreshApps.current();
  }, [cfg["dock.pins"]]);
  useEffect(() => {
    let active = true;
    // Keep both rasters mounted. Reversing a drag never clears the outgoing tile.
    void iconFor(specials["Recycle Bin"]).then(pic => { if (active && pic) setBinPic(pic); });
    if (chosenPath && chosen !== "Recycle Bin") {
      void iconFor(chosenPath).then(pic => { if (active) setSpecialPic(pic); });
    }
    return () => { active = false; };
  }, [chosenPath, cfg["dock.size"]]);
  useEffect(() => {
    const recycle = (paths:string[])=>{
      if(paths.length) void invoke("recycle_drop",{paths}).catch(err=>window.alert(String(err)));
    };
    const native=me.listen<string[]>("bin:drop",e=>recycle(e.payload));
    const off = me.onDragDropEvent(({payload}) => {
      if (payload.type === "leave" || !slot.current) { setDrag(null); return; }
      const hit = overSlot(payload.position.x, payload.position.y, devicePixelRatio, slot.current.getBoundingClientRect());
      if (payload.type !== "drop") { setDrag(hit ? "over" : "away"); return; }
      setDrag(null);
      if (hit) recycle(payload.paths);
    });
    return () => { void native.then(stop=>stop()); void off.then(stop => stop()); };
  }, []);

  const sync = () => {
    const pills = [...root.current!.querySelectorAll<HTMLElement>(".pill")];
    const bounds = pills.map((p) => p.getBoundingClientRect());
    const rects = [...bounds];
    const t = merge.current;
    // Expand each surface toward the midpoint of each gap, leaving its children anchored.
    if (t > 0 && !root.current!.classList.contains("full")) {
      const v = vertical(pos.current);
      const start = (r: DOMRect) => v ? r.top : r.left;
      const end = (r: DOMRect) => v ? r.bottom : r.right;
      const order = [...rects].sort((a, b) => start(a) - start(b));
      for (const [i, r] of order.entries()) {
        const a = i ? (end(order[i-1]) + start(r)) / 2 : 0;
        const b = i + 1 < order.length ? (end(r) + start(order[i+1])) / 2 : v ? innerHeight : innerWidth;
        const lo = start(r) + (a - start(r)) * t;
        const hi = end(r) + (b - end(r)) * t;
        rects[rects.indexOf(r)] = v ? new DOMRect(r.x, lo, r.width, hi-lo) : new DOMRect(lo, r.y, hi-lo, r.height);
      }
    }
    // Leaving the connected bar, each pill's width wobbles like jelly around its resting size.
    const w = slosh.current;
    const shown = w === 0 ? rects : rects.map((r) => vertical(pos.current) ? new DOMRect(r.x, r.y - w, r.width, r.height + 2*w) : new DOMRect(r.x - w, r.y, r.width + 2*w, r.height));
    glass.current?.setPills(shown, t);
    // Reuse the same interpolated bounds for the CSS material without a GL context.
    if (!glass.current) {
      for (const [i, el] of pills.entries()) {
        const base = bounds[i], r = shown[i];
        el.style.setProperty("--surface-inset",
          [r.top-base.top, base.right-r.right, base.bottom-r.bottom, r.left-base.left].map(n => n+"px").join(" "));
        el.style.setProperty("--surface-radius", "calc(var(--radius) * " + (1-t) + ")");
      }
    }
    // Peeked away: only a 2 px strip on the screen edge catches the mouse.
    const hit = away.current ? [edgeStrip(pos.current)] : rects.map((r, i) => hitRect(pos.current, r, pills[i] === dock.current ? headroom() : 0));
    // The window's own position is part of the key: set_hit stores screen coordinates, so a moved
    // window (Keep mode, a new edge) must resend rects that are unchanged inside it.
    const key = JSON.stringify([screenX, screenY, hit.map((r) => r.map(Math.round))]);
    // The bare pills too (not while peeked away): the system menu sits off them as the panels do.
    const bare = away.current ? undefined : rects.map((r) => [r.x, r.y, r.width, r.height]);
    if (key !== lastHit.current) { lastHit.current = key; invoke("set_hit", { rects: hit, pills: bare }); }
  };



  /** `at`: the cursor's client x (y on a vertical dock), or null to rest. */
  const magnify = (at: number | null) => {
    const m = mag.current;
    m.at = at;
    if (!m.raf) { m.last = performance.now(); m.raf = requestAnimationFrame(magStep); }
  };

  /** One frame of magnification: a raised cosine over 2.5 tiles (settings-bar.ts magnifyScale), measured against
   *  the tiles' unmagnified centres so the widening Dock never feeds back; each tile eases toward its target. */
  const magStep = (now: number) => {
    const m = mag.current, T = tile.current, v = vertical(pos.current);
    const dt = Math.min(64, now - m.last);
    m.last = now;
    const factor = motionSpeed();
    // The folded-away logo and quit apps (.out) take no room.
    const items = [...dock.current!.querySelectorAll<HTMLElement>(".ic:not(.out), .sep")];
    const widths = items.map((el) => (el.classList.contains("sep") ? T * separatorRatio : T));
    const r = dock.current!.getBoundingClientRect();
    const mid = v ? r.top + r.height / 2 : r.left + r.width / 2;
    let x = -widths.reduce((a, b) => a + b, 0) / 2, moving = false;
    items.forEach((el, i) => {
      const centre = x + widths[i] / 2;
      x += widths[i];
      if (el.classList.contains("sep")) return;
      const target = m.at === null ? 1 : magnifyScale(m.at - mid - centre, T, strength.current.zoom);
      const cur = m.scale.get(el) ?? 1;
      const s = dockScale(cur, target, dt, m.at === null, factor);
      if (s !== target) moving = true;
      m.scale.set(el, s);
      if (s === 1) el.style.removeProperty("--s");
      else el.style.setProperty("--s",String(s));
    });
    sync();
    m.raf = moving ? requestAnimationFrame(magStep) : 0;
  };

  /** Re-measure the pills every frame while a CSS transition moves their edges. */
  const follow = (ms: number) => {
    const until = performance.now() + ms;
    const step = () => { sync(); if (performance.now() < until) requestAnimationFrame(step); };
    step();
  };

  useEffect(() => {
    sync();
    // A move to a screen with another scale changes the whole-pixel body box.
    const onResize = () => { glass.current?.resize(); if (tile.current) bodyVars(root.current!.style, tile.current); sync(); };
    addEventListener("resize", onResize);
    // Widgets grow and shrink the side pills (a track starts, a battery appears); the glass and hit rects follow.
    const sides = new ResizeObserver(() => sync());
    root.current!.querySelectorAll(".side").forEach((s) => sides.observe(s));
    const offs: Promise<() => void>[] = [
      me.listen("glass:leave", () => magnify(null)),
      // Win+A, Win+N, Win+B on the main screen's dock (keys.rs).
      me.listen<{ kind: PanelKind }>("keys:panel", (e) => openFromKey(e.payload.kind, document)),
      me.onMoved(() => sync()),
    ];
    // Droplet hover: which pill the cursor is over, eased envelope, spring-smoothed x, eased y.
    const want = { index: -1, inside: false, x: 0, y: 0 };
    const cur = { index: -1, active: 0, x: 0, vel: 0, y: 1 };
    let hoverRaf = 0, lastT = 0;
    const step = (t: number) => {
      if (!glass.current) { hoverRaf = lastT = 0; return; }
      const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 1 / 60);
      lastT = t;
      const k = 1 - Math.exp(-EASE * dt);
      if (want.inside && (want.index !== cur.index || cur.active < 0.02)) {
        // A new pill, or the same one entered from rest: start under the cursor.
        Object.assign(cur, { index: want.index, active: 0, x: want.x, vel: 0, y: want.y });
      }
      cur.active += ((want.inside ? 1 : 0) - cur.active) * k;
      const next = solve({ x: cur.x, v: cur.vel }, want.x, dt, CURSOR_SPRING);
      cur.x = next.x;
      cur.vel = next.v;
      cur.y += (want.y - cur.y) * k;
      const pr = root.current!.querySelectorAll<HTMLElement>(".pill")[cur.index]?.getBoundingClientRect();
      const sigma = (pr ? (vertical(pos.current) ? pr.width : pr.height) : 44) * 0.6;
      glass.current?.setHover(cur.active > 0.003 ? cur.index : -1, cur.active * strength.current.deform, cur.x, cur.y, cur.vel, sigma);
      const moving = Math.abs((want.inside ? 1 : 0) - cur.active) > 0.003 || Math.abs(cur.vel) > 2 || Math.abs(want.x - cur.x) > 0.5 || Math.abs(want.y - cur.y) > 0.003;
      hoverRaf = moving ? requestAnimationFrame(step) : 0;
      if (!hoverRaf) lastT = 0;
    };
    const kick = () => { if (!hoverRaf) hoverRaf = requestAnimationFrame(step); };
    let hideTimer = 0;
    const onMove = (e: PointerEvent) => {
      clearTimeout(hideTimer);
      setReveal(true);
      if (!glass.current) return;
      const pills = [...root.current!.querySelectorAll<HTMLElement>(".pill")];
      const i = pills.findIndex((el) => {
        const [x, y, w, h] = hitRect(pos.current, el.getBoundingClientRect(), el === dock.current ? headroom() : 0);
        return e.clientX >= x && e.clientX <= x + w && e.clientY >= y && e.clientY <= y + h;
      });
      // Outside every pill the fading droplet still follows the cursor along the rim.
      const r = (pills[i] ?? pills[0]).getBoundingClientRect();
      const h = hoverPoint(pos.current, e.clientX, e.clientY, r, innerHeight);
      if (i < 0) { Object.assign(want, { inside: false, x: h.along }); kick(); return; }
      // y: -1 at the screen-edge rim, +1 at the inner rim.
      Object.assign(want, { index: i, inside: true, x: h.along, y: h.across });
      kick();
    };
    const onOut = () => { want.inside = false; kick(); };
    addEventListener("pointermove", onMove);
    addEventListener("blur", onOut);
    document.documentElement.addEventListener("pointerleave", onOut);
    offs.push(me.listen("glass:leave", onOut));
    offs.push(me.listen("glass:leave", () => { clearTimeout(hideTimer); hideTimer = window.setTimeout(() => setReveal(false), 500); }));
    offs.push(me.listen<boolean>("dock:overlap", e => setOverlap(e.payload)));
    offs.push(me.listen<boolean>("focus:desktop", (e) => setDesktop(e.payload)));
    invoke<boolean>("desktop_focused").then(setDesktop, () => {});
    // Apply the window list as soon as it arrives, even if a new shell icon is still loading.
    let gen = 0;
    let stopped = false;
    const refresh = async () => {
      if (stopped) return;
      const mine = ++gen;
      // Also re-asked here: at startup the settings window can open before this page listens for studio:open.
      invoke<number>("settings_open").then(setStudioHwnd, () => {});
      invoke<number>("bar_monitor").then(setBarMonitor, () => {});
      const raw = await invoke<DockApp[]>("apps").catch(() => undefined);
      if (!raw || mine !== gen) return;
      const list = withPins(raw, pins.current, a => ({...a, running:false, monitor:0}));
      setApps((previous) => {
        const old = new Map(previous.map((a) => [a.path, a]));
        return kept(previous, list.map((a) => ({ ...a, src: old.get(a.path)?.src, box: old.get(a.path)?.box })));
      });
      const next = await Promise.all(list.map(async (a) => {
        const pic = await iconFor(a.path);
        return { ...a, src: pic?.src, box: pic?.box };
      }));
      if (mine === gen) setApps((previous) => kept(previous, next));
    };
    refreshApps.current = () => void refresh();
    let dpi = devicePixelRatio;
    const rescale = () => {
      if (dpi === devicePixelRatio) return;
      dpi = devicePixelRatio;
      icons.clear();
      void refresh();
    };
    addEventListener("resize", rescale);
    let received = false;
    const layout = me.listen<boolean>("dock:connected", ({ payload }) => {
      received = true;
      setJoined(payload);
    });
    offs.push(layout);
    void layout.then(() => invoke<boolean>("dock_connected")).then(value => {
      if (!received && !stopped) setJoined(value);
    });
    const appsChanged = me.listen("apps:changed", refresh);
    offs.push(me.listen<number>("studio:open", (e) => setStudioHwnd(e.payload)));
    offs.push(appsChanged);
    refresh();
    void appsChanged.then(refresh, () => {});
    const runningTimer = setInterval(refresh, 15000);
    const tick = setInterval(() => setNow(was => { const d = new Date(); return d.getMinutes() === was.getMinutes() ? was : d; }), 1000);
    return () => {
      removeEventListener("resize", onResize);
      removeEventListener("resize", rescale);
      sides.disconnect();
      removeEventListener("pointermove", onMove);
      removeEventListener("blur", onOut);
      document.documentElement.removeEventListener("pointerleave", onOut);
      cancelAnimationFrame(hoverRaf);
      stopped = true;
      gen++;
      offs.forEach((p) => p.then((off) => off(), () => {}));
      clearInterval(tick);
      clearInterval(runningTimer);
      clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    const prev = prevApps.current;
    prevApps.current = apps;
    const ids = new Set(apps.map((a) => a.id));
    const factor = motionSpeed();
    if (prev && prev.length) {
      const old = new Set(prev.map((a) => a.id));
      const gone = prev.flatMap((app, at) => (ids.has(app.id) ? [] : [{ app, at }]));
      const fresh = apps.filter((a) => !old.has(a.id)).map((a) => a.id);
      if (gone.length) {
        setLeaving((l) => [...l.filter((x) => !ids.has(x.app.id)), ...gone]);
        setTimeout(() => setLeaving((l) => l.filter((x) => !gone.includes(x))), timing.dockRemove * factor);
      }
      if (fresh.length) {
        setArriving(new Set(fresh));
        setTimeout(() => setArriving(new Set()), timing.dockSettle * factor);
      }
    }
    setLeaving((l) => (l.some((x) => ids.has(x.app.id)) ? l.filter((x) => !ids.has(x.app.id)) : l));
    follow(timing.dockSettle * factor);
  }, [apps]);
  // Saved settings: load once, then follow every change (and live slider previews).
  useEffect(() => followSettings(setCfg).dispose, []);
  useLayoutEffect(() => {
    const p = { ...glassParams(cfg), backdrop };
    strength.current = hoverStrength(cfg);
    if (glass.current && p.backdrop && !p.clear) {
      glass.current.onBackdrop = (lum, shade) => {
        const level = glassLuma(lum, p.tint, p.tintRgb) * (1 - shade) + .06 * shade;
        const next = darkInk(level, darkText.current);
        if (next === darkText.current || !root.current) return;
        darkText.current = next;
        root.current.classList.toggle("light", next);
      };
    } else {
      darkText.current = false;
      root.current!.classList.remove("light");
    }
    glass.current?.setParams(p);
    const b = barStyle(cfg, solidBand), st = root.current!.style;
    const d = dockMetrics(dockTile(cfg));
    tile.current = d.tile;
    st.setProperty("--sep-ratio", String(separatorRatio));
    st.setProperty("--t", `${d.tile}px`);
    bodyVars(st, d.tile);
    st.setProperty("--gutter", `${Math.round(d.tile * .155)}px`);
    st.setProperty("--pad", `${d.pad}px`);
    st.setProperty("--body", `${d.body / d.tile}`);
    // A new Icon size rasters the icons again at the size they are drawn.
    if (tileNow !== d.tile) { tileNow = d.tile; refreshApps.current(); }
    st.setProperty("--h", `${b.height}px`);
    st.setProperty("--edge", `${(1-merge.current)*barStyle(cfg).edge}px`);
    st.setProperty("--radius", `${b.radius}px`);
    st.setProperty("--accent", b.accent);
    applyDesign(cfg);
    root.current!.classList.toggle("full", b.full);
    root.current!.dataset.pos = b.pos;
    pos.current = b.pos;
    glass.current?.setOrient(b.pos);
    sync();
  }, [cfg, solidBand, solid, backdrop]);
  useEffect(() => {
    if (!joined) setSolidBand(false);
    const from = merge.current, to = Number(joined);
    if (from === to) { setSolidBand(joined); return; }
    const start = performance.now();
    const reduced = reducedMotion();
    const speed = designTokens(cfg).speed;
    const edge = barStyle(cfg).edge;
    let frame = 0;
    let landed = 0;
    const animate = (now: number) => {
      const f = mergeProgress((now-start) / Math.abs(to-from), speed, reduced);
      merge.current = from + (to-from) * f;
      if (f >= 1 && !landed) landed = now;
      // Only on splitting: the pills keep shrinking a touch past rest, swing back wider, settle; icons stay put.
      slosh.current = landed && !joined ? -wobble(now - landed, speed, reduced) : 0;
      root.current!.style.setProperty("--edge", (1-merge.current)*edge + "px");
      sync();
      glass.current?.flushFrame();
      if (f < 1 || slosh.current !== 0 || now === landed) frame = requestAnimationFrame(animate);
      else setSolidBand(joined);
    };
    frame = requestAnimationFrame(animate);
    return () => { cancelAnimationFrame(frame); slosh.current = 0; };
  }, [joined, cfg, solid]);
  const isAway = !desktopDrag && !drag && !dockShown(cfg["general.visibility"], { reveal, desktop, overlap });
  useEffect(() => { away.current = isAway; root.current!.classList.toggle("away", isAway); follow(timing.dockFollow * motionSpeed()); }, [isAway]);
  const logoWasOpen = useRef(false);
  useLayoutEffect(() => {
    const s = dock.current?.querySelector<HTMLElement>(".ic.studio");
    if (!studioOpen && !logoWasOpen.current) return;
    logoWasOpen.current = studioOpen;
    follow(timing.pop * motionSpeed());
    return s ? pop(s, { from: "dock", opening: studioOpen, sideways: vertical(pos.current) }) : undefined;
  }, [studioOpen]);

  const fmt = timeFormat(cfg);
  const time = now.toLocaleTimeString(fmt.locale, { hour: "2-digit", minute: "2-digit", hour12: fmt.hour12 });
  for (const a of apps) if (!firstSeen.current.has(a.id)) firstSeen.current.set(a.id, firstSeen.current.size);
  const shown = arrangeApps(cfg, appsFor(barMonitor, apps, cfg["widgets.appsOnDock"]).map((a) => ({ ...a, opened: firstSeen.current.get(a.id) })));
  const pressed = useRef<{x:number;y:number;active:boolean;to:string}|null>(null);
  const suppress = useRef(false);
  const clearDrag = (el:HTMLElement)=>{
    el.style.translate="";
    el.classList.remove("dragging");
    dock.current?.querySelector(".insert")?.classList.remove("insert");
    pressed.current=null;
  };
  const pill = solidBand ? "flat" : "pill";

  return (
    <div ref={root} className="dock-ink" onContextMenu={e=>e.preventDefault()}>
      <canvas key={canvasKey} ref={canvas} />
      {pill === "flat" && <div className="pill fullbar" />}
      {SIDE_PILLS && <div className="side left">
        <WidgetHost settings={cfg} pill={pill} />
      </div>}
      <div className={`${pill} dock`} ref={dock} onMouseMove={(e) => {if(!pressed.current?.active) magnify(vertical(pos.current) ? e.clientY : e.clientX)}} onMouseLeave={() => magnify(null)}>
        <div ref={slot} data-bin={showBin || undefined} className={`ic start${drag === "over" ? " drop-target" : ""}`} aria-label={special === "Windows" ? "Start" : special}
          onClick={() => path ? invoke("launch", {path}) : invoke("toggle_menu", { search:false })}
          onContextMenu={e => context(e, {name:special, path, id:"special", hwnd:0, pinned:false})}>
          {chosenPath && chosen !== "Recycle Bin"
            ? <DockTile layer="primary-art" src={specialPic?.src} box={specialPic?.box} />
            : <DockTile layer="primary-art" box={START_BOX}><WindowsLogo /></DockTile>}
          <DockTile layer="bin-art" src={binPic?.src} box={binPic?.box} />
        </div>
        <div className="sep" aria-hidden />
        {(
          <Button data-hwnd={studioHwnd || undefined} className={`ic studio${studioOpen ? "" : " out"}`} aria-hidden={!studioOpen} tabIndex={studioOpen ? 0 : -1} type="button" aria-label="Aervell settings" onContextMenu={e => context(e, {name:"Aervell", id:"studio", path:"", hwnd:0, pinned:false})} onClick={() => invoke("toggle_settings")}>
            <DockTile running src={studioLogo} box={STUDIO_BOX} />
          </Button>
        )}
        {folderPaths(cfg["dock.folders"]).map(path => <FolderTile key={path} path={path} size={Number(cfg["dock.size"])} />)}
        {withLeaving(shown, leaving).map(({ app: a, out }) => (
          <div className={`ic${out ? " out" : arriving.has(a.id) ? " in" : ""}`} key={a.id} data-hwnd={a.running && !out ? a.hwnd : undefined} aria-hidden={out || undefined} aria-label={a.name} onContextMenu={e => context(e, {id:a.id,name:a.name,path:a.path,hwnd:a.hwnd,pinned:a.pinned})}
            data-app={a.id}
            onPointerDown={e=>{
              if(e.button!==0 || !e.isPrimary) return;
              suppress.current=false;
              pressed.current={x:e.clientX,y:e.clientY,active:false,to:a.id};
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e=>{
              const p=pressed.current;
              if(!p || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const dx=e.clientX-p.x, dy=e.clientY-p.y;
              if(!p.active && Math.hypot(dx,dy)<6) return;
              if(!p.active) { p.active=true; magnify(null); }
              const el=e.currentTarget, v=vertical(pos.current);
              el.classList.add("dragging");
              el.style.translate="";
              const r=el.getBoundingClientRect();
              const delta=v?e.clientY-r.top-r.height/2:e.clientX-r.left-r.width/2;
              let distance=Infinity;
              for(const item of dock.current!.querySelectorAll<HTMLElement>("[data-app]:not(.out)")){
                const rect=item.getBoundingClientRect();
                const d=Math.abs(v?e.clientY-rect.top-rect.height/2:e.clientX-rect.left-rect.width/2);
                if(d<distance) {distance=d;p.to=item.dataset.app!;}
                item.classList.remove("insert");
              }
              if(p.to!==a.id) dock.current?.querySelector(`[data-app="${CSS.escape(p.to)}"]`)?.classList.add("insert");
              el.style.translate=v?"0 "+delta+"px":delta+"px 0";
            }}
            onPointerUp={e=>{
              const p=pressed.current;
              clearDrag(e.currentTarget);
              if(!p?.active) return;
              suppress.current=true;
              if(p.to===a.id) return;
              const saved=Array.isArray(cfg["dock.order"])?cfg["dock.order"] as string[]:[];
              const value=reorder(saved,shown.map(app=>app.id),a.id,p.to);
              void invoke("set_setting",{id:"dock.order",value}).then(()=>invoke("set_setting",{id:"widgets.appOrder",value:"Custom"}));
            }}
            onLostPointerCapture={e=>clearDrag(e.currentTarget)}
            onClick={(e) => {
              if(suppress.current) {suppress.current=false;return;}
              if (a.running && (a.count ?? 0) > 1) {
                void invoke("dock_window", { hwnd: a.hwnd, target: a.hwnd, action: "cycle", shown: [] })
                  .catch(() => refreshApps.current());
                return;
              }
              if (a.running) { void invoke("activate", { hwnd: a.hwnd }); return; }
              void invoke("launch", { path: a.path });
              bounce(e.currentTarget.querySelector(".lift"), tile.current, pos.current);
            }}
            onWheel={(e) => { if (a.running && e.deltaY) void invoke("app_volume", { hwnd: a.hwnd, up: e.deltaY < 0 }).catch(() => {}); }}>
            <DockTile running={a.running} count={a.count} src={a.src} box={a.box} />
          </div>
        ))}

      </div>
      {SIDE_PILLS && <div className="side right">
        <div className={`${pill} tray`}>
          <div className="seg tap" title="Show hidden icons" data-panel="tray" onClick={(e) => openPanel("tray", e.currentTarget)}><Icon bare name="chevron-up" /></div>
          {pinned.map((i) => (
            <div className="seg tap tray-pin" key={i.id} title={i.tip} {...trayHandlers(i.id)}>
              {i.src && <img src={i.src} alt="" width={TRAY_ICON} height={TRAY_ICON} draggable={false} />}
            </div>
          ))}
          <div className="seg tap" title="Quick Settings" data-panel="quick" onClick={(e) => openPanel("quick", e.currentTarget)}>
            <Icon bare name="wifi" />
            <Icon bare name="volume" />
          </div>
          <div className="seg tap clock" title="Calendar and notifications" data-panel="calendar" onClick={(e) => openPanel("calendar", e.currentTarget)}><b>{time}</b><span>{now.toLocaleDateString()}</span></div>
        </div>
      </div>}
    </div>
  );
}
