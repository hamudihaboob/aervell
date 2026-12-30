// The Win menu's search and list logic, kept apart from the view so it can be tested.
import { SETTINGS_PAGES, type SettingsPage } from "./settingsPages";

export type Entry = { name: string; path: string };
export type FileHit = { name: string; path: string; folder: string; dir: boolean };
export type Hit = { kind: "app" | "setting" | "file" | "web" | "action" | "clip" | "window" | "calc"; name: string; path: string; detail?: string };
export type Group = { title: "Top Hit" | "Applications" | "Actions" | "System Settings" | "Documents" | "Clipboard" | "Web" | "Results"; hits: Hit[] };
/** Spotlight's browse modes (macOS 26): null searches everything. */
export type Mode = null | "apps" | "files" | "actions" | "clipboard";

const CAP = { apps: 5, settings: 4, files: 5 };

/** System actions Spotlight can run: power ones go through the power confirm (Menu.tsx). */
export const ACTIONS: SettingsPage[] = [
  { name: "Sleep", uri: "power:sleep", keywords: ["suspend", "standby"] },
  { name: "Lock PC Now", uri: "power:lock", keywords: ["lock", "windows", "lock screen"] },
  { name: "Show Screen Saver", uri: "studio:lock", keywords: ["clock", "music", "lyrics", "screensaver"] },
  { name: "Restart…", uri: "power:restart", keywords: ["reboot"] },
  { name: "Shut Down…", uri: "power:shutdown", keywords: ["power", "off", "turn"] },
  { name: "Sign Out…", uri: "power:signout", keywords: ["log", "logout"] },
  { name: "Aervell Settings…", uri: "studio:settings", keywords: ["dock", "preferences"] },
];

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Pages whose name or a keyword has a word starting with `q`; names that start with it come first. */
export function matchSettings(q: string, pages: SettingsPage[] = SETTINGS_PAGES): SettingsPage[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  const rank = (p: SettingsPage) =>
    p.name.toLowerCase().startsWith(t) ? 0
      : words(p.name).some((w) => w.startsWith(t)) ? 1
      : p.keywords.some((k) => k.toLowerCase().startsWith(t)) ? 2 : -1;
  return pages.map((p) => [rank(p), p] as const).filter(([r]) => r >= 0).sort((a, b) => a[0] - b[0])
    .slice(0, CAP.settings).map(([, p]) => p);
}

export const webUrl = (q: string) => `https://www.bing.com/search?q=${encodeURIComponent(q.trim())}`;

/** Result groups for `q`: the best match (first app, else setting, else file) leaves its own group.
 *  `files` is null while file search runs or when it failed. */
export function groupResults(q: string, apps: Entry[], files: FileHit[] | null, mode: Mode = null): Group[] {
  const t = q.trim();
  const a: Hit[] = apps.map((x) => ({ kind: "app", name: x.name, path: x.path, detail: "Application" }));
  const s: Hit[] = matchSettings(t).map((x) => ({ kind: "setting", name: x.name, path: x.uri, detail: "System Settings" }));
  const x: Hit[] = matchSettings(t, ACTIONS).map((y) => ({ kind: "action", name: y.name, path: y.uri, detail: "Action" }));
  // Spotlight names the containing folder, not its whole path.
  const f: Hit[] = (files ?? []).map((y) => ({ kind: "file", name: y.name, path: y.path, detail: y.folder.split(/[\\/]/).filter(Boolean).pop() ?? y.folder }));
  if (mode === "files") return f.length ? [{ title: "Documents", hits: f }] : [];
  if (mode === "actions") return ([{ title: "Actions", hits: x }, { title: "System Settings", hits: s }] as Group[]).filter((g) => g.hits.length);
  const best = a.shift() ?? x.shift() ?? s.shift() ?? f.shift();
  const groups: Group[] = [
    { title: "Top Hit", hits: best ? [best] : [] },
    { title: "Applications", hits: a.slice(0, CAP.apps) },
    { title: "Actions", hits: x },
    { title: "System Settings", hits: s },
    { title: "Documents", hits: f.slice(0, CAP.files) },
    { title: "Web", hits: [{ kind: "web", name: `Search the web for "${t}"`, path: webUrl(t), detail: "Bing" }] },
  ];
  return groups.filter((g) => g.hits.length);
}

