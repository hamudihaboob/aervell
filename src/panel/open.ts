import { invoke } from "@tauri-apps/api/core";

export type PanelKind = `dock:${string}` | "calendar" | "quick" | "widgets" | "tray" | "wifi" | "volume" | import("../topbar/menus").Left;
/** The backend `open` targets a dock panel now replaces. */
export const PANEL_FOR: Record<string, PanelKind | undefined> = { notifications: "calendar", quick: "quick" };

/** Opens a panel from the clicked part of the dock: centred on it along the dock, off its pill across it,
 *  and kept between the outer ends of the dock's pills (so a panel by an end lines up with that pill). */
export function openPanel(kind: PanelKind, el: HTMLElement) {
  const seg = el.getBoundingClientRect();
  const pill = (el.closest(".pill, .flat") ?? el).getBoundingClientRect();
  const dock = el.closest<HTMLElement>("[data-pos]");
  const vertical = dock?.dataset.pos === "Left" || dock?.dataset.pos === "Right";
  const rect = vertical ? [pill.left, seg.top, pill.width, seg.height] : [seg.left, pill.top, seg.width, pill.height];
  const all = [...(dock ?? document).querySelectorAll(".pill, .flat")].map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0);
  const start = Math.min(...all.map((r) => (vertical ? r.top : r.left)));
  const end = Math.max(...all.map((r) => (vertical ? r.bottom : r.right)));
  void invoke("panel", { kind, rect, pills: all.length ? [start, end - start] : null });
}

/** Opens a panel from a key (Win+A, Win+N, Win+B): from its part of the dock, or from the dock when that part is hidden. */
export function openFromKey(kind: PanelKind, root: ParentNode) {
  const part = root.querySelector<HTMLElement>(`[data-panel="${kind}"]`);
  const el = part && part.getBoundingClientRect().width > 0 ? part : root.querySelector<HTMLElement>(".dock");
  if (el) openPanel(kind, el);
}
