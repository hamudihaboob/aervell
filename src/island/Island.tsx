// The Dynamic Island. Own code; github.com/vorssaint/vorssaint-utils (GPL-3.0) was only looked at for its behaviour.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Button, Icon } from "../ui";
import { applyDesign, followSettings } from "../design";
import { Glyph, IdleArt, Morph, transport } from "../desk/Player";
import { Progress, useHeldMedia, useNow } from "../lock/Lock";
import { currentLine, positionAt, useLyrics } from "../lock/lyrics";
import { speed } from "../ui/shellMotion";
import { useNotes, type Note } from "../notes";
import { useArt } from "../widgets/NowPlaying";
import { timeFormat } from "../settings-bar";
import { AirPods, Appointments, Controls, DownloadPage, Pill, useCalendar, type Download, type Pods } from "./Pages";
import { untilLabel } from "./calendar";
import { batteryNews, bytesLabel, coverHue, GAP, IDLE, isPill, left, load, openScale, pause, scaleFor, sizeOf, start, timeLabel, viewOf, WINDOW, type NoticeKind, type Page, type Timer } from "./logic";
import { ShelfPage, useShelf } from "./Shelf";
import { useShape } from "./useShape";

type Media = NonNullable<ReturnType<typeof useHeldMedia>>;
type Notice = { kind: NoticeKind; level?: number; off?: boolean; note?: Note };
/** How long a notice stays (ms). */
const STAY: Record<NoticeKind, number> = { volume: 1600, battery: 4000, note: 5000, done: 60_000, airpods: 4000, quiet: 2000, download: 5000, saved: 8000, event: 8000 };
const PAGES: Record<Page, [label: string, icon: string]> = { music: ["Now Playing", "music"], timer: ["Timer", "timer"], controls: ["Controls", "mb-switches"],
  shelf: ["File Shelf", "folder"], airpods: ["AirPods", "headphones"], download: ["Download", "down"], event: ["Appointments", "calendar"] };
/** An appointment is announced this long before it begins, and stays in a free island from `near` on. */
const SOON = { told: 10 * 60_000, near: 30 * 60_000 };
/** How long a finished download keeps its page. */
const KEPT = 5 * 60_000;
const AFTER_PAUSE = 30_000;
const MINUTES = [1, 5, 10, 15, 30, 60];
const MIN = 60_000, LONGEST = 12 * 60 * MIN;

/** Three soft notes made here, so there is no sound file to license. */
function chime() {
  const audio = new AudioContext(), out = audio.createGain();
  out.connect(audio.destination);
  [659, 784, 988].forEach((frequency, i) => {
    const at = audio.currentTime + i * .18, note = audio.createOscillator(), level = audio.createGain();
    note.frequency.value = frequency;
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(.16, at + .02);
    level.gain.exponentialRampToValueAtTime(.001, at + .7);
    note.connect(level).connect(out);
    note.start(at);
    note.stop(at + .75);
    if (i === 2) note.onended = () => void audio.close();
  });
}

function useTimer(onDone: () => void) {
  const [timer, set] = useState<Timer>(() => load(localStorage.getItem("island.timer"), Date.now()));
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => localStorage.setItem("island.timer", JSON.stringify(timer)), [timer]);
  // The other screen's island has the same timer.
  useEffect(() => {
    const follow = (e: StorageEvent) => { if (e.key === "island.timer" && e.newValue) set(load(e.newValue, Date.now())); };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, []);
  useEffect(() => {
    if (timer.end === null) return;
    const id = setTimeout(() => { set({ ...timer, end: null, left: 0 }); done.current(); }, Math.max(0, timer.end - Date.now()));
    return () => clearTimeout(id);
  }, [timer]);
  return [timer, set] as const;
}

function Left({ timer }: { timer: Timer }) {
  const now = useNow(timer.end !== null, 200);
  return <time>{timeLabel(left(timer, now))}</time>;
}

