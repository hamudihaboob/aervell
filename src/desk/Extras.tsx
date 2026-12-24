// MacShell's extra widgets, laid out as ExtraWidgets.qml and ImageWidget.qml (MIT, (c) 2026 Rickky) in design
// pixels: Notes, Reminders, Batteries, Currencies, Photos and Image. Notes and Reminders are plain files you can edit
// anywhere (notes.md and reminders.md beside the settings), and edited right on the widget: click to type.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Button } from "../ui";
import { Card, DESIGN, usePoll, type CardProps } from "./Card";
import { addReminder, change, editReminder, parseReminders, plainNotes, sparkPath, sparkY, toggleReminder } from "./data";

const text = (name: string) => invoke<string>("desk_text", { name });
/** The layer never takes the keyboard (it must not steal focus from apps) except while a widget is being typed in. */
let fields = 0;
function useKeyboard(on: boolean) {
  useEffect(() => {
    if (!on) return;
    if (!fields++) void invoke("desk_focus", { on: true });
    // Leaving waits a moment: a click from one line to the next must not drop the layer behind apps in between.
    return () => { fields--; setTimeout(() => { if (!fields) void invoke("desk_focus", { on: false }); }, 150); };
  }, [on]);
}
/** Runs `then` when typing has really left `el`: taking the keyboard blurs and refocuses it once by itself. */
const onLeave = (el: HTMLElement, then: () => void) => setTimeout(() => {
  if (!document.hasFocus() || document.activeElement !== el) then();
}, 150);

const CHANGED = "Changed elsewhere", FAILED = "Couldn’t save. Retry.";
const put = (name: string, expected: string, next: string) => invoke<boolean>("desk_text_set", { name, expected, text: next });

/** One line of typing: Enter or clicking away keeps it, Escape drops it. `more`: Enter was pressed, so a list can go on. */
function LineEdit({ value, label, onDone }: { value: string; label: string; onDone: (text: string, more: boolean) => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (t: string, more = false) => {
    if (done.current) return;
    if (more && t.trim() && !value) { setV(""); onDone(t.trim(), true); return; }
    done.current = true;
    onDone(t.trim(), false);
  };
  useKeyboard(true);
  return <input className="rem-input wd-field" autoFocus value={v} placeholder={value ? undefined : label} aria-label={label} spellCheck={false}
    onChange={e => setV(e.target.value)} onBlur={e => onLeave(e.currentTarget, () => finish(v))}
    onKeyDown={e => { if (e.key === "Enter") finish(v, true); else if (e.key === "Escape") finish(""); }} />;
}

export function Notes(p: CardProps & { preview?: boolean }) {
  const [file, reload] = usePoll("notes", () => text("notes"), 4000, "");
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [typing, setTyping] = useState(false);
  useKeyboard(typing);
  // What is on disk as far as this draft knows: a save never overwrites anything else.
  const base = useRef("");
  const area = useRef<HTMLTextAreaElement>(null);
  // Saves run one after another, each against the text the last one wrote.
  const queue = useRef(Promise.resolve(true));
  const save = (next: string) => queue.current = queue.current.then(async () => {
    if (next === base.current) return true;
    const ok = await put("notes", base.current, next).catch(() => null);
    setNotice(ok ? "" : ok === null ? FAILED : CHANGED + ". Esc reloads.");
    if (ok) { base.current = next; reload(); }
    return !!ok;
  });
  const begin = async () => {
    if (p.preview) return;
    const now = await text("notes").catch(() => file);
    base.current = now;
    setTyping(true);
    setDraft(now);
  };
  // Saved after a short pause in typing, and on leaving.
  useEffect(() => {
    if (draft === null) return;
    const id = setTimeout(() => void save(draft), 600);
    return () => clearTimeout(id);
  }, [draft]);
  // What was typed stays on the widget until it is safely in the file.
  const end = async () => {
    setTyping(false);
    if (draft === null || await save(draft)) setDraft(null);
  };
  useEffect(() => {
    const a = area.current;
    if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); }
  }, [draft !== null]);
  return <Card {...p} className="notes">
    <span className="notes-head"><i className="notes-badge" aria-hidden />Notes</span>
    {draft === null
      ? <Button className="card-tap notes-text" aria-label="Edit notes" onClick={() => void begin()}>
          {plainNotes(file).trim() ? plainNotes(file) : <span className="wd-hint">Click to write a note</span>}
        </Button>
      : <textarea ref={area} className="notes-text wd-field" value={draft} spellCheck={false} aria-label="Notes"
          onPointerDown={() => setTyping(true)} onChange={e => setDraft(e.target.value)} onBlur={e => onLeave(e.currentTarget, () => void end())}
          onKeyDown={e => {
            if (e.key !== "Escape") return;
            if (notice) { setNotice(""); setDraft(null); setTyping(false); reload(); } else e.currentTarget.blur();
          }} />}
    {notice && <small className="wd-notice" role="status">{notice}</small>}
  </Card>;
}

