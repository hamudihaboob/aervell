import type { CSSProperties, ReactNode } from "react";
import type { IconBox } from "./icon";

export function DockBody({ src, box, children }: { src?: string; box?: IconBox; children?: ReactNode }) {
  const kind = box?.kind ?? "bare";
  const tint = kind === "tinted" ? { "--icon-hue": box?.hue } as CSSProperties : undefined;
  const placement = box && {
    width: box.size * 100 + "%", height: (box.height ?? box.size) * 100 + "%",
    left: box.left * 100 + "%", top: box.top * 100 + "%",
  };
  return (
    <div className={`body ${kind}`} style={tint}>
      <div className="art" style={placement}>
        {children ?? (src && <img src={src} alt="" draggable={false} />)}
      </div>
    </div>
  );
}