const Cover = ({ art }: { art?: string }) => <span className="isl-cover pl-art">
  <Morph k={art ?? "idle"} soft>{art ? <img src={art} alt="" draggable={false} /> : <IdleArt />}</Morph>
</span>;

/** They follow the sound that is really playing (beat.rs, 30 looks a second). A CSS animation or transition would
 *  redraw the window at the screen's full rate for as long as music plays, which was measured to cost far more. */
/** Two can be there for a moment while the island changes, and the last one to go ends the listening. */
let listening = 0;
function Bars({ on, art }: { on: boolean; art?: string }) {
  const bars = useRef<HTMLSpanElement>(null);
  const [tone, setTone] = useState<ReturnType<typeof coverHue>>(null);
  useEffect(() => {
    if (!art) { setTone(null); return; }
    let alive = true;
    const img = new Image();
    img.onload = () => {
      const pen = Object.assign(document.createElement("canvas"), { width: 24, height: 24 }).getContext("2d", { willReadFrequently: true });
      if (!alive || !pen) return;
      pen.drawImage(img, 0, 0, 24, 24);
      setTone(coverHue(pen.getImageData(0, 0, 24, 24).data));
    };
    img.src = art;
    return () => { alive = false; };
  }, [art]);
  useEffect(() => {
    if (!on || !speed()) return;
    const all = [...bars.current!.children] as HTMLElement[];
    // The power lifts quiet parts, so most bars stand and only a silent one is a dot.
    const un = getCurrentWebviewWindow().listen<number[]>("island:levels", e =>
      all.forEach((bar, i) => bar.style.setProperty("--level", (e.payload[i] ** .65).toFixed(3))));
    all.forEach(bar => bar.style.setProperty("--level", "0"));
    if (!listening++) void invoke("island_listen", { on: true });
    return () => { if (!--listening) void invoke("island_listen", { on: false }); void un.then(f => f()); all.forEach(bar => bar.style.removeProperty("--level")); };
  }, [on]);
  return <span ref={bars} className="isl-bars" data-on={on || undefined} data-tone={!!tone || undefined}
    style={tone ? { "--tone-h": tone.h, "--tone-s": tone.s + "%" } as React.CSSProperties : undefined} aria-hidden><i /><i /><i /><i /><i /><i /></span>;
}

function Words({ m }: { m: Media }) {
  const { status, lines } = useLyrics(m.title, m.artist, true);
  const synced = status === "synced" && m.at > 0;
  const now = useNow(synced && m.playing, 150);
  const at = synced ? currentLine(lines, positionAt(m, now)) : -1;
  const message = { loading: "Loading lyrics…", none: "No lyrics in your music files",
    plain: "These lyrics have no times", synced: synced ? undefined : "No reliable timing for this recording" }[status as string];
  return <div className="isl-words" role="status">
    {message ? <p>{message}</p> : <Morph k={String(at)} soft><b>{lines[at]?.text || "•••"}</b><span>{lines[at + 1]?.text}</span></Morph>}
  </div>;
}

function Music({ m, art, lyrics, scale, onLyrics }: { m: Media | null; art?: string; lyrics: boolean; scale: number; onLyrics: () => void }) {
  if (!m) return <div className="isl-empty"><Icon bare name="music" size="xl" /><span>Nothing is playing</span></div>;
  const key = (kind: string, label: string, what: string, w: number, h: number) =>
    <Button className={`isl-key gel${what === "toggle" ? " main" : ""}`} aria-label={label} onClick={e => transport(e.currentTarget, what)}><span className="ink"><Morph k={kind}><Glyph kind={kind} w={w} h={h} u={scale} /></Morph></span></Button>;
  return <>
    <div className="isl-track">
      <Cover art={art} />
      <div className="isl-names">
        <div><Morph k={m.title} soft><b>{m.title}</b></Morph></div>
        <div><Morph k={m.artist} soft><span>{m.artist}</span></Morph></div>
      </div>
    </div>
    <Progress m={m} />
    <div className="isl-keys">
      <Button className="isl-key gel" aria-label="Lyrics" aria-pressed={lyrics} onClick={onLyrics}><span className="ink"><Icon bare name="lyrics" size="lg" /></span></Button>
      {key("prev", "Previous track", "prev", 24, 14)}
      {m.playing ? key("pause", "Pause", "toggle", 14, 17) : key("play", "Play", "toggle", 14, 17)}
      {key("next", "Next track", "next", 24, 14)}
      <span className="isl-key" />
    </div>
    {lyrics && <Words m={m} />}
  </>;
}