export function Reminders(p: CardProps & { preview?: boolean }) {
  const [file, reload] = usePoll("reminders", () => text("reminders"), 4000, "");
  const [notice, setNotice] = useState("");
  // The line being retyped, or "new" for one being added.
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const items = parseReminders(file), left = items.filter(r => !r.done).length;
  const edit = (to: number | "new") => { if (!p.preview) setEditing(to); };
  const close = (at: number | "new") => setEditing(now => now === at ? null : now);
  // Edits the file as it is now, not as last polled; one on a line that has changed meanwhile is dropped.
  const write = async (change: (t: string) => string, line?: number) => {
    try {
      const now = await text("reminders");
      const same = line === undefined || now.split("\n")[line] === file.split("\n")[line];
      setNotice(same && await put("reminders", now, change(now)) ? "" : CHANGED + ". Try again.");
    } catch { setNotice(FAILED); }
    reload();
  };
  return <Card {...p} className="reminders">
    <div className="rem-head">
      <span className="rem-title">Reminders</span>
      <Button className="rem-add gel" aria-label="Add a reminder" onClick={() => edit("new")}><span className="ink"><i /><i /></span></Button>
      <b className="rem-count">{left}</b>
    </div>
    {notice && <small className="wd-notice" role="status">{notice}</small>}
    <ul className="rem-list">
      {items.map(r => <li key={r.line + r.text} className={r.done ? "done" : undefined}>
        <Button className="rem-tick gel" role="checkbox" aria-checked={r.done} aria-label={r.text} onClick={() => void write(t => toggleReminder(t, r.line), r.line)}>
          <span className="ink"><svg viewBox="0 0 11 11" aria-hidden><path d="M1.6 5.6L4.3 8.4L9.4 2.6" /></svg></span>
        </Button>
        {editing === r.line
          ? <LineEdit value={r.text} label={`Edit ${r.text}`} onDone={t => { close(r.line); if (t && t !== r.text) void write(f => editReminder(f, r.line, t), r.line); }} />
          : <Button className="card-tap rem-text gel-near" aria-label={`Edit ${r.text}`} onClick={() => edit(r.line)}>{r.text}</Button>}
        <Button className="rem-delete gel" aria-label={`Delete ${r.text}`} onClick={() => void write(t => editReminder(t, r.line, ""), r.line)}><span className="ink">×</span></Button>
      </li>)}
      {editing === "new" && <li><span className="rem-tick" aria-hidden /><LineEdit value="" label="New reminder"
        onDone={(t, more) => { if (!more) close("new"); if (t) void write(f => addReminder(f, t)); }} /></li>}
      {!items.length && editing !== "new" && <li><Button className="card-tap rem-text wd-hint" onClick={() => edit("new")}>Add a reminder</Button></li>}
    </ul>
  </Card>;
}

