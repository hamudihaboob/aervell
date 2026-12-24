// Weather widget, laid out as MacShell's WeatherWidget.qml and WeatherHourCol.qml (MIT, (c) 2026 Rickky) in design
// pixels. The forecast comes from Open-Meteo for a city picked in Settings: only its coordinates
// are sent.
import { useId, type ReactNode } from "react";
import { Card, DESIGN, usePoll, type CardProps } from "./Card";
import { condition, dayLabel, hourLabel, type Place } from "./data";
import { cities, findCities } from "./places";

type Hour = { h: string; t: number; k: string };
type Day = { d: string; lo: number; hi: number; k: string };
type Forecast = { city: string; temp: number; hi: number; lo: number; kind: string; text: string; hours: Hour[]; days: Day[] };

const json = async (signal: AbortSignal, url: string) => { const r = await fetch(url, { signal }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

async function forecast(signal: AbortSignal, where: Place | string, fahrenheit: boolean): Promise<Forecast | null> {
  // A city typed before the Settings picker existed: its first match.
  const place = typeof where !== "string" ? where : where.trim() ? findCities(await cities(), where)[0] : null;
  if (place === undefined) throw new Error("city not found");
  if (!place) return null;
  const f = await json(signal, `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}`
    + "&current=temperature_2m,weather_code,is_day&hourly=temperature_2m,weather_code,is_day"
    + "&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=6"
    + `&temperature_unit=${fahrenheit ? "fahrenheit" : "celsius"}`);
  const ht = f.hourly.time as string[], cur = String(f.current.time).slice(0, 13);
  const start = Math.max(0, ht.findIndex(t => t.slice(0, 13) === cur));
  const hours = ht.slice(start, start + 6).map((t, i) => ({ h: hourLabel(t, i === 0), t: Math.round(f.hourly.temperature_2m[start + i]),
    k: condition(f.hourly.weather_code[start + i], f.hourly.is_day[start + i] === 1).kind }));
  const days = (f.daily.time as string[]).slice(0, 5).map((d, i) => ({ d: dayLabel(d, i),
    lo: Math.round(f.daily.temperature_2m_min[i]), hi: Math.round(f.daily.temperature_2m_max[i]), k: condition(f.daily.weather_code[i], true).kind }));
  return { city: place.name, temp: Math.round(f.current.temperature_2m), hi: days[0].hi, lo: days[0].lo,
    ...condition(f.current.weather_code, f.current.is_day === 1), hours, days };
}

/** WeatherIcon.qml's glyphs (sun, moon, partly, partlyNight, cloud, fog, rain, snow, storm) in a 100 x 100 box. MacShell
 *  shows only the sun and moon (WeatherWidget.showIcon); here every sky gets its icon. */
export function WxIcon({ kind, size }: { kind: string; size: number }) {
  const id = useId().replace(/:/g, "");
  const grads: ReactNode[] = [];
  const sun = (cx: number, cy: number, s: number) => {
    const r = 0.26 * s, g = `${id}s`;
    grads.push(<linearGradient key={g} id={g} gradientUnits="userSpaceOnUse" x1={cx} y1={cy - r} x2={cx} y2={cy + r}>
      <stop offset="0" className="sun-1" /><stop offset="1" className="sun-2" /></linearGradient>);
    const rays = Array.from({ length: 8 }, (_, i) => {
      const a = i * Math.PI / 4, c = Math.cos(a), n = Math.sin(a), r0 = r + 0.09 * s, r1 = r + 0.2 * s;
      return `M${cx + c * r0} ${cy + n * r0}L${cx + c * r1} ${cy + n * r1}`;
    }).join("");
    return <g key="sun"><path className="rays" d={rays} strokeWidth={0.075 * s} /><circle cx={cx} cy={cy} r={r} fill={`url(#${g})`} /></g>;
  };
  const moon = (cx: number, cy: number, s: number) => {
    const r = 0.34 * s, g = `${id}m`;
    grads.push(<linearGradient key={g} id={g} gradientUnits="userSpaceOnUse" x1={cx - r} y1={cy - r} x2={cx + r} y2={cy + r}>
      <stop offset="0" className="moon-1" /><stop offset="1" className="moon-2" /></linearGradient>,
      <mask key={g + "k"} id={g + "k"}><rect width="100" height="100" fill="white" /><circle cx={cx + 0.55 * r} cy={cy - 0.35 * r} r={0.82 * r} fill="black" /></mask>);
    return <circle key="moon" cx={cx} cy={cy} r={r} fill={`url(#${g})`} mask={`url(#${g}k)`} />;
  };
  /** `tone` names the gradient pair in faces.css (WeatherIcon.cloud's c1 / c2). */
  const cloud = (cx: number, cy: number, w: number, tone: string) => {
    const g = `${id}c`, t = cy - 0.02 * w, b = cy + 0.2 * w, l = cx - 0.42 * w;
    grads.push(<linearGradient key={g} id={g} gradientUnits="userSpaceOnUse" x1="0" y1={cy - 0.3 * w} x2="0" y2={cy + 0.22 * w}>
      <stop offset="0" className={`${tone}-1`} /><stop offset="1" className={`${tone}-2`} /></linearGradient>);
    return <g key="cloud" fill={`url(#${g})`}>
      <circle cx={cx - 0.22 * w} cy={cy + 0.02 * w} r={0.2 * w} /><circle cx={cx - 0.02 * w} cy={cy - 0.1 * w} r={0.26 * w} />
      <circle cx={cx + 0.26 * w} cy={cy + 0.03 * w} r={0.18 * w} /><rect x={l} y={t} width={0.86 * w} height={b - t} rx={(b - t) / 2} />
    </g>;
  };
  const lines = (cls: string, d: string, w: number) => <path key={cls} className={cls} d={d} strokeWidth={w} />;
  const art: Record<string, () => ReactNode[]> = {
    sun: () => [sun(50, 50, 100)],
    moon: () => [moon(50, 50, 100)],
    partly: () => [sun(38, 36, 90), cloud(56, 66, 82, "cl-a")],
    partlyNight: () => [moon(36, 34, 90), cloud(56, 66, 82, "cl-b")],
    cloud: () => [cloud(50, 55, 94, "cl-c")],
    fog: () => [cloud(50, 40, 84, "cl-d"), lines("fog", "M18 72L82 72M18 88L82 88", 7.5)],
    rain: () => [cloud(50, 38, 88, "cl-e"), lines("drops", "M30 68L25 90M50 68L45 90M70 68L65 90", 8)],
    snow: () => [cloud(50, 38, 88, "cl-e"), <g key="flakes" className="flakes"><circle cx="30" cy="76" r="5.5" /><circle cx="50" cy="86" r="5.5" /><circle cx="70" cy="76" r="5.5" /></g>],
    storm: () => [cloud(50, 36, 88, "cl-f"), <path key="bolt" className="bolt" d="M54 56L38 80L50 80L44 98L66 70L54 70Z" />],
  };
  const body = (art[kind] ?? art.cloud)();
  return <svg className="wx-icon" width={size} height={size} viewBox="0 0 100 100" aria-hidden><defs>{grads}</defs>{body}</svg>;
}

function HourCol({ h, width }: { h: Hour; width: number }) {
  return <span className="wx-hour" style={{ width }}>
    <small>{h.h}</small><span className="wx-hour-icon"><WxIcon kind={h.k} size={18} /></span><b>{h.t}°</b>
  </span>;
}

export default function Weather(p: CardProps & { city: Place | string; fahrenheit: boolean }) {
  const name = typeof p.city === "string" ? p.city : p.city.name;
  // Open-Meteo refreshes current conditions every 15 minutes; 10 keeps the widget within one update of it.
  const [w] = usePoll("weather:" + JSON.stringify([p.city, p.fahrenheit]), signal => forecast(signal, p.city, p.fahrenheit), 10 * 60000, undefined as Forecast | null | undefined);
  const [dw, dh] = DESIGN[p.size], pad = 15, large = p.size === "large", medium = p.size === "medium";
  const text = w ? w.text : w === null ? "Set a location in Settings" : name ? "Loading…" : "Unavailable";
  const kind = w ? w.kind : "cloud";
  const rowW = dw - 2 * pad, lo = Math.min(...(w?.days.map(d => d.lo) ?? [0])), span = Math.max(1, Math.max(...(w?.days.map(d => d.hi) ?? [1])) - lo);
  return <Card {...p} pad={false} className="weather">
    <span className="wx-city" style={{ left: pad, top: pad - 1, maxWidth: 158 - 2 * pad }}>{w?.city ?? (name || "Weather")}</span>
    <span className="wx-temp" style={{ left: pad - 1, top: 30 }}>{w ? `${w.temp}°` : "–°"}</span>
    <span className={`wx-cond${large ? " right" : ""}`} style={large ? { left: dw - pad - 150, top: 36, width: 150 } : { left: pad, bottom: dh - (158 - pad + 1), width: 158 - 2 * pad }}>
      {w && <span className="wx-cond-icon"><WxIcon kind={kind} size={20} /></span>}
      <span>{text}</span>
      <span>{w ? `H:${w.hi}° L:${w.lo}°` : " "}</span>
    </span>
    {medium && <>
      <i className="wx-rule" style={{ left: 164, top: 16, width: 1, height: dh - 32 }} />
      <span className="wx-hours mid" style={{ left: 172 }}>{w?.hours.slice(0, 4).map(h => <HourCol key={h.h} h={h} width={(dw - 172 - pad + 4) / 4} />)}</span>
    </>}
    {large && <>
      <i className="wx-rule" style={{ left: pad, top: 134, width: rowW, height: 1 }} />
      <span className="wx-hours" style={{ left: pad, top: 142 }}>{w?.hours.map(h => <HourCol key={h.h} h={h} width={rowW / 6} />)}</span>
      <i className="wx-rule" style={{ left: pad, top: 206, width: rowW, height: 1 }} />
      <span className="wx-days" style={{ left: pad, top: 210, width: rowW }}>
        {w?.days.map(d => <span key={d.d} className="wx-day">
          <b style={{ left: 0, width: 66 }}>{d.d}</b>
          <span style={{ left: 72 }}><WxIcon kind={d.k} size={18} /></span>
          <b className="lo" style={{ left: 104, width: 32 }}>{d.lo}°</b>
          <span className="wx-range" style={{ left: 144, width: rowW - 144 - 38 }}>
            <i style={{ left: `${(d.lo - lo) / span * 100}%`, width: `max(4px, ${(d.hi - d.lo) / span * 100}%)` }} />
          </span>
          <b className="hi" style={{ left: rowW - 32, width: 32 }}>{d.hi}°</b>
        </span>)}
      </span>
    </>}
  </Card>;
}
