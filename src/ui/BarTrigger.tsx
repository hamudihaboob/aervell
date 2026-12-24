import type { ReactNode } from "react";
import { hoverSwitch, isLeft } from "../topbar/menus";
import type { MenuKind } from "../topbar/status";
import { Button } from "./Button";

const shape: Partial<Record<MenuKind, string>> = { calendar: " clock", system: " logo", app: " app", window: "" };
type Props = {
  kind: MenuKind;
  active: MenuKind | null;
  mode: unknown;
  show: (kind: MenuKind, anchor: HTMLElement) => void;
  "aria-label"?: string;
  children: ReactNode;
};

/** One stable native hit target. Only left headings can opt into hover switching. */
export function BarTrigger({ kind, active, mode, show, children, ...label }: Props) {
  const expanded = active === kind;
  return <Button {...label} data-panel={kind} aria-expanded={expanded}
    aria-haspopup={isLeft(kind) ? "menu" : "dialog"}
    className={`item${shape[kind] ?? (isLeft(kind) ? "" : " ico")}${expanded ? " open" : ""}`}
    onMouseEnter={e => { if (hoverSwitch(mode, active, kind)) show(kind, e.currentTarget); }}
    onMouseDown={e => e.preventDefault()}
    onClick={e => show(kind, e.currentTarget)}>{children}</Button>;
}