type Battery = { name: string; pct: number; charging: boolean; kind: string; minutes?: number | null; plugged?: boolean; saver?: boolean; parts?: [string, { pct: number; charging: boolean }][] };

/** What a battery is doing, in words: each AirPod and the case, time left, charging, plugged in or Battery saver. */
export function batteryState(b: Battery) {
  if (b.parts?.length) return b.parts.map(([name, l]) => `${name} ${l.charging ? "⚡" : ""}${l.pct}%`).join(" · ");
  if (b.charging) return "Charging";
  if (b.plugged) return "Plugged in";
  const time = b.minutes != null && b.minutes > 0
    ? `${b.minutes >= 60 ? `${Math.floor(b.minutes / 60)} h ` : ""}${b.minutes % 60} min left` : "";
  return [time, b.saver ? "Battery saver" : "", !time && b.pct <= 20 ? "Low, charge soon" : ""].filter(Boolean).join(" · ");
}
/** Clicking a battery opens where Windows shows it: power for this PC, Bluetooth for a device. */
const openBattery = (b: Battery) => () => { void invoke("launch", { path: b.kind === "laptop" ? "ms-settings:batterysaver" : "ms-settings:bluetooth" }); };

/** ExtraWidgets' WIcon device glyphs on an 18 grid; anything that is not a laptop, headset or mouse is a box. */
function DeviceIcon({ kind }: { kind: string }) {
  return <svg className="bat-icon" width="22" height="22" viewBox="0 0 18 18" aria-hidden>
    {kind === "laptop" ? <><rect x="3.5" y="4" width="11" height="7.6" /><path d="M1.5 14H16.5" /></>
      : kind === "headphones" ? <><path d="M3 10A6 6 0 0 1 15 10" /><rect className="solid" x="2.4" y="10" width="2.8" height="5" /><rect className="solid" x="12.8" y="10" width="2.8" height="5" /></>
      : kind === "mouse" ? <><rect x="4" y="2.5" width="10" height="13" rx="4.5" /><path d="M9 3V7" /></>
      : kind === "controller" ? <><path d="M5.6 5H12.4C15 5 16.6 9.4 16.2 12.4C16 14.4 13.8 14.4 12.6 12.8L11.6 11.5H6.4L5.4 12.8C4.2 14.4 2 14.4 1.8 12.4C1.4 9.4 3 5 5.6 5Z" /><path d="M6.4 7.2V9.8M5.1 8.5H7.7" /><circle className="solid" cx="11.8" cy="8.5" r="1" /></>
      : kind === "keyboard" ? <><rect x="1.5" y="5" width="15" height="8.5" rx="1.6" /><path d="M4.5 8H4.6M7.5 8H7.6M10.5 8H10.6M13.5 8H13.6M6 10.8H12" /></>
      : <rect x="3" y="5" width="12" height="8" />}
  </svg>;
}

