// App tray icons from the dock's tray host (src-tauri/src/tray.rs): the hidden-icons panel shows all of
// them, the dock's tray pill the ones Windows Settings shows on the taskbar ("pinned").
import { useEffect, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import studioLogo from "./assets/aervell.png";
import { iconUrl } from "./icon";

export type TrayIcon = { id: number; tip: string; pinned: boolean; rev: number; src?: string };
type Click = "left" | "double" | "right";

/** Columns of the hidden-icons grid for `n` icons: roughly square like Windows' own flyout, at least 4,
 *  wide enough for 6 rows, at most 8 (past 48 icons it scrolls). */
export const trayColumns = (n: number) => Math.min(8, Math.max(4, Math.ceil(Math.sqrt(n)), Math.ceil(n / 6)));

/** Pictures by id, revision and size; a new revision (the app changed its icon) fetches again. */
const pictures = new Map<string, Promise<string | undefined>>();
function picture(i: TrayIcon, px: number) {
  if (i.id === 0) return Promise.resolve(studioLogo); // Reserved for Studio in tray.rs
  const key = `${i.id}:${i.rev}:${px}`;
  if (!pictures.has(key)) pictures.set(key, invoke<ArrayBuffer>("tray_icon", { id: i.id }).then((b) => iconUrl(b, px)).catch(() => undefined));
  return pictures.get(key)!;
}

/** The live icon list, each with its picture `px` device pixels square; undefined until it first arrives. */
export function useTray(px: number): TrayIcon[] | undefined {
  const [list, setList] = useState<TrayIcon[]>();
  useEffect(() => {
    let live = true, seq = 0;
    const show = (icons: TrayIcon[]) => {
      const mine = ++seq;
      void Promise.all(icons.map(async (i) => ({ ...i, src: await picture(i, px) }))).then((l) => { if (live && mine === seq) setList(l); });
    };
    invoke<TrayIcon[]>("tray_icons").then(show, () => {});
    const off = listen<TrayIcon[]>("tray:icons", (e) => show(e.payload));
    return () => { live = false; void off.then((f) => f()); };
  }, [px]);
  return list;
}

// Context-menu keys may report (0,0). Never anchor a menu off the button.
export function trayPoint(r: Pick<DOMRect,"left"|"top"|"width"|"height">, x?: number, y?: number): [number,number] {
  return x != null && y != null && x >= r.left && x < r.left+r.width && y >= r.top && y < r.top+r.height
    ? [x,y] : [r.left+r.width/2, r.top+r.height/2];
}

/** Clicks the icon's app as Windows' tray does; its menu opens at `el`. */
export function trayClick(id: number, kind: Click, el: HTMLElement, event?: MouseEvent<HTMLElement>) {
  const r = el.getBoundingClientRect();
  void invoke("tray_click", { id, kind, point: trayPoint(r,event?.clientX,event?.clientY), rect: [r.left, r.top, r.width, r.height] }).catch(() => {});
}

/** Mouse handlers for one icon button: left, double and right click (the right click's menu is the app's own). */
export const trayHandlers = (id: number) => ({
  onClick: (e: MouseEvent<HTMLElement>) => { if (e.detail < 2) trayClick(id, "left", e.currentTarget); },
  onDoubleClick: (e: MouseEvent<HTMLElement>) => trayClick(id, "double", e.currentTarget),
  onContextMenu: (e: MouseEvent<HTMLElement>) => { e.preventDefault(); e.stopPropagation(); trayClick(id, "right", e.currentTarget, e); },
});
