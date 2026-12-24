// The island's pages beside music and timer: switches, AirPods, a download and the next appointments.
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Button, Icon, Slider } from "../ui";
import { latest } from "../panel/latest";
import { HOLD, hold } from "../panel/levels";
import { useNow } from "../lock/Lock";
import { appointments, untilLabel, type Appointment } from "./calendar";
import { bytesLabel } from "./logic";

/** A text button whose words move with it. */
export const Pill = ({ text, strong, ...props }: { text: string; strong?: boolean; disabled?: boolean; onClick: () => void }) =>
  <Button className={`isl-pill gel${strong ? " strong" : ""}`} aria-label={text} {...props}>
    <span className="ink" aria-hidden>{text}</span><span className="ink-size" hidden aria-hidden>{text}</span>
  </Button>;

type Level = { pct: number; charging: boolean };
export type Pods = { name: string; battery: { pct: number; charging: boolean; parts: [string, Level][] } | null };
export type Download = { id: string; name: string | null; bytes: number; rate: number; path: string; done: boolean };
type Quick = { wifi: boolean | null; bluetooth: boolean | null; dnd: boolean | null; night_light: boolean | null; volume: [number, boolean] | null };

const SWITCHES = [["wifi", "Wi-Fi", "wifi"], ["bluetooth", "Bluetooth", "bluetooth"], ["dnd", "Focus", "moon"], ["night_light", "Night Light", "sunset"]] as const;

export function Controls() {
  const [s, set] = useState<Quick | null>(null);
  const moving = useMemo(() => hold(HOLD.volume), []);
  const volume = useMemo(() => latest((level: number) => invoke("set_master", { level })), []);
  const read = () => invoke<Quick>("island_quick").then(next => set(old => old && !moving.free() ? { ...next, volume: old.volume } : next), () => {});
  useEffect(() => {
    void read();
    const me = getCurrentWebviewWindow();
    const offs = [
      me.listen<Quick["volume"]>("island:volume", e => { if (moving.free()) set(old => old && { ...old, volume: e.payload }); }),
      me.listen<boolean>("island:dnd", e => set(old => old && { ...old, dnd: e.payload })),
    ];
    return () => offs.forEach(off => void off.then(f => f()));
  }, []);
  const flip = (kind: typeof SWITCHES[number][0], on: boolean) => {
    set(old => old && { ...old, [kind]: on });
    // Read back either way, so a switch Windows refused goes back.
    const radio = kind === "wifi" || kind === "bluetooth";
    void invoke(radio ? "set_radio" : "set_quick", { kind, on }).catch(e => console.error(kind, e)).finally(read);
  };
  if (!s) return null;
  const [level, off] = s.volume ?? [0, false];
  const mute = (muted: boolean) => { set({ ...s, volume: [level, muted] }); void invoke("set_master", { muted }); };
  return <>
    <div className="isl-switches">
      {SWITCHES.filter(([kind]) => s[kind] !== null).map(([kind, label, icon]) => <div key={kind}>
        <Button className="isl-switch gel" aria-label={label} aria-pressed={!!s[kind]} onClick={() => flip(kind, !s[kind])}><span className="ink"><Icon bare name={icon} size="lg" /></span></Button>
        <small aria-hidden>{label}</small>
      </div>)}
    </div>
    {s.volume && <div className="isl-volume">
      <Button className="isl-mute" aria-label="Mute" aria-pressed={off} onClick={() => mute(!off)}><Icon bare name={off || !level ? "volume-off" : "volume"} size="lg" /></Button>
      <Slider label="Volume" value={off ? 0 : level} onChange={v => { moving.touch(); set({ ...s, volume: [v, false] }); volume(v); if (off) void invoke("set_master", { muted: false }); }} />
      <span className="isl-number">{off ? 0 : level}%</span>
    </div>}
  </>;
}

