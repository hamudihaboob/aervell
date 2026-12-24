// The dock's widget look: a glyph in a small disc (a ring gauge when the value is a percentage),
// then the value in tabular figures with its unit lighter. The widget's name lives in its tooltip.
import type { CSSProperties, ReactNode } from "react";
import { parts } from "./format";

import { Icon } from "../ui/Icon";

export const Glyph = ({ name, size = 14 }: { name: string; size?: number }) => <Icon bare name={name} size={size} />;

/** Colours mark the kind of data, not the widget. */
export const TONE = { compute: "#7fb2ff", memory: "#c58bff", graphics: "#5fd4c4", net: "#7fd0ff", disk: "#9fe3b5",
  good: "#7ee0a1", warn: "#ffc27a", bad: "#ff7a7a", sound: "#8fd3ff", light: "#ffe27a", time: "#b8c4d6" } as const;

export function Chip({ icon, value, unit, pct, tone = TONE.time }: {
  icon: string; value?: ReactNode; unit?: string; pct?: number; tone?: string;
}) {
  const [v, u] = typeof value === "string" && unit == null ? parts(value) : [value, unit ?? ""];
  const ring = pct != null;
  const style = { "--tone": tone, "--p": ring ? Math.max(0, Math.min(100, pct)) : 0 } as CSSProperties;
  return (
    <div className="chip" style={style}>
      <span className={`chip-glyph${ring ? " ring" : ""}`}><Glyph name={icon} size={ring ? 12 : 14} /></span>
      {v != null && v !== "" && <b>{v}{u && <small>{u}</small>}</b>}
    </div>
  );
}

/** A percentage as a ring-gauge chip. */
export const Pct = ({ icon, value, tone }: { icon: string; value: number; tone: string }) => (
  <Chip icon={icon} value={String(Math.round(value))} unit="%" pct={value} tone={tone} />
);
