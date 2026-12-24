import { pop } from "../ui/motion";
import { popupExit } from "../ui/shellMotion";
import { Surface } from "../ui/Surfaces";
import DockMenu from "./DockMenu";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { usePopupGlass } from "../material";
import type { PanelKind } from "./open";
import Calendar from "./Calendar";
import { readNotes } from "../notes";
import Quick from "./Quick";
import Tray from "./Tray";
import { VolumeMenu, WifiMenu } from "./Menus";
import BarMenu, { endMenuSession } from "./BarMenus";
import { snapshot, morphControls, handoff, isControl, popupScale } from "./controlMotion";
import { headings, isLeft } from "../topbar/menus";

const me = getCurrentWebviewWindow();
/** Room around the panel inside its window for the shadow (CSS px; .stage in panel.css). */
const MARGIN = 24;
type Fit = { left?: number; ticket?: number; pos: string; ox: number; oy: number };
/** `snap`: placed in the folded pose without a transition, about to pop. */
type Phase = "snap" | "shown" | "folding" | "hidden";

// Counter fractional layout zoom for small labels and the symbol row, without scaling the text layer.
function fixedText(zoom:number, dpr:number) {
  const size=(n:number)=>Math.round(n*dpr)/(zoom*dpr)+"px";
  return {"--text-body":size(13),"--lh-body":size(16),
    "--text-callout":size(12),"--lh-callout":size(15),
    // Whole pixels, or a still knob and a moving one round to different heights.
    "--choice-h":size(33)};
}

const KINDS: PanelKind[] = ["quick", "widgets", "tray", "wifi", "volume", ...Object.keys(headings) as PanelKind[]];
const isQuick = (kind: PanelKind) => kind === "quick" || kind === "widgets";
const kindOf = (s: string): PanelKind => s.startsWith("dock:") ? s as PanelKind : KINDS.find((k) => k === s) ?? "calendar";
const NAMES: Record<PanelKind, string> = { quick: "Quick Settings", widgets: "Widgets", calendar: "Calendar", tray: "Hidden icons", wifi: "Wi-Fi", volume: "Sound", ...headings };