export const flat = (groups: Group[]) => groups.flatMap((g) => g.hits);

/** Where the selection goes when the list changes: the same item if it is still there, else the top. */
export function keepSelection(prev: Hit | undefined, hits: Hit[]): number {
  if (!prev) return 0;
  const i = hits.findIndex((h) => h.kind === prev.kind && h.path === prev.path);
  return i < 0 ? 0 : i;
}

export const nextIndex = (i: number, delta: 1 | -1, len: number) => (len ? Math.min(len - 1, Math.max(0, i + delta)) : 0);

const DAY = 86_400_000;

/** "Just now", "12 min ago", "3 hr ago", "Yesterday", else a short date. */
export function relTime(thenMs: number, nowMs: number, locale?: string): string {
  const ago = nowMs - thenMs;
  if (ago < 60_000) return "Just now";
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)} min ago`;
  const midnight = new Date(nowMs).setHours(0, 0, 0, 0);
  if (thenMs >= midnight) return `${Math.floor(ago / 3_600_000)} hr ago`;
  if (thenMs >= midnight - DAY) return "Yesterday";
  return new Date(thenMs).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** The saved `menu.pins`, as unique strings whatever was stored. */
export function cleanPins(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string"))] : [];
}

export const togglePin = (pins: string[], id: string) => (pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id]);

/** Pinned apps in pin order; pins whose app is gone stay saved but are not shown. */
export function pinnedView(pins: string[], apps: Entry[]): Entry[] {
  const by = new Map(apps.map((a) => [a.path.toLowerCase(), a]));
  return pins.flatMap((p) => by.get(p.toLowerCase()) ?? []);
}

/** A Store app (Apps folder id is an AUMID): no Run as administrator or Open file location. */
export const isPackaged = (path: string) => path.startsWith("shell:AppsFolder\\") && path.includes("!");

/** A key that types a character into search. */
export const isTypingKey = (e: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean }) =>
  e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;

// ── Spotlight's home search, after MacShell's (github.com/0-ss/MacShell, MIT, (c) 2026 Rickky): a flat ranked list
//    (calculator / conversion, apps, open windows, actions) plus our Windows extras (settings pages, indexed files). ──

/** Launch counts per app path (saved as menu.usage); each adds up to 20 to an app's score. */
export type Usage = Record<string, number>;

/** Apps matching `q`: exact name 100, name starts with it 80, a word starts with it 60, contains it 40; then usage. */
export function rankApps(q: string, apps: Entry[], usage: Usage = {}): Entry[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  const score = (n: string) => n === t ? 100 : n.startsWith(t) ? 80 : n.includes(" " + t) ? 60 : n.includes(t) ? 40 : 0;
  return apps.map((a) => [score(a.name.toLowerCase()), a] as const).filter(([s]) => s > 0)
    .map(([s, a]) => [s + Math.min(usage[a.path] ?? 0, 20), a] as const)
    .sort((x, y) => y[0] - x[0] || x[1].name.localeCompare(y[1].name)).map(([, a]) => a);
}

export const countLaunch = (usage: Usage, path: string): Usage => ({ ...usage, [path]: (usage[path] ?? 0) + 1 });

/** `2+3*4`, `(1+2)/3`, `=7%3`, with x × ÷ as operators; null unless the whole text is arithmetic. */
export function calc(text: string): number | null {
  const s = text.trim().replace(/^=\s*/, "").replace(/[x×]/gi, "*").replace(/÷/g, "/");
  if (!/^[\d+\-*/%.()\s]+$/.test(s) || !/\d/.test(s)) return null;
  let i = 0;
  const skip = () => { while (s[i] === " ") i++; };
  const atom = (): number => {
    skip();
    if (s[i] === "-") { i++; return -atom(); }
    if (s[i] === "+") { i++; return atom(); }
    if (s[i] === "(") { i++; const v = sum(); skip(); if (s[i++] !== ")") throw 0; return v; }
    const m = /^\d+(\.\d*)?|^\.\d+/.exec(s.slice(i));
    if (!m) throw 0;
    i += m[0].length;
    return Number(m[0]);
  };
  const product = (): number => {
    let v = atom();
    for (skip(); "*/%".includes(s[i] ?? "x"); skip()) {
      const op = s[i++], r = atom();
      if (op !== "*" && r === 0) throw 0;
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    for (skip(); "+-".includes(s[i] ?? "x"); skip()) v = s[i++] === "+" ? v + product() : v - product();
    return v;
  };
  try { const v = sum(); skip(); return i === s.length && Number.isFinite(v) ? v : null; } catch { return null; }
}

const UNITS: Record<string, [string, number]> = {
  mm: ["len", .001], cm: ["len", .01], m: ["len", 1], km: ["len", 1000], in: ["len", .0254], ft: ["len", .3048], yd: ["len", .9144], mi: ["len", 1609.344],
  g: ["mass", .001], kg: ["mass", 1], lb: ["mass", .45359237], oz: ["mass", .028349523125],
  ml: ["vol", .001], l: ["vol", 1], gal: ["vol", 3.785411784],
  c: ["temp", 1], "°c": ["temp", 1], f: ["temp", 1], "°f": ["temp", 1],
};
/** `5 km to mi`, `100 f in c`: the converted number and its unit, or null. */
export function convert(text: string): { value: number; unit: string } | null {
  const m = /^(-?\d+(?:\.\d+)?)\s*([a-z°]+)\s+(?:to|in)\s+([a-z°]+)$/i.exec(text.trim());
  if (!m) return null;
  const [v, a, b] = [Number(m[1]), m[2].toLowerCase(), m[3].toLowerCase()];
  if (!UNITS[a] || !UNITS[b] || UNITS[a][0] !== UNITS[b][0]) return null;
  const fahr = (u: string) => u.endsWith("f");
  const value = UNITS[a][0] !== "temp" ? v * UNITS[a][1] / UNITS[b][1]
    : ((c: number) => fahr(b) ? c * 9 / 5 + 32 : c)(fahr(a) ? (v - 32) * 5 / 9 : v);
  return { value, unit: b };
}

const tidy = (v: number) => String(Number(v.toPrecision(10)));

/** The home list for `q` (no mode): answer first, then apps, open windows, actions, settings, files, web. */
export function spotResults(q: string, o: { apps: Entry[]; windows: { name: string; hwnd: number }[]; files: FileHit[] | null }): Hit[] {
  const t = q.trim(), low = t.toLowerCase();
  if (!t) return [];
  const out: Hit[] = [];
  const cv = convert(t), v = cv ? null : calc(t);
  if (cv) out.push({ kind: "calc", name: `${tidy(cv.value)} ${cv.unit}`, path: tidy(cv.value), detail: "Unit conversion · Return to copy" });
  else if (v !== null && (/^=/.test(t) || /[+*/%x×÷()]/i.test(t))) out.push({ kind: "calc", name: tidy(v), path: tidy(v), detail: "Calculator · Return to copy" });
  out.push(...o.apps.slice(0, 4).map((a): Hit => ({ kind: "app", name: a.name, path: a.path, detail: "Application" })));
  out.push(...o.windows.filter((w) => w.name.toLowerCase().includes(low)).slice(0, 3)
    .map((w): Hit => ({ kind: "window", name: w.name, path: `hwnd:${w.hwnd}`, detail: "Open Window" })));
  out.push(...matchSettings(t, ACTIONS).map((y): Hit => ({ kind: "action", name: y.name, path: y.uri, detail: "Action" })));
  out.push(...matchSettings(t).slice(0, 3).map((x): Hit => ({ kind: "setting", name: x.name, path: x.uri, detail: "System Settings" })));
  out.push(...(o.files ?? []).slice(0, 4).map((y): Hit => ({ kind: "file", name: y.name, path: y.path, detail: y.folder.split(/[\\/]/).filter(Boolean).pop() ?? y.folder })));
  out.push({ kind: "web", name: `Search the web for “${t}”`, path: webUrl(t), detail: "Web Search" });
  return out;
}
