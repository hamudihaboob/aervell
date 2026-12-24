// Pure helpers for the desktop widgets after MacShell's ExtraWidgets.qml and WeatherWidget (MIT, (c) 2026 Rickky).

export type Reminder = { line: number; done: boolean; text: string };
// \r: a file saved with Windows line endings.
const REMINDER = /^\s*[-*]\s*\[( |x|X)\]\s*(.*)(\r?)$/;

/** The `- [ ] text` lines of reminders.md, as MacShell reads them. */
export const parseReminders = (text: string): Reminder[] =>
  text.split("\n").flatMap((l, line) => {
    const m = REMINDER.exec(l);
    return m ? [{ line, done: m[1] !== " ", text: m[2] }] : [];
  });

export function toggleReminder(text: string, line: number) {
  const l = text.split("\n");
  if (!REMINDER.test(l[line] ?? "")) return text;
  l[line] = l[line].replace(/\[([ xX])\]/, (_, mark) => mark === " " ? "[x]" : "[ ]");
  return l.join("\n");
}

export function addReminder(text: string, item: string) {
  const t = item.trim();
  if (!t) return text;
  return (text && !text.endsWith("\n") ? text + "\n" : text) + `- [ ] ${t}\n`;
}

/** Line `line` retyped as `item`, keeping its tick; an empty `item` deletes the line. */
export function editReminder(text: string, line: number, item: string) {
  const l = text.split("\n");
  if (!REMINDER.test(l[line] ?? "")) return text;
  const t = item.trim();
  if (!t) return l.filter((_, i) => i !== line).join("\n");
  l[line] = l[line].replace(REMINDER, (_, mark, _text, end) => `- [${mark}] ${t}${end}`);
  return l.join("\n");
}

/** Notes without Markdown heading marks, as MacShell shows them. */
export const plainNotes = (text: string) => text.replace(/^#+\s*/gm, "");

/** An SVG path through `values` in a w x h box, leaving room for the previous close at `base`. */
export function sparkPath(values: number[], base: number, w: number, h: number) {
  if (values.length < 2) return "";
  const all = base ? [...values, base] : values;
  const lo = Math.min(...all), range = Math.max(...all) - lo || 1;
  const y = (v: number) => (h - 2 - (v - lo) / range * (h - 4)).toFixed(1);
  return values.map((v, i) => `${i ? "L" : "M"}${(i / (values.length - 1) * w).toFixed(1)} ${y(v)}`).join("");
}
/** Where the previous close sits in the same box. */
export const sparkY = (values: number[], base: number, h: number) => {
  const all = [...values, base], lo = Math.min(...all), range = Math.max(...all) - lo || 1;
  return h - 2 - (base - lo) / range * (h - 4);
};

export const change = (price: number, previous: number) => previous ? (price - previous) / previous * 100 : 0;
export const signed = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;

/** WMO weather codes (Open-Meteo) to MacShell's words and icon kind (MacWidgets.wmo). */
export function condition(code: number, day: boolean): { kind: string; text: string } {
  switch (code) {
    case 0: return day ? { text: "Sunny", kind: "sun" } : { text: "Clear", kind: "moon" };
    case 1: return day ? { text: "Mostly Sunny", kind: "sun" } : { text: "Mostly Clear", kind: "moon" };
    case 2: return { text: "Partly Cloudy", kind: day ? "partly" : "partlyNight" };
    case 3: return { text: "Cloudy", kind: "cloud" };
    case 45: case 48: return { text: "Foggy", kind: "fog" };
    case 51: case 53: case 55: return { text: "Drizzle", kind: "rain" };
    case 56: case 57: return { text: "Freezing Drizzle", kind: "rain" };
    case 61: return { text: "Light Rain", kind: "rain" };
    case 63: return { text: "Rain", kind: "rain" };
    case 65: return { text: "Heavy Rain", kind: "rain" };
    case 66: case 67: return { text: "Freezing Rain", kind: "rain" };
    case 71: return { text: "Light Snow", kind: "snow" };
    case 73: return { text: "Snow", kind: "snow" };
    case 75: case 77: return { text: "Heavy Snow", kind: "snow" };
    case 80: case 81: return { text: "Showers", kind: "rain" };
    case 82: return { text: "Heavy Showers", kind: "rain" };
    case 85: case 86: return { text: "Snow Showers", kind: "snow" };
    case 95: case 96: case 99: return { text: "Thunderstorms", kind: "storm" };
  }
  return { text: "Cloudy", kind: "cloud" };
}
/** "Now" for the first hour, then 2PM style labels, from an Open-Meteo local time. */
export const hourLabel = (iso: string, first: boolean) => {
  if (first) return "Now";
  const h = parseInt(iso.slice(11, 13), 10);
  return (h % 12 || 12) + (h < 12 ? "AM" : "PM");
};
/** "Today", then the short weekday of an Open-Meteo date. */
export const dayLabel = (iso: string, i: number) =>
  i ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)).getDay()] : "Today";

/** Hue and saturation of a cover from its RGBA pixels, saturated pixels weighing more (PlayerWidget tintSampler). */
export function coverTint(d: ArrayLike<number>): { h: number; s: number } | null {
  let sr = 0, sg = 0, sb = 0, sw = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const wt = 0.05 + (mx - mn) * (mx - mn) * 4;
    sr += r * wt; sg += g * wt; sb += b * wt; sw += wt;
  }
  if (sw <= 0) return null;
  const r = sr / sw, g = sg / sw, b = sb / sw, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, c = mx - mn;
  if (!c) return { h: 0, s: 0 };
  const s = c / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / c + 6) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return { h: h * 60, s };
}

/** m:ss or h:mm:ss. */
export const clockTime = (secs: number) => {
  const s = Math.max(0, Math.floor(secs)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
};

/** A Weather location picked in Settings. */
export type Place = { name: string; admin1?: string; country?: string; lat: number; lon: number; tz?: string };
/** "Riyadh, Riyadh Region, Saudi Arabia": enough to tell places with one name apart. */
export const placeLabel = (p: Place) => [p.name, p.admin1 !== p.name && p.admin1, p.country].filter(Boolean).join(", ");
/** A stored place, or null for anything else (an unset or hand-edited value). */
export const asPlace = (v: unknown): Place | null =>
  v && typeof v === "object" && typeof (v as Place).name === "string" && Number.isFinite((v as Place).lat) && Number.isFinite((v as Place).lon) ? v as Place : null;
/** Where the Weather widget looks: the place picked in Settings, else a city typed before the picker existed. */
export const weatherWhere = (s: Record<string, unknown>): Place | string =>
  asPlace(s["desk.weatherPlace"]) ?? (typeof s["desk.weatherCity"] === "string" ? s["desk.weatherCity"] : "");
