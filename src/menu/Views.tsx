import { Button } from "../ui/Button";
// Spotlight's result sheet: grouped rows (search, Files, Actions, Clipboard) and the Apps grid.
import { useLayoutEffect, useRef } from "react";
import { Icon } from "../ui/Icon";
import { AppIcon } from "./AppIcon";
import { type Entry, type Group, type Hit } from "./logic";

export type RecentItem = { name: string; path: string; modified_ms: number; dir: boolean };
/** Opens a context menu for an app at a point (right click, or Menu key on a focused item). */
export type OnMenu = (app: Entry, x: number, y: number) => void;

const menuAt = (app: Entry, on: OnMenu) => (e: React.MouseEvent) => { e.preventDefault(); on(app, e.clientX, e.clientY); };
const HIT_ICON: Record<Hit["kind"], string> = { app: "app-window", setting: "settings", file: "file", web: "globe", action: "power", clip: "clipboard", window: "layout-dashboard", calc: "search" };

/** Keeps the picked item in view as the arrows move. */
function useSelVisible(sel: number) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current?.querySelector(".sel")?.scrollIntoView({ block: "nearest" }); }, [sel]);
  return box;
}

export function Results({ groups, sel, onOpen, onMenu, empty }: {
  groups: Group[]; sel: number; onOpen: (h: Hit) => void; onMenu: OnMenu; empty?: string;
}) {
  const box = useSelVisible(sel);
  let i = 0;
  return (
    <div ref={box} className="spot-list" role="listbox" aria-label="Results">
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title}>
          {groups.length > 1 && <h2 className="spot-sec">{g.title}</h2>}
          {g.hits.map((h) => {
            const me = i++;
            const app = h.kind === "app" ? { name: h.name, path: h.path } : null;
            return (
              <Button type="button" role="option" aria-selected={me === sel} key={`${h.kind}:${h.path}`}
                className={`spot-row${me === sel ? " sel" : ""}`} data-path={app?.path} data-name={app?.name}
                onClick={() => onOpen(h)} onContextMenu={app ? menuAt(app, onMenu) : undefined}>
                {h.kind === "app" || h.kind === "file" ? <AppIcon path={h.path} fallback={HIT_ICON[h.kind]} size={28} />
                  : <span className="tile-icon"><Icon name={HIT_ICON[h.kind]} size="xl" /></span>}
                <span className="spot-name">{h.name}</span>
                {h.detail && <span className="spot-detail">{h.detail}</span>}
              </Button>
            );
          })}
        </section>
      ))}
      {!groups.length && empty && <p className="spot-empty">{empty}</p>}
    </div>
  );
}

/** Apps mode: pinned first, then every app, as a grid (Spotlight's Apps browse view). */
export function AppGrid({ sections, sel, onOpen, onMenu }: {
  sections: { title: string; apps: Entry[] }[]; sel: number; onOpen: (path: string) => void; onMenu: OnMenu;
}) {
  const box = useSelVisible(sel);
  let i = 0;
  return (
    <div ref={box} className="spot-list" role="listbox" aria-label="Apps">
      {sections.filter((s) => s.apps.length).map((s) => (
        <section key={s.title} aria-label={s.title}>
          <h2 className="spot-sec">{s.title}</h2>
          <div className="spot-grid">
            {s.apps.map((a) => {
              const me = i++;
              return (
                <Button type="button" role="option" aria-selected={me === sel} key={`${s.title}:${a.path}`}
                  className={`spot-app${me === sel ? " sel" : ""}`} data-path={a.path} data-name={a.name}
                  onClick={() => onOpen(a.path)} onContextMenu={menuAt(a, onMenu)}>
                  <AppIcon path={a.path} size={44} /><span className="spot-app-name">{a.name}</span>
                </Button>
              );
            })}
          </div>
        </section>
      ))}
      {i === 0 && <p className="spot-empty">No apps found</p>}
    </div>
  );
}
