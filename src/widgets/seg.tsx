import type { MouseEvent, ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "../settings-bar";
import { PANEL_FOR, openPanel } from "../panel/open";

export type WidgetProps = { settings: Settings };

/** One widget's slot in the left pill; `open` names a target of the backend's `open` command, or a dock
 *  panel that replaces it (calendar, Quick Settings). */
export function Seg({ id, title, open, onClick, onContextMenu, className, children }: {
  id: string; title: string; open?: string; onClick?: () => void; onContextMenu?: (e: MouseEvent) => void; className?: string; children: ReactNode;
}) {
  const panel = open ? PANEL_FOR[open] : undefined;
  const click = onClick ?? (panel ? (e: MouseEvent<HTMLElement>) => openPanel(panel, e.currentTarget)
    : open ? () => void invoke("open", { what: open }) : undefined);
  return (
    <div className={`seg${click ? " tap" : ""}${className ? ` ${className}` : ""}`} data-widget={id} title={title} onClick={click} onContextMenu={onContextMenu}>
      {children}
    </div>
  );
}
