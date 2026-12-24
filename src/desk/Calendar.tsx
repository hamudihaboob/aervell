// Calendar widget after MacShell's CalendarWidget.qml (MIT, (c) 2026 Rickky): Small month grid, Medium day on
// the left with the grid on the right, Large month header over a large grid. Today sits in a red circle.
import { useEffect, useState } from "react";
import { DIMS, type Size } from "./layout";

/** First weekday from the system locale (0 Sunday ... 6 Saturday); Monday when the browser cannot tell. */
export function weekStart(lang = navigator.language) {
  try {
    const l = new Intl.Locale(lang) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay;
    return first ? first % 7 : 1;
  } catch { return 1; }
}

/** The 42 cells of the month grid: day numbers, 0 for blanks. */
export function monthCells(year: number, month: number, start: number) {
  const lead = (new Date(year, month, 1).getDay() - start + 7) % 7, days = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: 42 }, (_, i) => { const d = i - lead + 1; return d >= 1 && d <= days ? d : 0; });
}

// Grid placement per size, in MacShell's units (gridSpec).
const SPEC = {
  small: { x: 12, y: 32, w: 134, wdH: 16, rowH: 16.7, wdPx: 10.5, dayPx: 11.5, circ: 17 },
  medium: { x: 172, y: 11, w: 152, wdH: 18, rowH: 19.5, wdPx: 11, dayPx: 12.5, circ: 18 },
  large: { x: 15, y: 58, w: 308, wdH: 24, rowH: 44, wdPx: 13, dayPx: 19, circ: 33 },
};
const DESIGN_W: Record<Size, number> = { small: 158, medium: 338, large: 358 };
// MacShell draws each size in its own box and centres it in the grid footprint (DIMS in layout.ts).
const BOX: Record<Size, [number, number]> = { small: [168, 168], medium: [358, 168], large: [358, 354] };

export default function Calendar({ size, width, height }: { size: Size; width: number; height: number }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // Schedule local midnight directly, including short and long DST days.
    let timer: number | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const date = new Date();
      setNow(d => date.toDateString() === d.toDateString() ? d : date);
      const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      timer = window.setTimeout(schedule, next.getTime() - date.getTime());
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", schedule); };
  }, []);
  const scale = Math.min(width / DIMS[size][0], height / DIMS[size][1]);
  const bw = BOX[size][0] * scale, bh = BOX[size][1] * scale, s = bw / DESIGN_W[size], g = SPEC[size], start = weekStart();
  const cells = monthCells(now.getFullYear(), now.getMonth(), start);
  const rows = 6;
  const letters = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(undefined, { weekday: "narrow" }).format(new Date(2024, 0, 7 + (i + start) % 7)));
  const month = now.toLocaleString(undefined, { month: "long" });
  const px = (v: number) => Math.round(v * s);
  return <div className={`calendar ${size}`} style={{ ["--s" as string]: s, width: bw, height: bh, left: (width - bw) / 2, top: (height - bh) / 2 }}>
    {size === "small" && <b className="cal-month">{month.toUpperCase()}</b>}
    {size === "medium" && <>
      <b className="cal-weekday">{now.toLocaleString(undefined, { weekday: "long" }).toUpperCase()}</b>
      <span className="cal-day">{now.getDate()}</span>
      <span className="cal-caption">{month} {now.getFullYear()}</span>
      <i className="cal-divider" />
    </>}
    {size === "large" && <>
      <span className="cal-head"><b>{month}</b> <span>{now.getFullYear()}</span></span>
      <i className="cal-rule" style={{ top: px(g.y + g.wdH) }} />
    </>}
    <div className="cal-grid" style={{
      left: px(g.x), top: px(g.y), width: px(g.w),
      gridTemplateRows: `${px(g.wdH)}px repeat(${rows}, ${px(g.rowH)}px)`,
      ["--wd" as string]: g.wdPx, ["--dd" as string]: g.dayPx, ["--circ" as string]: `${2 * Math.round(g.circ * s / 2)}px`,
    }}>
      {letters.map((l, i) => <span key={"w" + i} className="cal-wd">{l}</span>)}
      {cells.slice(0, rows * 7).map((d, i) =>
        <span key={i} className={d === now.getDate() ? "cal-d today" : "cal-d"}>{d || ""}</span>)}
    </div>
  </div>;
}