export function Batteries(p: CardProps) {
  const [list] = usePoll("batteries", () => invoke<Battery[]>("desk_batteries"), 30000, [] as Battery[]);
  const tone = (b?: Battery) => b && b.pct <= 20 && !b.charging ? "low" : "ok";
  if (!list.length) return <Card {...p} className="batteries">
    <Button className="card-tap bat-none" onClick={() => void invoke("launch", { path: "ms-settings:bluetooth" })}>
      <DeviceIcon kind="headphones" /><span>No batteries</span><small>Connect a Bluetooth device</small>
    </Button>
  </Card>;
  if (p.size === "small" && list.length === 1) {
    // One device: a big ring, its level and what it is doing.
    const b = list[0];
    return <Card {...p} className="batteries">
      <Button className={`card-tap bat-one ${tone(b)}${b.charging ? " charging" : ""}`} aria-label={`${b.name}, ${b.pct}%`} onClick={openBattery(b)}>
        <span className="bat-ring big">
          <svg viewBox="0 0 58 58" aria-hidden><circle className="track" cx="29" cy="29" r="26" />
            <circle className="level" cx="29" cy="29" r="26" pathLength="100" strokeDasharray={`${b.pct} 100`} /></svg>
          <DeviceIcon kind={b.kind} />
        </span>
        <b className="bat-pct">{b.charging ? "⚡" : ""}{b.pct}%</b>
        <span className="bat-name">{b.name}</span>
      </Button>
    </Card>;
  }
  if (p.size === "small") {
    const shown = list.slice(0, 4);
    return <Card {...p} className="batteries">
      <div className="bat-rings" style={{ gridTemplateColumns: `repeat(${Math.min(2, shown.length)}, 58px)` }}>
        {shown.map(b => <Button key={b.name} className={`card-tap bat-ring ${tone(b)}${b.charging ? " charging" : ""}`}
          aria-label={`${b.name}, ${b.pct}%`} title={`${b.name}, ${b.pct}%`} onClick={openBattery(b)}>
          <svg viewBox="0 0 58 58" aria-hidden><circle className="track" cx="29" cy="29" r="26" />
            <circle className="level" cx="29" cy="29" r="26" pathLength="100" strokeDasharray={`${b.pct} 100`} /></svg>
          <DeviceIcon kind={b.kind} />
          <small className="bat-mini">{b.pct}</small>
        </Button>)}
      </div>
    </Card>;
  }
  return <Card {...p} className="batteries">
    <ul className={`bat-rows${p.size === "large" ? " roomy" : ""}`}>
      {list.slice(0, p.size === "large" ? 8 : 4).map(b => <li key={b.name} className={tone(b)}>
        <Button className="card-tap bat-row" aria-label={`${b.name}, ${b.pct}%`} onClick={openBattery(b)}>
          <DeviceIcon kind={b.kind} />
          <span className="bat-name">{b.name}{batteryState(b) && <small>{batteryState(b)}</small>}</span>
          <span className="bat-bar"><i style={{ width: `${b.pct}%` }} /></span>
          <b>{b.charging ? "⚡" : ""}{b.pct}%</b>
        </Button>
      </li>)}
    </ul>
  </Card>;
}

type Quote = { symbol: string; price: number; previous: number; closes: number[] };
export const RATES = ["EUR/USD", "EUR/GBP", "EUR/CHF", "EUR/JPY"];
/** "EUR/USD, GBP/USD" as typed in Settings. */
export const pairs = (v: unknown) => {
  const list = typeof v === "string" ? v.toUpperCase().split(/[\s,]+/).filter(s => /^[A-Z]{3}\/[A-Z]{3}$/.test(s)) : [];
  return list.length ? list : RATES;
};
const currency = new Intl.DisplayNames(["en"], { type: "currency" });
const rateName = (symbol: string) => symbol.split("/").map(c => currency.of(c)).join(" in ");
const price = (n: number) => n.toFixed(n < 20 ? 4 : 2);

function Spark({ q, w, h }: { q?: Quote; w: number; h: number }) {
  return <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
    {q && q.previous > 0 && q.closes.length > 1 && <path className="base" d={`M0 ${sparkY(q.closes, q.previous, h)}H${w}`} />}
    {q && <path d={sparkPath(q.closes, q.previous, w, h)} />}
  </svg>;
}

