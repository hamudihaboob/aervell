// Clock widget after MacShell's ClockWidget.qml (MIT, (c) 2026 Rickky): 60 ticks around the rounded face with a trail
// that fades behind the current second, a city code and the time.
import { useEffect, useMemo, useState } from "react";

/** Tick centres and angles: each tick sits where its ray from the centre meets the face inset by `inset`. */
export function ticks(W: number, H: number, radius: number, inset: number, len: number) {
  const hw = W / 2 - inset, hh = H / 2 - inset, cr = Math.max(4, radius - inset), cx = hw - cr, cy = hh - cr;
  return Array.from({ length: 60 }, (_, i) => {
    const th = i * Math.PI / 30, dx = Math.sin(th), dy = -Math.cos(th), ax = Math.abs(dx), ay = Math.abs(dy);
    let t = Math.min(ax > 1e-9 ? hw / ax : 1e9, ay > 1e-9 ? hh / ay : 1e9);
    let px = ax * t, py = ay * t;
    if (px > cx && py > cy) {
      const b = ax * cx + ay * cy, c = cx * cx + cy * cy - cr * cr;
      t = b + Math.sqrt(Math.max(0, b * b - c));
      px = ax * t; py = ay * t;
    }
    const ex = dx < 0 ? -px : px, ey = dy < 0 ? -py : py;
    return { x: W / 2 + ex - dx * len / 2, y: H / 2 + ey - dy * len / 2, a: Math.atan2(dx, -dy) * 180 / Math.PI };
  });
}

export const cityCode = (zone = Intl.DateTimeFormat().resolvedOptions().timeZone) =>
  (zone.split("/").pop() ?? zone).replace(/_/g, "").slice(0, 3).toUpperCase();

/** "3:41" on a 12-hour clock (as MacShell, no AM/PM), "15:41" on a 24-hour one. */
export const clockText = (d: Date, twelve: boolean) =>
  `${twelve ? d.getHours() % 12 || 12 : String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** A tick's opacity: full at the current second, fading with its age round the whole dial. The trail only turns, so
 *  the full minute is a second like any other (MacShell's starts over there). */
export const tickOpacity = (i: number, secs: number) => .98 - .86 * ((secs - i + 60) % 60) / 59;

/** `value` and the one before it, "" until it first changes. */
function useWas(value: string) {
  const [s, set] = useState({ value, was: "" });
  if (s.value !== value) set({ value, was: s.value });
  return s.value === value ? s.was : s.value;
}

/** One character of the time: a new one rolls in as the old one rolls out. */
function Digit({ value }: { value: string }) {
  const was = useWas(value);
  return <span className="clock-digit">
    <span key={value} className={was ? "in" : undefined}>{value}</span>
    {was && <span key={was + value} className="out">{was}</span>}
  </span>;
}

/** The time in the middle. Only the digits that change move; a different length (9:59 to 10:00) swaps the whole time. */
function Time({ text, date }: { text: string; date: Date }) {
  const was = useWas(text), swap = !!was && was.length !== text.length;
  const cls = (t: string) => `clock-time${t.length > 4 ? " long" : ""}`;
  return <>
    <time key={text.length} className={cls(text) + (swap ? " in" : "")} dateTime={date.toISOString()} aria-label={text}>
      {[...text].map((c, i) => <Digit key={i} value={c} />)}
    </time>
    {swap && <span className={cls(was) + " out"} aria-hidden>{was}</span>}
  </>;
}

export default function Clock({ width, height, radius, twelve }: { width: number; height: number; radius: number; twelve: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const date = new Date();
      setNow(date);
      timer = window.setTimeout(tick, 1000 - date.getMilliseconds());
    };
    document.addEventListener("visibilitychange", tick);
    tick();
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  // MacShell sizes its face to 168 / 185 of the grid footprint.
  const u = Math.min(width, height) * 168 / 185 / 158, secs = now.getSeconds();
  const len = 5.6 * u;
  const city = useMemo(() => cityCode(), [Math.floor(now.getTime() / 60000)]);
  const marks = useMemo(() => ticks(width, height, radius, 9 * u, len), [width, height, radius, u, len]);
  return <div className="clock" style={{ ["--s" as string]: u }}>
    <svg className="clock-ticks" width={width} height={height} aria-hidden>
      {marks.map((t, i) => <rect key={i} className={i === secs ? "now" : undefined} x={t.x - .85 * u} y={t.y - len / 2} width={1.7 * u} height={len} rx={.85 * u}
        transform={`rotate(${t.a} ${t.x} ${t.y})`} opacity={tickOpacity(i, secs)} />)}
    </svg>
    <span className="clock-city">{city}</span>
    <Time text={clockText(now, twelve)} date={now} />
  </div>;
}