export default function Panel() {
  const [kind, setKind] = useState<PanelKind>(kindOf(location.hash.slice(1)));
  const controls = isControl(kind) || kind.startsWith("dock:");
  const [phase, setPhase] = useState<Phase>(location.hash === "#idle" ? "hidden" : "snap");
  const switching = useRef(false);
  /** Bumped on every open, so the panel re-reads its state and the calendar returns to today. */
  const [opened, setOpened] = useState(0);
  const [incoming, setIncoming] = useState<{ kind: PanelKind; id: number } | null>(null);
  const request = useRef(0);
  const source = useRef<ReturnType<typeof snapshot>>(null);
  const ticket = useRef<number | undefined>(undefined);
  const fitSequence = useRef(0);
  const clearSource = () => {
    source.current?.ghost.remove();
    source.current = null;
  };
  const current = useRef(kind);
  current.current = kind;
  const zoom = isControl(kind) ? popupScale(24, screen.width, screen.height) : 1;
  /** The content has what it needs to lay out at its real size: the pop waits for it, so the panel never grows mid-pop. */
  const [ready, setReady] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { canvasKey, sync: fitGlass, paint } = usePopupGlass(canvas, box);
  const foldTimer = useRef(0);

  /** The phase as of the last render, for event handlers. */
  const phaseNow = useRef<Phase>(phase);
  phaseNow.current = phase;
  /** A panel asked for while another was on screen: it opens once that one has folded away. */
  const next = useRef<string | null>(null);
  const start = (k: string) => {
    clearTimeout(foldTimer.current);
    clearSource();
    setIncoming(null);
    switching.current = false;
    setKind(kindOf(k));
    setOpened(++request.current);
    setReady(false);
    setPhase("snap");
  };

  const close = () => {
    endMenuSession();
    clearSource();
    ++request.current;
    setIncoming(null);
    setPhase(p => p === "shown" || p === "snap" ? "folding" : p);
  };

  /** The shared canvas follows the panel or its individual Control Center tiles. */
  const sync = () => fitGlass.current();

  // Keep Quick mounted so subpages retain radio state. Capture the old layout
  // before React swaps children, then reuse the status popup fit and morph.
  const navigateQuick = (change: () => void) => {
    if (phaseNow.current !== "shown" || request.current !== opened || !box.current) return;
    source.current = snapshot(box.current);
    change();
    setPhase("snap");
  };

  // Rebind after each keyed handoff. Only sample while a glass boundary is moving.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let raf = 0;
    let moving = false;
    const follow = () => { if (!el.closest(".root")?.querySelector(".departing")) sync(); };
    const step = () => {
      follow();
      raf = moving ? requestAnimationFrame(step) : 0;
    };
    const track = (e: TransitionEvent) => {
      if (e.target !== el || e.propertyName !== "transform") return;
      moving = e.type === "transitionrun";
      if (!raf) step();
    };
    const events = ["transitionrun", "transitionend", "transitioncancel"] as const;
    events.forEach(name => el.addEventListener(name, track));
    // Tiles and knobs in jelly motion (ui/gel.ts) ask for a paint in their own frame.
    document.addEventListener("gel", follow);
    return () => {
      cancelAnimationFrame(raf);
      events.forEach(name => el.removeEventListener(name, track));
      document.removeEventListener("gel", follow);
    };
  }, [opened]);


  useEffect(() => {
    const offs = [
      // Prepare the next status panel without hiding the native window or waiting for the fold.
      me.listen<string>("panel:open", (e) => {
        const target = kindOf(e.payload);
        if (target === "calendar") void readNotes().catch(() => {});
        if (phaseNow.current === "shown" && (handoff(current.current, target) || (isLeft(current.current) && isLeft(target)))) {
          setIncoming({ kind: target, id: ++request.current });
        } else if (phaseNow.current === "hidden" || phaseNow.current === "snap") start(target);
        else { next.current = target; close(); }
      }),
      me.listen("panel:close", close),
    ];
    if (location.hash === "#idle") void Promise.all(offs).then(() => invoke("panel_ready"));
    const esc = (e: KeyboardEvent) => { if (!e.defaultPrevented && e.key === "Escape") { next.current = null; close(); } };
    addEventListener("keydown", esc);
    return () => { offs.forEach((p) => p.then((f) => f())); removeEventListener("keydown", esc); };
  }, []);

  /** Sizes and places the window around the panel (the backend shows it), and aims the pop at the click. */
  const fit = (morph = false, resizeOnly = false) => {
    const sequence = ++fitSequence.current;
    // Layout size: the folded pose's scale must not shrink the window.
    const { offsetWidth: w, offsetHeight: h } = box.current!;
    // Reserve room once for the widest possible side list. Only actual content gets hit-tested.
    const parent = box.current!.querySelector<HTMLElement>(".menu-stack > .mlist");
    const branches = Array.from(parent?.querySelectorAll<HTMLElement>("[data-child-count]") ?? []);
    const reserve = parent && branches.length ? [
      parent.offsetWidth + 3 + 365 + 2*MARGIN,
      Math.max(parent.offsetHeight, ...branches.map(b =>
        Math.min(screen.availHeight-90, b.offsetTop + 10 + Number(b.dataset.childCount)*24))) + 2*MARGIN,
    ] : null;
    return invoke<Fit>("panel_fit", { reserve, resizeOnly, width: Math.ceil(w * zoom) + 2 * MARGIN, height: Math.ceil(h * zoom) + 2 * MARGIN, inset: MARGIN, morph }).then((f) => {
      if (opened !== request.current || sequence !== fitSequence.current || !box.current) return;
      ticket.current = f.ticket;
      const stage = box.current.parentElement!;
      const left = (MARGIN + (f.left ?? 0)) + "px";
      const moved = stage.style.left !== left;
      stage.style.left = left;
      const st = box.current!.style;
      st.setProperty("--ox", `${(f.ox - MARGIN) / zoom}px`);
      st.setProperty("--oy", `${(f.oy - MARGIN) / zoom}px`);
      // Repositioning the stage doesn't trigger ResizeObserver. Draw the glass
      // at its final native anchor even when the host window kept its size.
      if (resizeOnly && moved && !stage.parentElement?.querySelector(".departing")) sync();
    });
  };

  // Measure, let the backend place and show the window, then pop from the clicked part of the dock.
  useLayoutEffect(() => {
    if (phase !== "snap" || !ready) return;
    let live = true;
    fit(!!source.current).then(() => {
      if (live) setPhase("shown");
    }, (e) => console.error("panel_fit", e));
    return () => { live = false; };
  }, [phase, kind, opened, ready, zoom]);

  // Animate only the glass under left menu labels. Right controls keep their shared morph.
  useLayoutEffect(() => {
    if (phase !== "shown" && phase !== "folding") return;
    if ((!controls || kind.startsWith("dock:")) && phase === "shown") {
      const el = box.current!;
      (el.querySelector<HTMLElement>('input:enabled,[role="slider"],[role="switch"]:enabled') ?? el.querySelector<HTMLElement>(".mlist"))?.focus({preventScroll:true});
      if (canvas.current) canvas.current.style.transformOrigin = el.parentElement!.style.left + " 24px";
    }
    if (phase === "shown" && source.current) {
      const previous = source.current;
      source.current = null;
      const id = ticket.current;
      const initialHeight = box.current!.offsetHeight;
      return morphControls(box.current!, previous, paint, () => {
        sync();
        if ((isQuick(kind) || kind === "calendar") && box.current?.offsetHeight !== initialHeight) {
          void fit(false, true).catch(() => {});
        } else if (id != null) void invoke("panel_settle", { ticket: id });
      });
    }
    const opening = phase === "shown";
    return pop(box.current!, controls ? { from: "controls", opening, sync }
      : { from: "menu", opening, sync, switching: switching.current, canvas: canvas.current });
  }, [phase]);

  // Content that arrives later (Quick Settings' state) grows the panel: the window follows.
  useEffect(() => {
    if (phase !== "shown") return;
    const el = box.current!;
    let w = el.offsetWidth, h = el.offsetHeight;
    const ro = new ResizeObserver(() => {
      if (opened !== request.current || (w === el.offsetWidth && h === el.offsetHeight)) return;
      w = el.offsetWidth; h = el.offsetHeight;
      const morphing = el.closest(".root")?.querySelector(".departing");
      if (morphing && (isQuick(kind) || kind === "calendar")) return; // Keep the full native region until the morph finishes.
      if (!morphing) sync();
      fit(false, true).catch(() => {});
    });
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, [phase]);

  useEffect(() => {
    if (phase !== "folding") return;
    foldTimer.current = window.setTimeout(() => {
      // Hidden at the end of the fold, so its last drawn frame is empty; a waiting panel opens after.
      void me.hide().finally(() => {
        setPhase("hidden");
        const k = next.current;
        next.current = null;
        if (k) start(k);
        // The menu bar marks its open item until the panel is gone.
        else void emit("panel:hidden");
      });
    }, popupExit(controls ? "controls" : "menu"));
    return () => clearTimeout(foldTimer.current);
  }, [phase]);

  // A keyed sibling can load while the outgoing menu remains visible. Ignore late
  // responses, including fallback timers that fire after a successful load.
  const prepared = useRef(-1);
  const panel = (kind: PanelKind, id: number, pending: boolean) => {
    const onReady = () => {
      if (request.current !== id || prepared.current === id) return;
      prepared.current = id;
      if (pending) {
        switching.current = isLeft(kind);
        source.current = box.current ? snapshot(box.current) : null;
        setIncoming(null);
        setKind(kind);
        setOpened(id);
        setPhase("snap");
      }
      setReady(true);
    };
    return (
      <Surface material="glass" key={id} ref={pending ? null : box} style={{ zoom, display: pending ? "none" : undefined,
          ...(isQuick(kind) ? fixedText(zoom,devicePixelRatio) : {}) }}

        className={["panel", kind.startsWith("dock:") ? "dock-menu" : isQuick(kind) ? "quick" : kind, phase].join(" ")} role="dialog" aria-label={NAMES[kind] ?? "Dock actions"}>
          {kind.startsWith("dock:") ? <DockMenu target={JSON.parse(kind.slice(5))} close={close} onReady={onReady} />
            : isQuick(kind) ? <Quick initialWidgets={kind === "widgets"} close={close} onReady={onReady} navigate={navigateQuick} />
            : kind === "tray" ? <Tray onReady={onReady} />
            : kind === "wifi" ? <WifiMenu close={close} onReady={onReady} />
            : kind === "volume" ? <VolumeMenu close={close} onReady={onReady} />
            : isLeft(kind) ? <BarMenu sync={sync} kind={kind} close={close} onReady={onReady} /> : <Calendar close={close} onReady={onReady} />}
      </Surface>
    );
  };

  return (
    <div onContextMenu={e=>e.preventDefault()} className={`root ${phase}${controls ? " controls" : " left-menu"}`}>
      <canvas key={canvasKey} ref={canvas} />
      <div className="stage">
        {phase !== "hidden" && panel(kind, opened, false)}
        {incoming && panel(incoming.kind, incoming.id, true)}
      </div>
    </div>
  );
}