/** Currency rates of the European Central Bank, new once each working day. */
export function Rates(p: CardProps & { symbols?: string[] }) {
  const symbols = p.symbols?.length ? p.symbols : RATES;
  const [quotes] = usePoll("rates:" + JSON.stringify(symbols), () => invoke<Quote[]>("desk_rates", { symbols }).then(q => {
    if (!q.length) throw new Error("no rates");
    return q;
  }), 60 * 60000, [] as Quote[]);
  const tone = (q?: Quote) => q && change(q.price, q.previous) < 0 ? "down" : "up";
  const pct = (q?: Quote) => q ? `${change(q.price, q.previous) >= 0 ? "+" : ""}${change(q.price, q.previous).toFixed(2)}%` : "";
  const bodyW = DESIGN[p.size][0] - 32;
  if (p.size === "small") {
    const q = quotes.find(q => q.symbol === symbols[0]);
    return <Card {...p} className={`stocks small ${tone(q)}`}>
      <b className="stock-sym">{symbols[0]}</b>
      <span className="stock-name">{q ? rateName(q.symbol) : "Loading…"}</span>
      <Spark q={q} w={bodyW} h={52} />
      <b className="stock-price">{q ? price(q.price) : "--"}</b>
      <span className="stock-change">{pct(q)}</span>
    </Card>;
  }
  return <Card {...p} className="stocks">
    <ul className="stock-rows">
      {symbols.slice(0, 4).map(s => {
        const q = quotes.find(q => q.symbol === s);
        return <li key={s} className={tone(q)}>
          <span className="stock-id"><b>{s}</b><small>{q ? rateName(q.symbol) : ""}</small></span>
          <span className="stock-spark"><Spark q={q} w={bodyW - 118 - 96} h={24} /></span>
          <span className="stock-end"><b>{q ? price(q.price) : "--"}</b><small className="stock-pill">{pct(q)}</small></span>
        </li>;
      })}
    </ul>
  </Card>;
}

const picture = (path: string) => convertFileSrc(path, "deskimg");

/** Nothing to show yet: the whole widget is the button that fixes that. */
const Empty = ({ onPick, children }: { onPick: () => void; children: ReactNode }) => <Button className="card-tap picture-empty" onClick={onPick}>
  <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden><rect x="3" y="4.5" width="18" height="15" rx="3.2" /><circle cx="8.4" cy="9.6" r="1.6" /><path d="M3.6 17L9 12.6L12.4 15.4L16 11.6L20.6 16" /></svg>
  <span>{children}</span>
</Button>;

/** A random picture from the widget's own folder (or Pictures), changing every 15 minutes; its menu shows the next. */
export function Photos(p: CardProps & { src?: string; id?: string; onPick: () => void }) {
  const [list] = usePoll("photos:" + (p.src ?? ""), () => invoke<string[]>("desk_photos", { folder: p.src ?? null }), 15 * 60000, [] as string[]);
  const [at, setAt] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const next = (e: Event) => { if ((e as CustomEvent<string>).detail === p.id) setAt(i => i + 1); };
    addEventListener("desk:next-photo", next);
    return () => removeEventListener("desk:next-photo", next);
  }, [p.id]);
  const photo = list.length ? list[at % list.length] : "";
  useEffect(() => setReady(false), [photo]);
  return <Card {...p} pad={false} bleed className="photo"
    under={photo && <img className={ready ? "ready" : undefined} src={picture(photo)} alt="" draggable={false} decoding="async" onLoad={() => setReady(true)} />}>
    {photo && <Button className="card-tap" aria-label="Open photo" onClick={() => void invoke("launch", { path: photo })} />}
    {list.length ? <><span className="photo-shade" /><span className="photo-caption">Featured Photo</span></>
      : <Empty onPick={p.onPick}>{p.src ? "No pictures here. Choose another folder" : "Choose a folder of photos"}</Empty>}
  </Card>;
}

/** A picture the user chose; until then (or when the file is gone) MacShell's placeholder, which opens the picker. */
export function Picture(p: CardProps & { src?: string; onPick: () => void }) {
  const [state, setState] = useState<"loading" | "ready" | "missing">("loading");
  useEffect(() => setState("loading"), [p.src]);
  return <Card {...p} pad={false} bleed className="picture"
    under={p.src && state !== "missing" && <img className={state} src={picture(p.src)} alt="" draggable={false} decoding="async"
      onLoad={() => setState("ready")} onError={() => setState("missing")} />}>
    {(!p.src || state === "missing") && <Empty onPick={p.onPick}>{p.src ? "Picture not found. Choose another" : "Choose a picture"}</Empty>}
  </Card>;
}
