import { invoke } from "@tauri-apps/api/core";
import { Badge, Button, IconButton } from "../ui/Controls";
import { Module } from "../ui/Surfaces";
import { Icon } from "../ui/Icon";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PAGES, preferences, searchPages } from "./features";
import { FeatureRow } from "./Controls";
import { resetPreferences } from "./actions";
import { Toast } from "./Toast";

// Layout, sizes and colours follow MacShell's settings window (MIT, (c) 2026 Rickky, github.com/0-ss/MacShell,
// MacShell/MacDock.qml prefsWindow): sidebar with search and grouped pane badges, a < > pill and the pane title,
// inset cards of rows. Rewritten for React; the Windows caption buttons replace its traffic lights.

const isTauri = "__TAURI_INTERNALS__" in window;
async function windowDo(what: "minimize" | "toggleMaximize" | "close") {
  if (!isTauri) return;
  if (what === "minimize") return invoke<void>("minimize_settings");
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow()[what]();
}

/** True while the window is maximised, so the caption button shows Restore. */
function useMaximized() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    if (!isTauri) return;
    let off: (() => void) | undefined, gone = false;
    import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const w = getCurrentWindow();
      const check = () => w.isMaximized().then(setMax, () => {});
      check();
      const un = await w.onResized(check);
      if (gone) un(); else off = un;
    });
    return () => { gone = true; off?.(); };
  }, []);
  return max;
}

/** The pane a route such as "#/dock" names. */
const routed = () => PAGES.find((p) => p.id === location.hash.replace(/^#\/?/, "").split("/")[0])?.id;

/** The shown pane with back and forward history (MacShell's go / back / forward). */
function usePanes() {
  const [nav, setNav] = useState({ cur: routed() ?? PAGES[0].id, back: [] as string[], fwd: [] as string[] });
  const go = (id: string) => setNav((n) => id === n.cur ? n : { cur: id, back: [...n.back, n.cur], fwd: [] });
  const goBack = () => setNav((n) => n.back.length ? { cur: n.back[n.back.length - 1], back: n.back.slice(0, -1), fwd: [...n.fwd, n.cur] } : n);
  const goForward = () => setNav((n) => n.fwd.length ? { cur: n.fwd[n.fwd.length - 1], back: [...n.back, n.cur], fwd: n.fwd.slice(0, -1) } : n);
  useEffect(() => {
    const follow = () => { const id = routed(); if (id) go(id); };
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);
  return { ...nav, go, goBack, goForward };
}

function Reset({ refresh }: { refresh: () => void }) {
  const [reset, setReset] = useState<"idle" | "confirm" | "saving">("idle");
  const [error, setError] = useState("");
  async function restore() {
    setReset("saving");
    setError("");
    try {
      await resetPreferences(preferences());
    } catch (e) { setError(String(e)); }
    finally { refresh(); setReset("idle"); }
  }
  return (
    <Module as="div" className="prefs-card" onKeyDown={(e) => { if (e.key === "Escape" && reset === "confirm") setReset("idle"); }}>
      <div className="row">
        <div className="row-text">
          <span className="row-label">Reset to defaults</span>
          <span className="row-hint" role={error ? "alert" : undefined}>{error || "Restore default settings and enable launch at sign-in. Your pins and icon order stay."}</span>
        </div>
        <div className="row-controls">
          {reset === "idle" ? <Button className="prefs-btn" onClick={() => setReset("confirm")}>Reset…</Button> : <>
            <Button autoFocus disabled={reset === "saving"} className="prefs-btn" onClick={() => setReset("idle")}>Cancel</Button>
            <Button disabled={reset === "saving"} className="prefs-btn prefs-btn-danger" onClick={restore}>{reset === "saving" ? "Resetting…" : "Reset"}</Button>
          </>}
        </div>
      </div>
    </Module>
  );
}

export default function Settings() {
  const maximized = useMaximized();
  const panes = usePanes();
  const [query, setQuery] = useState("");
  const [revision, refresh] = useState(0);
  const shown = searchPages(query);
  const page = PAGES.find((p) => p.id === panes.cur) ?? PAGES[0];
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const list = nav.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>('[aria-current="page"]');
    if (active) list.style.setProperty("--selection-y", active.offsetTop + "px");
    else list.style.removeProperty("--selection-y");
    list.toggleAttribute("data-positioned", !!active);
  }, [page.id, query]);
  return <div className="prefs">
    <aside className="prefs-side" data-tauri-drag-region>
      <strong className="prefs-name" data-tauri-drag-region>Aervell</strong>
      <label className="prefs-search">
        <Icon name="search" size="md" />
        <input type="search" name="settings-search" placeholder="Search" aria-label="Search settings" autoComplete="off" spellCheck={false}
          value={query} onChange={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }} />
      </label>
      <nav ref={nav} className="prefs-nav" aria-label="Settings">
        {shown.map((p, i) => (
          <Button key={p.id} className={`prefs-item${i > 0 && shown[i - 1].group !== p.group ? " prefs-gap" : ""}`}
            aria-current={p.id === page.id ? "page" : undefined} onClick={() => panes.go(p.id)}>
            <Badge icon={p.icon} tint={p.tint} /><span>{p.title}</span>
          </Button>
        ))}
        {!shown.length && <p className="prefs-empty">No Results</p>}
      </nav>
    </aside>
    <header className="prefs-head" data-tauri-drag-region>
      <div className="prefs-pill">
        <IconButton aria-label="Back" disabled={!panes.back.length} onClick={panes.goBack}><Icon name="chevron-left" size="xl" /></IconButton>
        <IconButton aria-label="Forward" disabled={!panes.fwd.length} onClick={panes.goForward}><Icon name="chevron-right" size="xl" /></IconButton>
      </div>
      <h1 className="prefs-title" data-tauri-drag-region>{page.title}</h1>
      {isTauri && <div className="caption">
        <Button className="caption-btn" aria-label="Minimise" onClick={() => windowDo("minimize")}>{""}</Button>
        <Button className="caption-btn" aria-label={maximized ? "Restore" : "Maximise"} onClick={() => windowDo("toggleMaximize")}>{maximized ? "" : ""}</Button>
        <Button className="caption-btn caption-close" aria-label="Close" onClick={() => windowDo("close")}>{""}</Button>
      </div>}
    </header>
    <main className="prefs-page" key={page.id}>
      {page.sections.map((section) => (
        <section key={section.title} aria-label={section.title}>
          {section.title !== page.title && <h2 className="prefs-label">{section.title}</h2>}
          <Module as="div" className="prefs-card" key={revision}>
            {section.features.map((f) => <FeatureRow key={f.id} f={f} />)}
          </Module>
        </section>
      ))}
      {page.id === "general" && <Reset refresh={() => refresh((n) => n + 1)} />}
    </main>
    <Toast />
  </div>;
}