function TimerPage({ timer, set }: { timer: Timer; set: (t: Timer) => void }) {
  const running = timer.end !== null, begun = running || timer.left > 0;
  const length = (ms: number) => set({ ...IDLE, length: Math.max(MIN, Math.min(LONGEST, ms)) });
  return <>
    <div className="isl-time" data-on={begun || undefined}>
      {begun ? <Left timer={timer} /> : <time>{timeLabel(timer.length)}</time>}
    </div>
    <div className="isl-minutes" inert={begun}>
      {MINUTES.map(n => <Button key={n} className="isl-minute gel" aria-label={n === 1 ? "1 minute" : `${n} minutes`} aria-pressed={timer.length === n * MIN} onClick={() => length(n * MIN)}>
        <span className="ink" aria-hidden>{n}</span><span className="ink-size" hidden aria-hidden>{n}</span>
      </Button>)}
    </div>
    <div className="isl-actions">
      {begun ? <Pill text="Cancel" onClick={() => set({ ...IDLE, length: timer.length })} />
        : <>
          <Button className="isl-key gel" aria-label="One minute less" disabled={timer.length <= MIN} onClick={() => length(timer.length - MIN)}><span className="ink"><Icon bare name="minus" size="lg" /></span></Button>
          <Button className="isl-key gel" aria-label="One minute more" disabled={timer.length >= LONGEST} onClick={() => length(timer.length + MIN)}><span className="ink"><Icon bare name="plus" size="lg" /></span></Button>
        </>}
      <Pill strong text={running ? "Pause" : begun ? "Resume" : "Start"} onClick={() => set(running ? pause(timer, Date.now()) : start(timer, Date.now()))} />
    </div>
  </>;
}

/** Notifications that arrived since the island came up. */
function useNewNote(show: (n: Note) => void) {
  const [notes] = useNotes(32, 8, false);
  const seen = useRef<Set<number> | null>(null);
  const latest = useRef(show);
  latest.current = show;
  const ids = notes?.items.map(n => n.id).join();
  useEffect(() => {
    if (notes?.access !== "allowed") return;
    const before = seen.current;
    seen.current = new Set(notes.items.map(n => n.id));
    const fresh = before && notes.items.find(n => !before.has(n.id));
    if (fresh) void invoke<boolean>("island_quiet").then(quiet => { if (!quiet) latest.current(fresh); });
  }, [ids, notes?.access]);
  return (id?: number) => notes?.items.find(n => n.id === id)?.src;
}

