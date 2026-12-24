import { Button } from "../ui/Button";
import { useEffect, useState, type CSSProperties } from "react";
import { trayColumns, trayHandlers, useTray } from "../tray";

/** Icon size in the grid, CSS px: Windows' own tray size. */
const ICON = 16;
/** The pop waits at most this long for the icons (ms), as Quick Settings does. */
const WAIT_MS = 400;

/** The hidden-icons panel: every app tray icon, as a grid; the hovered icon's name shows under it.
 *  `onReady`: the icons are in, so the panel pops at its real size. */
export default function Tray({ onReady }: { onReady: () => void }) {
  // Request the enlarged image once so hover never swaps the bitmap.
  const live = useTray(Math.ceil(ICON * 1.25 * devicePixelRatio));
  // A native menu can change tray membership while the pointer is over it.
  // Keep the original cells in place until the user returns to this flyout.
  const [held, hold] = useState<typeof live>();
  const icons = held ?? live;
  useEffect(() => {
    const resume = () => hold(undefined);
    window.addEventListener("focus", resume);
    return () => window.removeEventListener("focus", resume);
  }, []);
  const [hover, setHover] = useState<string>();
  useEffect(() => { const t = window.setTimeout(onReady, WAIT_MS); return () => clearTimeout(t); }, []);
  useEffect(() => { if (icons) onReady(); }, [icons !== undefined]);
  if (!icons) return null;
  if (!icons.length) return <p className="tray-empty">No app icons in the tray</p>;
  return (
    <>
      <div onContextMenuCapture={() => hold(icons)}
        onPointerMove={() => { if (held && document.hasFocus()) hold(undefined); }}
        className={`tray-grid${icons.length > 48 ? " scrolls" : ""}`} style={{ "--cols": trayColumns(icons.length) } as CSSProperties}>
        {icons.map((i) => (
          <Button type="button" key={i.id} className="tray-icon gel" aria-label={i.tip || "App icon"} {...trayHandlers(i.id)}
            onMouseEnter={() => setHover(i.tip)} onMouseLeave={() => setHover(undefined)} onFocus={() => setHover(i.tip)} onBlur={() => setHover(undefined)}>
            {i.src && <img className="gel-part" src={i.src} alt="" width={ICON} height={ICON} draggable={false} />}
          </Button>
        ))}
      </div>
      <p className="tray-name">{hover?.split("\n")[0] || "Hidden icons"}</p>
    </>
  );
}
