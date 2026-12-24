import { Surface } from "../ui/Surfaces";
// The Win key opens Windows Search, built on MacShell's (github.com/0-ss/MacShell, MIT, (c) 2026 Rickky): a 48 px glass
// search bar with round mode buttons beside it, centred 40 % down the screen. When results come in, the bar widens
// and becomes the top of one glass card that grows downward. Typing works the moment it opens. Ours adds the Windows
// side: settings pages and indexed files without a prefix, the power confirm, and pinning in the Apps grid.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { usePopupGlass } from "../material";
import { tokenMs } from "../ui/tokens";
import { onSetting, run, valueOf } from "../settings/actions";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { createFileSearch } from "./fileSearch";
import {
  ACTIONS, cleanPins, countLaunch, groupResults, isTypingKey, keepSelection, pinnedView, rankApps, relTime, spotResults, togglePin,
  type Entry, type FileHit, type Group, type Hit, type Mode, type Usage,
} from "./logic";
import { AppMenu, type AppAction } from "./Popups";
import { CONFIRM_MS, confirmPower } from "./power";
import { AppGrid, Results, type RecentItem } from "./Views";
import { preloadIcons } from "./AppIcon";

type Popup = { app: Entry; x: number; y: number } | null;
type Running = { name: string; hwnd: number };

const me = getCurrentWebviewWindow();
/** Room around Windows Search inside its window for the glass's shadow (CSS px; MENU_MARGIN in main.rs). */
const MARGIN = 24;

/** `snap`: the closed pose without a transition, about to open. */
type Phase = "hidden" | "snap" | "shown" | "folding";
type Pop = { ox: number; oy: number; pos: string };

/** MacShell's calm open and close: a 220 ms fade from 97 % (--d-base), a 160 ms fade to 98 % (--d-switch), no bounce
 *  (menu.css). The window hides when the close ends, so the next open starts from an empty frame. */
function usePop(box: React.RefObject<HTMLElement | null>, sync: React.MutableRefObject<() => void>) {
  const [phase, setPhase] = useState<Phase>("hidden");
  const phaseNow = useRef(phase);
  phaseNow.current = phase;
  const fold = useRef(0);
  useEffect(() => {
    const open = () => {
      clearTimeout(fold.current);
      if (phaseNow.current === "folding") { setPhase("shown"); return; }
      setPhase("snap");
      // Two frames: the closed pose must be drawn before the transition to the open one starts.
      requestAnimationFrame(() => requestAnimationFrame(() => setPhase(p => p === "snap" ? "shown" : p)));
    };
    const offs = [
      me.listen<Pop>("menu:pop", ({ payload }) => {
        const st = box.current!.style;
        st.setProperty("--ox", `${payload.ox - MARGIN}px`);
        st.setProperty("--oy", `${payload.oy - MARGIN}px`);
        open();
      }),
      // Opened again while closing (the window is still up): come back.
      me.listen("menu:open", () => { if (phaseNow.current === "folding") open(); }),
      me.listen("menu:close", () => setPhase((p) => (p === "shown" || p === "snap" ? "folding" : p))),
    ];
    return () => offs.forEach((o) => o.then((f) => f()));
  }, [box]);
  // The glass follows every frame while anything in Windows Search moves (open, close, the bar widening, the card growing).
  useEffect(() => {
    const el = box.current!;
    let moving = 0, raf = 0;
    const step = () => { sync.current(); raf = moving > 0 ? requestAnimationFrame(step) : 0; };
    const start = () => { moving++; if (!raf) step(); };
    const end = () => { moving = Math.max(0, moving - 1); sync.current(); };
    const follow = () => sync.current();
    document.addEventListener("gel", follow);
    el.addEventListener("transitionrun", start);
    el.addEventListener("transitionend", end);
    el.addEventListener("transitioncancel", end);
    return () => { document.removeEventListener("gel", follow); cancelAnimationFrame(raf); el.removeEventListener("transitionrun", start); el.removeEventListener("transitionend", end); el.removeEventListener("transitioncancel", end); };
  }, [box, sync]);
  useEffect(() => {
    if (phase !== "folding") return;
    fold.current = window.setTimeout(() => { void me.hide().finally(() => setPhase((p) => (p === "folding" ? "hidden" : p))); }, tokenMs("--d-switch"));
    return () => clearTimeout(fold.current);
  }, [phase]);
  return phase;
}
/** Closes Windows Search: it fades away, then hides (usePop). */
const hide = () => { void me.emitTo(me.label, "menu:close"); };