export default function Island() {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<Page | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const shelf = useShelf(() => setOpen("shelf"));
  const [lyrics, setLyrics] = useState(false);
  const [floats, setFloats] = useState<boolean | null>(null);
  const [over, setOver] = useState(false), [pressed, setPressed] = useState(false);
  const grab = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const [side, setSide] = useState(() => Math.min(screen.width, screen.height));
  const [timer, setTimer] = useTimer(() => { setNotice({ kind: "done" }); void invoke<boolean>("island_main").then(main => { if (main) chime(); }); });
  // Answered on one screen, a timer's end goes away on the other too.
  const answered = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const c = answered.current = new BroadcastChannel("island.done");
    c.onmessage = () => setNotice(was => was?.kind === "done" ? null : was);
    return () => c.close();
  }, []);
  const answer = () => { setNotice(null); answered.current?.postMessage(0); };
  // The end of a timer is not pushed away by a volume key or a message.
  const tell = (n: Notice) => setNotice(was => was?.kind === "done" ? was : n);
  const picture = useNewNote(note => tell({ kind: "note", note }));

  const [pods, setPods] = useState<Pods | null>(null), [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!arrived) return;
    if (!pods) { setArrived(false); return; }
    // They send their battery a moment after they connect.
    const id = setTimeout(() => { setArrived(false); tell({ kind: "airpods" }); }, pods.battery ? 0 : 6000);
    return () => clearTimeout(id);
  }, [arrived, pods]);

  const [files, setFiles] = useState<Download[]>([]), [saved, setSaved] = useState<Download | null>(null);
  const known = useRef(new Set<string>());
  const fetched = (all: Download[]) => {
    const done = all.find(d => d.done), fresh = all.find(d => !d.done && !known.current.has(d.id));
    known.current = new Set(all.map(d => d.id));
    setFiles(all.filter(d => !d.done).reverse());
    if (done) { setSaved(done); tell({ kind: "saved" }); } else if (fresh) tell({ kind: "download" });
  };
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(null), KEPT);
    return () => clearTimeout(id);
  }, [saved]);
  const file = files[0] ?? saved;

  const [link, setLink] = useState(""), [hour12, setHour12] = useState<boolean>();
  const calendar = useCalendar(link), clock = useNow(!!calendar?.all.length, 5000);
  const event = calendar?.all.find(e => e.start > clock - 60_000), soon = event ? event.start - clock : Infinity;
  const told = useRef("");
  useEffect(() => {
    if (!event || soon > SOON.told || told.current === event.id) return;
    told.current = event.id;
    tell({ kind: "event" });
  }, [event?.id, soon <= SOON.told]);

  const m = useHeldMedia(true);
  const art = useArt(m?.art);
  const playing = !!m?.playing;
  const [lively, setLively] = useState(false);
  useEffect(() => {
    if (playing) { setLively(true); return; }
    const id = setTimeout(() => setLively(false), AFTER_PAUSE);
    return () => clearTimeout(id);
  }, [playing]);

  useEffect(() => followSettings(s => { applyDesign(s); const all = s as Record<string, unknown>;
    setFloats(all["island.style"] !== "Notch"); setLink(String(all["island.calendar"] ?? "")); setHour12(timeFormat(all).hour12); }).dispose, []);
  useEffect(() => {
    const me = getCurrentWebviewWindow();
    const offs = [
      me.listen<boolean>("island:shown", e => setShown(e.payload)),
      me.listen<number>("island:screen", e => setSide(e.payload)),
      // From the host: outside the island clicks and moves go to what is below, so the page may not see the pointer leave.
      me.listen<boolean>("island:over", e => { setOver(e.payload); if (!e.payload) setPressed(false); }),
      me.listen("island:outside", () => setOpen(null)),
      me.listen<[number, boolean]>("island:volume", ({ payload: [level, off] }) => tell({ kind: "volume", level, off })),
      me.listen<[[number, boolean], [number, boolean]]>("island:battery", ({ payload: [was, is] }) => {
        if (batteryNews(was, is)) tell({ kind: "battery", level: is[0], off: !is[1] });
      }),
      me.listen<[Pods | null, boolean]>("island:airpods", ({ payload: [now, news] }) => { setPods(now); if (news) setArrived(true); }),
      me.listen<boolean>("island:dnd", e => tell({ kind: "quiet", off: !e.payload })),
      me.listen<Download[]>("island:downloads", e => fetched(e.payload)),
    ];
    void invoke<Pods | null>("island_now").then(setPods);
    void offs[0].then(() => invoke<boolean | null>("island_shown")).then(on => { if (on !== null) setShown(on); });
    return () => offs.forEach(off => void off.then(f => f()));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), STAY[notice.kind]);
    return () => clearTimeout(id);
  }, [notice]);

  const begun = timer.end !== null || timer.left > 0;
  const music = !!m && lively;
  const pages = (Object.keys(PAGES) as Page[]).filter(p => p === "airpods" ? pods : p === "download" ? file : p === "event" ? calendar : true);
  // What a page or a notice was about can go away while it shows.
  const has = { airpods: !!pods, download: !!files.length, saved: !!saved, event: !!event } as Partial<Record<NoticeKind, boolean>>;
  const page = shelf.hover ? "shelf" : open && (pages.includes(open) ? open : "controls"), kind = notice && has[notice.kind] !== false ? notice.kind : null;
  const view = viewOf({ open: page, notice: kind, music, timer: begun, download: !!files.length, event: soon <= SOON.near, shelf: !!shelf.paths.length });
  const small = floats ? scaleFor(side) : 1, large = openScale(small), scale = isPill(view) ? small : large;
  const size = sizeOf(view, lyrics && !!m, !!floats, scale), gap = floats ? Math.round(GAP * small) : 0;
  const pull = useShape(box, { size, shown: shown && floats !== null, gap, floats: !!floats, scale: large, over, pressed });
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const g = grab.current;
      if (g?.id !== e.pointerId) return;
      const way = [e.clientX - g.x, e.clientY - g.y] as const;
      // Captured only once it is a pull, so a plain click still reaches the button in it, and a pull clicks nothing.
      if (!g.moved && Math.hypot(...way) >= 4) { g.moved = true; box.current?.setPointerCapture(e.pointerId); }
      if (g.moved) pull(way);
    };
    const up = () => { grab.current = null; pull(null); setPressed(false); };
    window.addEventListener("pointermove", move);
    for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, up);
    return () => { window.removeEventListener("pointermove", move); for (const type of ["pointerup", "pointercancel", "blur"]) window.removeEventListener(type, up); };
  }, []);
  const hold = shelf.hover || open !== null || kind !== null;
  useEffect(() => {
    // From the very edge, so a pointer thrown against it still hits (.isl-edge).
    void invoke("island_area", { area: [(WINDOW[0] - size[0]) / 2, 0, size[0], gap + size[1]], hold });
  }, [size[0], size[1], gap, hold]);

  const expand = (to?: Page) => { setNotice(null); setOpen(to ?? (music || (m && !begun) ? "music" : "timer")); };
  const symbol = <Icon bare name="timer" size="md" />;
  const compact = (label: string, start: React.ReactNode, end?: React.ReactNode) =>
    <Button className="isl-compact" aria-label={label} onClick={() => expand()}>{start}{end}</Button>;
  /** One line about something that has a page. */
  const line = (to: Page, icon: string, text: string, end?: React.ReactNode, tone?: string) =>
    <Button className="isl-line" data-tone={tone} onClick={() => expand(to)}><Icon bare name={icon} size="lg" /><b>{text}</b><span className="isl-end">{end}</span></Button>;
  const level = (icon: string, off?: boolean) => <Button className="isl-level" aria-label="Close" onClick={() => setNotice(null)}>
    <Icon bare name={icon} size="lg" />
    <span className="isl-track-bar" data-low={notice?.kind === "battery" && off && (notice.level ?? 100) <= 20 || undefined}><i style={{ width: `${notice?.kind === "volume" && off ? 0 : notice?.level ?? 0}%` }} /></span>
    <span className="isl-number">{notice?.level}%</span>
  </Button>;

  const face = () => {
    switch (view) {
      case "shelf": return line("shelf", "folder", "File Shelf", shelf.paths.length);
      case "rest": return compact("Open island", null);
      case "music": return compact("Now Playing", <Cover art={art} />, <Bars on={playing && shown} art={art} />);
      case "timer": return compact("Timer", <span className="isl-orange">{symbol}</span>, <span className="isl-orange"><Left timer={timer} /></span>);
      case "both": return compact("Now Playing and timer", <Cover art={art} />, <span className="isl-orange"><Left timer={timer} /></span>);
      case "volume": return level(notice?.off || !notice?.level ? "volume-off" : "volume", notice?.off);
      case "battery": return level(notice?.off ? "battery" : "charging", notice?.off);
      case "note": {
        const note = notice!.note!, src = picture(note.id);
        return <Button className="isl-note" aria-label="Close notification" onClick={() => setNotice(null)}>
          {src ? <img src={src} alt="" /> : <Icon bare name="bell" size="xl" />}
          <span><b>{note.title || note.name}</b><small>{note.body || note.name}</small></span>
        </Button>;
      }
      case "done": return <div className="isl-done">
        <span className="isl-orange"><Icon bare name="timer" size="xl" /></span>
        <span><b>Timer done</b><small>{timeLabel(timer.length)}</small></span>
        <Pill text="Repeat" onClick={() => { setTimer(start(timer, Date.now())); answer(); }} />
        <Pill strong text="OK" onClick={answer} />
      </div>;
      case "airpods": return line("airpods", "headphones", pods!.name, pods!.battery && `${pods!.battery.pct}%`, pods!.battery && pods!.battery.pct <= 20 ? "low" : "good");
      case "quiet": return line("controls", "moon", "Do Not Disturb", notice!.off ? "Off" : "On");
      case "download": return line("download", "down", files[0].name ?? "Downloading", bytesLabel(files[0].bytes));
      case "event": return line("event", "calendar", event!.title, untilLabel(soon), "event");
      case "saved": return <div className="isl-done">
        <span className="isl-mark"><Icon bare name="file" size="xl" /></span>
        <span><b>{saved!.name}</b><small>Downloaded</small></span>
        <Pill text="Show in folder" onClick={() => { void invoke("reveal", { path: saved!.path }); setNotice(null); }} />
      </div>;
      default: return <div className="isl-page">
        {page === "music" ? <Music m={m} art={art} lyrics={lyrics} scale={floats ? 1.2 : 1} onLyrics={() => setLyrics(!lyrics)} />
          : page === "shelf" ? <ShelfPage shelf={shelf} />
          : page === "timer" ? <TimerPage timer={timer} set={setTimer} />
          : page === "airpods" ? <AirPods pods={pods!} />
          : page === "download" ? <DownloadPage file={file!} more={files.length - 1} />
          : page === "event" ? <Appointments calendar={calendar!} hour12={hour12} />
          : <Controls />}
        <nav className="isl-tabs" aria-label="Pages">{pages.map(p =>
          <Button key={p} className="isl-tab gel" aria-label={PAGES[p][0]} aria-current={p === page ? "page" : undefined} onClick={() => setOpen(p)}><span className="ink"><Icon bare name={PAGES[p][1]} size="md" /></span></Button>)}</nav>
      </div>;
    }
  };

  return <div ref={box} className="isl" data-view={view} data-floats={floats || undefined}
    // A button in it that moves by itself is pressed and pulled alone.
    onPointerDown={e => { 
      if (e.button !== 0 || (e.target as Element).closest(".gel, .lock-progress, .slider-root, .isl-shelf")) return;
      grab.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      setPressed(true);
    }}>
    {floats && !hold && <div className="isl-edge" style={{ height: gap }} onClick={() => expand(view === "download" || view === "event" || view === "shelf" ? view : undefined)} />}
    <div className="isl-shape" />
    <div className="isl-body"><Morph k={view} soft><div className="isl-face" style={{ zoom: scale, "--zoom": scale, width: size[0] / scale, height: size[1] / scale } as React.CSSProperties}>{face()}</div></Morph></div>
  </div>;
}