const SHORT: Record<string, string> = { Left: "L", Right: "R" };
function Ring({ name, level }: { name: string; level: Level }) {
  return <div className="isl-ring" data-low={(level.pct <= 20 && !level.charging) || undefined} role="img" aria-label={`${name} ${level.pct}%${level.charging ? ", charging" : ""}`}>
    <svg viewBox="0 0 46 46" aria-hidden><circle cx="23" cy="23" r="21" /><circle cx="23" cy="23" r="21" pathLength="100" strokeDasharray={`${level.pct} 100`} /></svg>
    <b aria-hidden>{SHORT[name] ?? name}</b>
    <small aria-hidden>{level.charging && <Icon bare name="bolt" size="sm" />}{level.pct}%</small>
  </div>;
}

export function AirPods({ pods }: { pods: Pods }) {
  const [state, setState] = useState<"" | "busy" | "failed">("");
  useEffect(() => {
    if (state !== "busy") return;
    // They leave this page by disconnecting. Still here after this long, they did not.
    const id = setTimeout(() => setState("failed"), 12_000);
    return () => clearTimeout(id);
  }, [state]);
  return <>
    <div className="isl-head">
      <Icon bare name="headphones" size="xl" />
      <span><b>{pods.name}</b><small role="status">{{ "": "Connected", busy: "Disconnecting…", failed: "Could not disconnect" }[state]}</small></span>
      <Pill text="Disconnect" disabled={state === "busy"} onClick={() => { setState("busy"); invoke("airpods_disconnect").catch(() => setState("failed")); }} />
    </div>
    <div className="isl-rings">
      {pods.battery ? pods.battery.parts.map(([name, level]) => <Ring key={name} name={name} level={level} />) : <small>Waiting for their battery level…</small>}
    </div>
  </>;
}

export function DownloadPage({ file, more }: { file: Download; more: number }) {
  return <>
    <div className="isl-head">
      <Icon bare name="file" size="xl" />
      <span><b>{file.name ?? "Downloading"}</b>
        <small>{file.done ? `Downloaded, ${bytesLabel(file.bytes)}` : `${bytesLabel(file.bytes)} so far${file.rate ? `, ${bytesLabel(file.rate)} a second` : ""}`}</small></span>
    </div>
    <div className="isl-actions">
      <small>{more > 0 && `${more} more downloading`}</small>
      <Pill text="Show in folder" onClick={() => void invoke("reveal", { path: file.path })} />
    </div>
  </>;
}

export type Calendar = { all: Appointment[]; error: string | null; ready: boolean };
const MIN = 60_000, EVERY = 10 * MIN;
/** Read again every ten minutes. Null without a link. */
export function useCalendar(link: string): Calendar | null {
  const [calendar, set] = useState<Calendar | null>(null);
  useEffect(() => {
    set(null);
    if (!link.trim()) return;
    let alive = true;
    const read = () => invoke<string | null>("island_calendar").then(
      text => { if (alive) set(text === null ? null : { all: appointments(text, Date.now()), error: null, ready: true }); },
      // What was read before stays right while the PC is offline.
      error => { if (alive) set(old => ({ all: old?.all ?? [], error: String(error), ready: true })); });
    // Settings saves the link while it is being typed.
    const first = setTimeout(read, 1500), id = setInterval(read, EVERY);
    return () => { alive = false; clearTimeout(first); clearInterval(id); };
  }, [link]);
  return calendar;
}

export function Appointments({ calendar, hour12 }: { calendar: Calendar; hour12?: boolean }) {
  const now = useNow(true, 5000), next = calendar.all.filter(e => Math.max(e.end, e.start + MIN) > now).slice(0, 2);
  const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12 });
  const day = (t: number) => {
    const days = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
    return days < 1 ? "" : (days === 1 ? "Tomorrow" : new Date(t).toLocaleDateString(undefined, { weekday: "long" })) + ", ";
  };
  if (!next.length) return <div className="isl-empty"><Icon bare name="calendar" size="xl" /><span>{calendar.error ?? "Nothing in the next seven days"}</span></div>;
  return <div className="isl-events">{next.map((e, i) => <div key={e.id}>
    <b>{e.title}</b>
    <small>{day(e.start)}{time(e.start)}{e.end > e.start && ` to ${time(e.end)}`}{!i && e.start - now < 12 * 60 * MIN && `, ${untilLabel(e.start - now, true)}`}</small>
  </div>)}</div>;
}
