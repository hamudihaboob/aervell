import { Menu, MenuRow } from "../ui/Menu";
// An app's right-click menu inside Spotlight.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon";
import { isPackaged, type Entry } from "./logic";

export type AppAction = "pin" | "admin" | "reveal" | "uninstall";

function Popup({ x, y, label, children, onClose }: { x: number; y: number; label: string; children: React.ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  // Kept inside the window: flipped up or left when it would run off an edge.
  useLayoutEffect(() => {
    // x, y are window coordinates; the popup sits in the menu box, so it is placed and kept inside that.
    const r = ref.current!.getBoundingClientRect();
    const box = (ref.current!.offsetParent ?? document.body).getBoundingClientRect();
    const [bx, by] = [x - box.left, y - box.top];
    const top = by + r.height > box.height - 8 ? by - r.height : by;
    setPos({ left: Math.max(8, Math.min(bx, box.width - r.width - 8)), top: Math.max(8, Math.min(top, box.height - r.height - 8)) });
    ref.current!.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [x, y]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    addEventListener("mousedown", away, true);
    return () => removeEventListener("mousedown", away, true);
  }, [onClose]);
  return <Menu ref={ref} className="popup" role="menu" aria-label={label} style={pos}>{children}</Menu>;
}

const Item = ({ icon, label, onClick, danger }: { icon?: string; label: string; onClick: () => void; danger?: boolean }) => (
  <MenuRow className={`popup-item${danger ? " danger" : ""}`} onClick={onClick}>
    {icon ? <Icon name={icon} size="lg" /> : <span className="popup-gap" />}{label}
  </MenuRow>
);

export function AppMenu({ app, x, y, pinned, onAction, onClose }: {
  app: Entry; x: number; y: number; pinned: boolean; onAction: (a: AppAction) => void; onClose: () => void;
}) {
  const store = isPackaged(app.path);
  return (
    <Popup x={x} y={y} label={app.name} onClose={onClose}>
      <Item label={pinned ? "Unpin from Start" : "Pin to Start"} onClick={() => onAction("pin")} />
      {!store && <Item label="Run as administrator" onClick={() => onAction("admin")} />}
      {!store && <Item icon="folder" label="Open file location" onClick={() => onAction("reveal")} />}
      <Item label="Uninstall" onClick={() => onAction("uninstall")} />
    </Popup>
  );
}

