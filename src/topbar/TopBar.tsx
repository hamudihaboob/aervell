import { fitRect, parse } from "../desk/wallpaper";
import { crossfadeHeading } from "../ui/shellMotion";
import { BarTrigger } from "../ui/BarTrigger";
import { Button } from "../ui/Button";
import { applyDesign, followSettings } from "../design";
import { headings, type Left } from "./menus";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Icon } from "../ui/Icon";
import { trayHandlers, useTray } from "../tray";
import { clockText, msToNextMinute } from "./clock";
import { timeFormat, type Settings } from "../settings-bar";
import { type MenuKind } from "./status";

/** Windows logo, drawn in the bar's ink. */
function Logo() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
      <path fill="currentColor" d="M2 2h9.5v9.5H2zM12.5 2H22v9.5h-9.5zM2 12.5h9.5V22H2zM12.5 12.5H22V22h-9.5z" />
    </svg>
  );
}

function AppHeading() {
  const [name, setName] = useState(headings.app);
  const wrapper = useRef<HTMLSpanElement>(null);
  const current = useRef<HTMLSpanElement>(null);
  const outgoing = useRef<HTMLSpanElement>(null);
  const prior = useRef("");

  useEffect(() => {
    let closed = false, revision = 0;
    const read = async () => {
      const id = ++revision;
      const label = await invoke<string>("topbar_name").catch(() => "");
      if (!closed && id === revision) setName(label || headings.app);
    };
    const off = getCurrentWebviewWindow().listen("topbar:app", read);
    void off.then(read);
    return () => { closed = true; void off.then(f => f()); };
  }, []);

  useLayoutEffect(() => {
    const box = wrapper.current!, text = current.current!, old = outgoing.current!;
    // Measure the natural label independently of the animated width, including
    // when the variable font finishes loading after the first frame.
    const size = () => { box.style.width = text.offsetWidth + "px"; };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(text);
    const previous = prior.current;
    prior.current = name;
    const cancel = previous && previous !== name ? crossfadeHeading(old, text, previous) : undefined;
    return () => {
      observer.disconnect();
      cancel?.();
    };
  }, [name]);

  return <span className="app-heading" ref={wrapper}>
    <span ref={outgoing} aria-hidden="true" />
    <span ref={current}>{name}</span>
  </span>;
}

function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setTimeout(() => setNow(new Date()), msToNextMinute(now));
    return () => clearTimeout(t);
  }, [now]);
  return now;
}

/** [shown, covered, tint, wallpaper, live] from topbar.rs: over a maximized app the bar slides away and comes back at the top edge. */
type BarState = [boolean, boolean, number[] | null, number[] | null, boolean];
function useBarState(): BarState {
  const [state, setState] = useState<BarState>([true, false, null, null, false]);
  useEffect(() => {
    let needInitial = true;
    const off = getCurrentWebviewWindow().listen<BarState>("topbar:state", (e) => {
      needInitial = false;
      setState(e.payload);
    });
    void off.then(() => invoke<BarState | null>("topbar_state")).then((initial) => {
      if (needInitial && initial) setState(initial);
    });
    return () => { needInitial = false; void off.then((f) => f()); };
  }, []);
  return state;
}