const MODES = [
  { id: "apps", label: "Apps", icon: "layout-grid" },
  { id: "files", label: "Files", icon: "file" },
  { id: "actions", label: "Actions", icon: "bolt" },
  { id: "clipboard", label: "Clipboard", icon: "clipboard" },
] as const;
/** Apps per grid row (menu.css .spot-grid), for Up and Down in Apps mode. */
const COLS = 7;
const appHit = (a: Entry): Hit => ({ kind: "app", name: a.name, path: a.path });
const cleanUsage = (v: unknown): Usage => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n === "number" && n > 0)) as Usage : {});

export default function Menu() {
  const input = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLElement>(null);
  const { canvasKey, sync } = usePopupGlass(canvas, box);
  const phase = usePop(box, sync);
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<Mode>(null);
  const [files, setFiles] = useState<FileHit[] | null>(null);
  const [clips, setClips] = useState<Hit[] | string>([]);
  const [sel, setSel] = useState(0);
  const selHit = useRef<Hit>();
  const [all, setAll] = useState<Entry[]>([]);
  const [running, setRunning] = useState<Running[]>([]);
  const [pins, setPins] = useState<string[]>(() => cleanPins(valueOf("menu.pins", [])));
  const [usage, setUsage] = useState<Usage>(() => cleanUsage(valueOf("menu.usage", {})));
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [popup, setPopup] = useState<Popup>(null);
  const [hoverLabel, setHoverLabel] = useState("");
  const hoverOff = useRef(0);
  /** Restart / Shut down / Sign out armed by a first press, and when. */
  const [armed, setArmed] = useState<{ what: string; at: number } | null>(null);

  const files$ = useMemo(() => createFileSearch((t, seq) => invoke<[number, FileHit[]]>("search_files", { q: t, seq }), (_t, hits) => setFiles(hits)), []);

  const focusSearch = useCallback(() => { input.current?.focus(); }, []);
  const reset = useCallback(() => {
    setQ(""); setMode(null); setPopup(null); setArmed(null); setFiles(null); setSel(0); setHoverLabel(""); files$.cancel();
  }, [files$]);

  // Every open: back to the start, cursor in search, fresh lists.
  useEffect(() => {
    const load = () => {
      // Icons warm up in the background (the window is built hidden at startup), so Apps opens with them drawn.
      invoke<Entry[]>("all_apps").then((l) => { setAll(l); void preloadIcons(l.map((a) => a.path), [44, 28]); }, () => {});
      invoke<RecentItem[]>("recent_files", { limit: 20 }).then(setRecent, () => {});
      invoke<{ name: string; hwnd: number }[]>("apps").then((l) => setRunning(l.filter((a) => a.hwnd).map(({ name, hwnd }) => ({ name, hwnd }))), () => {});
    };
    const open = () => { reset(); focusSearch(); load(); };
    open();
    const offOpen = me.listen("menu:open", open);
    // Fallback: whatever took focus inside the page, the window gaining focus puts it back in search.
    const offFocus = me.onFocusChanged(({ payload }) => { if (payload) focusSearch(); });
    const offPins = onSetting("menu.pins", (v) => setPins(cleanPins(v)));
    // Most of the window is transparent and still ours, so a click there never blurs it: close on it here
    // (clicks on other windows close through the window's blur in main.rs).
    // The mode button captures the drag. Its moving glass child ignores pointer events.
    const away = (e: PointerEvent) => { if (!(e.target as Element).closest?.(".island, .spot-mode, .popup")) hide(); };
    document.addEventListener("pointerdown", away);
    return () => { offOpen.then((f) => f()); offFocus.then((f) => f()); offPins(); document.removeEventListener("pointerdown", away); };
  }, [reset, focusSearch]);

  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(null), CONFIRM_MS); return () => clearTimeout(t); }, [armed]);

  const t = q.trim();
  // Files follow when the index does, only where they are shown.
  useEffect(() => {
    if (t) setFiles(null);
    files$.query(mode === null || mode === "files" ? t : "");
  }, [t, mode, files$]);

  const switchMode = (m: Mode) => {
    const next = m === mode ? null : m;
    setMode(next); setQ(""); setPopup(null); setArmed(null); focusSearch();
    // Clipboard history is read only when asked for, never kept (topbar clipboard_menu).
    if (next === "clipboard") {
      setClips([]);
      invoke<[string, string][]>("clipboard_menu", { pick: null })
        .then((rows) => setClips(rows.map(([id, text]) => ({ kind: "clip", name: text, path: id }))), (e) => setClips(String(e)));
    }
  };
  // The bar's placeholder names a mode button while the pointer is on it (MacShell; no tooltips).
  const hover = (label: string) => { clearTimeout(hoverOff.current); if (label) setHoverLabel(label); else hoverOff.current = window.setTimeout(() => setHoverLabel(""), 350); };

  const pinned = pinnedView(pins, all);
  const ranked = useMemo(() => rankApps(t, all, usage), [t, all, usage]);
  const now = Date.now();
  // What the card shows: the Apps grid, rows, or nothing (just the bar and its buttons).
  const { grid, groups } = useMemo((): { grid: { title: string; apps: Entry[] }[] | null; groups: Group[] } => {
    if (mode === "apps") return { grid: t ? [{ title: "Applications", apps: ranked }] : [{ title: "Pinned", apps: pinned }, { title: "All Apps", apps: all }], groups: [] };
    if (mode === "clipboard") {
      // Windows keeps no history until it is switched on (Settings > System > Clipboard, off by default).
      if (typeof clips === "string" && /off/i.test(clips)) return { grid: null, groups: [{ title: "Clipboard", hits: [{ kind: "setting", name: "Turn On Clipboard History…", path: "ms-settings:clipboard", detail: "System Settings" }] }] };
      const hits = typeof clips === "string" ? [] : clips.filter((c) => c.name.toLowerCase().includes(t.toLowerCase()));
      return { grid: null, groups: hits.length ? [{ title: "Clipboard", hits }] : [] };
    }
    if (mode === "files" && !t) return { grid: null, groups: recent.length ? [{ title: "Documents", hits: recent.map((r) => ({ kind: "file", name: r.name, path: r.path, detail: relTime(r.modified_ms, now) })) }] : [] };
    if (mode === "actions" && !t) return { grid: null, groups: [{ title: "Actions", hits: ACTIONS.map((a) => ({ kind: "action", name: a.name, path: a.uri, detail: "Action" })) }] };
    if (mode) return { grid: null, groups: groupResults(t, [], files, mode) };
    return { grid: null, groups: t ? [{ title: "Results", hits: spotResults(t, { apps: ranked, windows: running, files }) }] : [] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, t, ranked, files, clips, recent, all, pins, running]);
  const hits = useMemo(() => grid ? grid.flatMap((s) => s.apps.map(appHit)) : groups.flatMap((g) => g.hits), [grid, groups]);
  const empty = mode === "clipboard" ? (typeof clips === "string" ? clips : "No clipboard items")
    : mode === "files" ? (t ? (files ? "No files found" : "Searching…") : "Files you open show up here") : undefined;
  /** Results showing: the bar joins the card. */
  const joined = mode !== null || !!t;

  // An item picked with the arrows stays picked when more results arrive; otherwise the top stays picked.
  // A new query or mode starts at the top.
  const lastKey = useRef("");
  const moved = useRef(false);
  useEffect(() => {
    const key = `${mode}:${q}`;
    if (lastKey.current !== key) moved.current = false;
    const i = moved.current ? keepSelection(selHit.current, hits) : 0;
    lastKey.current = key;
    setSel(i);
    selHit.current = hits[i];
  }, [hits, q, mode]);
  const select = (i: number) => { moved.current = true; setSel(i); selHit.current = hits[i]; };

  // The glass follows the bar, the buttons and the card as they change.
  useLayoutEffect(() => { sync.current(); });

  const open = (path: string) => { void invoke("launch", { path }); hide(); };
  const launchApp = (path: string) => {
    const next = countLaunch(usage, path);
    setUsage(next); run("menu.usage", next);
    open(path);
  };
  const savePins = (next: string[]) => { setPins(next); run("menu.pins", next); };
  const appAction = (app: Entry, a: AppAction) => {
    setPopup(null);
    if (a === "pin") return savePins(togglePin(pins, app.path));
    if (a === "admin") void invoke("launch_admin", { path: app.path });
    if (a === "reveal") void invoke("reveal", { path: app.path });
    if (a === "uninstall") void invoke("launch", { path: "ms-settings:appsfeatures" });
    hide();
  };
  const power = (what: string) => {
    const at = Date.now();
    if (!confirmPower(what, at, armed?.what === what ? armed.at : null)) { setArmed({ what, at }); return; }
    setArmed(null);
    hide();
    void invoke("power", { what }).catch((e) => console.error("power", e));
  };
  const act = (h: Hit) => {
    if (h.kind === "action") {
      if (h.path.startsWith("power:")) return power(h.path.slice(6));
      void invoke(h.path === "studio:lock" ? "lock_open" : "open_settings", {}); return hide();
    }
    if (h.kind === "clip") {
      void invoke("clipboard_menu", { pick: h.path }).catch((e) => console.error("clipboard", e));
      return hide();
    }
    if (h.kind === "calc") { void navigator.clipboard.writeText(h.path).catch((e) => console.error("copy", e)); return hide(); }
    if (h.kind === "window") { void invoke("activate", { hwnd: Number(h.path.slice(5)) }); return hide(); }
    if (h.kind === "app") return launchApp(h.path);
    open(h.path);
  };
  // A first press on Restart, Shut down or Sign out asks for a second.
  const shown = armed ? groups.map((g) => ({ ...g, hits: g.hits.map((h) => h.path === `power:${armed.what}` ? { ...h, name: "Press again to confirm", detail: h.name } : h) })) : groups;

  // Keys anywhere: Esc clears, then leaves the mode, then closes; arrows move; Ctrl+1-4 pick a mode; typing goes to search.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (popup) setPopup(null);
        else if (q) setQ("");
        else if (mode) switchMode(null);
        else hide();
        return;
      }
      if (popup) return;
      if (e.ctrlKey && !e.altKey && /^[1-4]$/.test(e.key)) { e.preventDefault(); switchMode(MODES[+e.key - 1].id); return; }
      if (e.key === "Backspace" && !q && mode) { e.preventDefault(); switchMode(null); return; }
      const step = { ArrowDown: grid ? COLS : 1, ArrowUp: grid ? -COLS : -1, ArrowRight: grid ? 1 : 0, ArrowLeft: grid ? -1 : 0 }[e.key];
      if (step && hits.length) {
        e.preventDefault();
        select(Math.min(hits.length - 1, Math.max(0, sel + step)));
        return;
      }
      if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
        const el = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-path]")
          ?? document.querySelector<HTMLElement>(".sel[data-path]");
        if (el?.dataset.path) {
          e.preventDefault();
          const r = el.getBoundingClientRect();
          setPopup({ app: { path: el.dataset.path, name: el.dataset.name ?? "" }, x: r.left + 16, y: r.bottom });
        }
        return;
      }
      if (isTypingKey(e) && document.activeElement !== input.current) {
        e.preventDefault();
        setQ((v) => v + e.key);
        focusSearch();
      }
    };
    addEventListener("keydown", down);
    return () => removeEventListener("keydown", down);
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const h = hits[sel];
    if (h) act(h);
  };
  const onMenu = (app: Entry, x: number, y: number) => setPopup({ app, x, y });
  const current = MODES.find((m) => m.id === mode);
  // The bar's placeholder cross-fades with a blur when it changes (MacShell's morphing text): the old one leaves
  // while the new one comes in, each removed when its animation ends.
  const placeholder = hoverLabel || (current ? `Search ${current.label}` : "Windows Search");
  const [phs, setPhs] = useState([{ text: placeholder, id: 0 }]);
  useEffect(() => { setPhs((l) => l[l.length - 1].text === placeholder ? l : [...l.slice(-1), { text: placeholder, id: l[l.length - 1].id + 1 }]); }, [placeholder]);
  const phBox = useRef<HTMLSpanElement>(null);
  // MacShell's MorphText: the old word blurs out, shrinking to 94 % and stretching toward the new word's width, while the
  // new one comes into focus from 106 %, stretched to the old width, so one reads as turning into the other.
  useLayoutEffect(() => {
    const [o, n] = Array.from(phBox.current?.children ?? []) as HTMLElement[];
    if (!o || !n) return;
    const gone = phs[0].id, drop = () => setPhs((l) => l.filter((x) => x.id !== gone));
    const d = tokenMs("--d-tile");
    if (!d || document.documentElement.dataset.pop === "Off" || matchMedia("(prefers-reduced-motion: reduce)").matches) { drop(); return; }
    const css = getComputedStyle(document.documentElement), quint = css.getPropertyValue("--e-out-quint"), cubic = css.getPropertyValue("--e-out-cubic");
    const fit = (v: number) => Math.min(2.5, Math.max(.35, v)), wo = o.scrollWidth || 1, wi = n.scrollWidth || 1;
    const blur = "blur(var(--spot-morph-blur))";
    const runs = [
      o.animate({ opacity: [1, 0], filter: ["blur(0)", blur] }, { duration: d * .75, easing: cubic, fill: "forwards" }),
      o.animate({ transform: ["none", `scale(${fit(wi / wo) * .94}, .94)`] }, { duration: d, easing: quint, fill: "forwards" }),
      n.animate({ opacity: [0, 1], filter: [blur, "blur(0)"], transform: [`scale(${fit(wo / wi) * 1.06}, 1.06)`, "none"] }, { duration: d, easing: quint }),
    ];
    runs[1].finished.then(drop, () => {});
    return () => { runs.forEach((a) => a.cancel()); drop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phs.length > 1 ? phs[1].id : -1]);
  const isArmed = !!armed && hits[sel]?.path === `power:${armed.what}`;

  return (
    <>
    <canvas key={canvasKey} ref={canvas} className={`menu-glass ${phase}`} />
    <Surface as="main" ref={box} className={`menu ${phase}${joined ? " joined" : ""}`} material="glass" style={{ left: MARGIN, top: MARGIN }}>
      <div className={`spot-card${joined ? " island" : ""}`}>
        <div className="spot-top">
          <form className={`spot-pill${joined ? "" : " island"}`} role="search" onSubmit={submit}>
            <Icon name="search" size="bar" />
            {current && <Button type="button" className="spot-chip gel" tabIndex={-1} aria-label={`Leave ${current.label}`} onClick={() => switchMode(null)}>{current.label}</Button>}
            <span className="spot-field">
              {!q && <span ref={phBox} className="spot-ph" aria-hidden>{phs.map((p) => <span key={p.id}>{p.text}</span>)}</span>}
              <input ref={input} type="search" name="menu-search" aria-label={placeholder}
                autoComplete="off" spellCheck={false} value={q} onChange={(e) => setQ(e.currentTarget.value)} />
            </span>
            {q && <Button type="button" className="spot-clear gel" tabIndex={-1} aria-label="Clear" onClick={() => { setQ(""); focusSearch(); }}><Icon name="x" size="sm" /></Button>}
          </form>
          <div className="spot-modes" role="group" aria-label="Modes">
            {MODES.map((m, i) => (
              <Button type="button" key={m.id} className="spot-mode gel" style={{ "--i": i } as React.CSSProperties}
                aria-label={m.label} aria-pressed={mode === m.id} tabIndex={-1} disabled={joined}
                onPointerEnter={() => hover(m.label)} onPointerLeave={() => hover("")} onClick={() => switchMode(m.id)}><span className={`gel-part${joined ? "" : " island"}`}><Icon name={m.icon} size="bar" /></span></Button>
            ))}
          </div>
        </div>
        {joined && (
          <div className={`spot-res${isArmed ? " armed" : ""}`}>
            {grid ? <AppGrid sections={grid} sel={sel} onOpen={launchApp} onMenu={onMenu} />
              : <Results groups={shown} sel={sel} onOpen={act} onMenu={onMenu} empty={empty} />}
          </div>
        )}
      </div>
      {popup && (
        <AppMenu app={popup.app} x={popup.x} y={popup.y} pinned={pins.includes(popup.app.path)}
          onAction={(a) => appAction(popup.app, a)} onClose={() => setPopup(null)} />
      )}
    </Surface>
    </>
  );
}