/** Left headings optionally switch on hover. Status buttons always require a click. */
export default function TopBar() {
  const [hour12, setHour12] = useState<boolean>();
  const { date, time } = clockText(useMinute(), navigator.language, hour12);
  const [shown, covered, tint, wallpaper, live] = useBarState();
  const [open, setOpen] = useState<MenuKind | null>(null);
  const [mode,setMode] = useState<unknown>("Click");
  useEffect(() => followSettings(s => { applyDesign(s); setMode(s["general.menuSwitch"]); setHour12(timeFormat(s as Settings).hour12); }).dispose, []);
  const pinned = useTray(Math.ceil(16 * devicePixelRatio))?.filter((i) => i.pinned);

  useEffect(() => {
    const off = listen("panel:hidden", () => setOpen(null));
    return () => { void off.then(f=>f()); };
  }, []);

  // A browser pointer event cannot reach an app in another process through
  // transparent WebView pixels. Give the native hit test just the buttons.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = listen<number>("widgets:open", async ({ payload }) => {
      if (!payload || await invoke<number>("bar_monitor") !== payload) return;
      const button = strip.current?.querySelector<HTMLElement>('[data-panel="quick"]');
      if (!button) return;
      const r = button.getBoundingClientRect();
      setOpen("quick");
      // The bar may be slid offscreen. Anchor to its revealed position.
      await invoke("panel", { kind: "widgets", rect: [r.left, 0, r.width, r.height], pills: null });
    });
    return () => { void off.then(f => f()); };
  }, []);
  useLayoutEffect(() => {
    const bar = strip.current!;
    const buttons = Array.from(bar.querySelectorAll("button"));
    let frame = 0;
    let last = "";
    const measure = () => {
      const rects = buttons.map(button => {
        const {x,y,width,height} = button.getBoundingClientRect();
        return [x,y,width,height];
      });
      const key = JSON.stringify(rects);
      if (key !== last) {
        last = key;
        void invoke("topbar_buttons", {rects});
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    buttons.forEach(b => observer.observe(b));
    const slide = (event: TransitionEvent) => {
      if (event.target !== bar || event.propertyName !== "transform") return;
      cancelAnimationFrame(frame);
      const step = () => {
        measure();
        if (bar.getAnimations().some(a => a.playState === "running")) frame = requestAnimationFrame(step);
      };
      step();
    };
    bar.addEventListener("transitionrun",slide);
    bar.addEventListener("transitionend",measure);
    measure();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      bar.removeEventListener("transitionrun",slide);
      bar.removeEventListener("transitionend",measure);
    };
  },[pinned?.map(i=>i.id).join(",")]);

  const show = (kind: MenuKind, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setOpen(kind);
    void invoke("panel", { kind, rect: [r.left, r.top, r.width, r.height], pills: null });
  };
  const triggers = { active: open, mode, show };
  return (
    <div ref={strip} data-tinted={tint ? (tint[0] * 299 + tint[1] * 587 + tint[2] * 114 > 143000 ? "light" : "dark") : undefined} style={tint ? { "--bar-tint": tint.join(" ") } as React.CSSProperties : undefined} onContextMenu={e=>e.preventDefault()} className={`topbar${shown ? "" : " away"}${covered ? " covered" : ""}`}>
      <div className="group">
        <BarTrigger aria-label="Aervell menu" kind="system" {...triggers}><Logo /></BarTrigger>
        {(Object.keys(headings) as Left[]).slice(1).map(k => <BarTrigger key={k} kind={k} {...triggers}>{k === "app" ? <AppHeading /> : headings[k]}</BarTrigger>)}
      </div>
      {wallpaper && <WallpaperStrip key={wallpaper.join()} rect={wallpaper} live={live} />}
      <div className="group">
        <BarTrigger aria-label="Hidden tray icons" kind="tray" {...triggers}><Icon name="mb-chevron-down" size="bar" /></BarTrigger>
        {pinned?.map((i) => (
          <Button type="button" key={i.id} className="item ico tray-app" aria-label={i.tip.split("\n")[0] || "App icon"} title={i.tip} {...trayHandlers(i.id)}>
            {i.src && <img src={i.src} alt="" width={16} height={16} draggable={false} />}
          </Button>
        ))}
        <BarTrigger aria-label="Control Center" kind="quick" {...triggers}><Icon name="mb-switches" size="bar" /></BarTrigger>
        <BarTrigger aria-label={`${date} ${time}`} kind="calendar" {...triggers}>{date}<b>{time}</b></BarTrigger>
      </div>
    </div>
  );
}

// Keep the strip at physical resolution. Blur only the wallpaper, extending
// the edge pixels so the top and bottom do not fade into transparency.
function WallpaperStrip({ rect, live }: { rect: number[]; live: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [left, top, right, bottom] = rect;
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    let generation = 0;
    let stopped = false;
    let timer: number;
    let received = false;
    async function frame() {
      const start = performance.now();
      try {
        const data = await invoke<ArrayBuffer>("topbar_frame");
        if (stopped || !data.byteLength) return;
        const width = new DataView(data).getUint32(0, true);
        const pixels = new ImageData(new Uint8ClampedArray(data, 4), width);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== pixels.height) canvas.height = pixels.height;
        ctx.putImageData(pixels, 0, 0);
        received = true;
      } finally {
        // Cap readback at 30 fps and never queue behind an unfinished frame.
        if (!stopped) timer = window.setTimeout(frame, Math.max(0, 1000 / 30 - (performance.now() - start)));
      }
    }
    async function draw() {
      if (received) return;
      const current = ++generation;
      const { fit, part, image } = parse(await invoke<ArrayBuffer>("topbar_wallpaper"));
      if (current !== generation || received || !image.length) return;
      const bitmap = await createImageBitmap(new Blob([image.slice()]));
      try {
        if (current !== generation || received) return;
        canvas.width = right - left;
        canvas.height = Math.round(canvas.clientHeight * devicePixelRatio);
        ctx.imageSmoothingQuality = "high";
        if (fit === "tile") {
          ctx.fillStyle = ctx.createPattern(bitmap, "repeat")!;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        } else {
          const r = fitRect(fit, bitmap.width, bitmap.height, canvas.width, bottom - top, part);
          ctx.drawImage(bitmap, r.x, r.y, r.w, r.h);
        }
      } finally { bitmap.close(); }
    }
    const refresh = () => void draw().catch(console.error);
    const off = listen("desk:wallpaper", refresh);
    window.addEventListener("resize", refresh);
    refresh();
    if (live) void frame();
    return () => {
      stopped = true;
      clearTimeout(timer);
      generation++;
      window.removeEventListener("resize", refresh);
      void off.then(stop => stop());
    };
  }, [left, top, right, bottom, live]);
  return <>
    <svg aria-hidden="true" width="0" height="0" style={{ position: "absolute" }}>
      <filter id="wallpaper-blur" colorInterpolationFilters="sRGB">
        <feGaussianBlur stdDeviation="6" edgeMode="duplicate" />
      </filter>
    </svg>
    <canvas aria-hidden="true" className="bar-wallpaper" ref={ref} />
  </>;
}
