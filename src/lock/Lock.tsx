// The lock screen, laid out as MacShell's MacLock/LockScreen.qml (MIT, (c) 2026 Rickky). It locks
// nothing itself.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button, Icon } from "../ui";
import { applyDesign, followSettings } from "../design";
import { pick, timeFormat, type Settings } from "../settings-bar";
import { clockText, msToNextMinute } from "../topbar/clock";
import { fitRect, parse } from "../desk/wallpaper";
import { clockTime } from "../desk/data";
import { Glyph, IdleArt, Morph, transport } from "../desk/Player";
import { ago, dismiss, useNotes, type Note } from "../notes";
import { useArt, useMedia } from "../widgets/NowPlaying";
import { currentLine, positionAt, useLyrics, type Line } from "./lyrics";
import { TallTime } from "./TallTime";
import { useLockGlass } from "./useLockGlass";

type Media = NonNullable<ReturnType<typeof useMedia>>;
const NOTES = 4, ALL_NOTES = 8;
/** Off for now. */
const SHOW_NOTES = false;
/** A jelly button's text: one print that stays sharp while the button swells (control-motion.css). The button needs its own label. */
const ink = (text: string) => <><span className="ink" aria-hidden>{text}</span><span className="ink-size" hidden aria-hidden>{text}</span></>;

/** The current media, kept for a moment when a player drops its session between two tracks. */
export function useHeldMedia(on: boolean): Media | null {
  const m = useMedia(on);
  const [held, setHeld] = useState(m);
  useEffect(() => {
    if (m) { setHeld(m); return; }
    const id = setTimeout(() => setHeld(null), 1500);
    return () => clearTimeout(id);
  }, [m]);
  return m ?? held;
}

/** The time, updated every `every` ms while `on`. */
export function useNow(on: boolean, every: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(id);
  }, [on, every]);
  return now;
}

function Clock({ hour12, ...place }: { hour12?: boolean } & Pick<ComponentProps<typeof TallTime>, "mode" | "glass">) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setTimeout(() => setNow(new Date()), msToNextMinute(now) + 20);
    return () => clearTimeout(id);
  }, [now]);
  return <TallTime {...place} text={clockText(now, undefined, hour12).time.replace(/\s?[AP]M$/i, "")}
    date={now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} />;
}

/** A click opens the app the notification came from; Windows lets no other program press the notification itself. */
function Notes() {
  const [all, setAll] = useState(false);
  const [notes, refresh] = useNotes(38, ALL_NOTES, false);
  const items = notes?.items ?? [], shown = items.slice(0, all ? ALL_NOTES : NOTES), more = items.length - shown.length;
  const open = (n: Note) => () => {
    void invoke("launch", { path: n.exe ?? `shell:AppsFolder\\${n.app}` });
    void dismiss(n.id);
    void invoke("lock_leave");
  };
  return <div className="lock-notes">
    {shown.map(n => <div className="lock-note" key={n.id}>
      <Button className="lock-note-open gel" onClick={open(n)} title={`Open ${n.name}`}>
        <i className="lock-glass gel-part" />
        {n.src ? <img src={n.src} alt="" /> : <Icon bare name="bell" size="lg" />}
        <span><b>{n.title || n.name}</b>{n.body && <small>{n.body}</small>}</span>
        <time>{ago(n.time, Date.now(), navigator.language)}</time>
      </Button>
      <Button className="lock-note-x" aria-label={`Dismiss ${n.title || n.name}`} onClick={() => void dismiss(n.id).then(() => refresh())}><Icon bare name="x" size="sm" /></Button>
    </div>)}
    {(all || more > 0) && items.length > NOTES && <Button className="lock-more gel" aria-label={all ? "Show less" : `${more} more`} aria-expanded={all} onClick={() => setAll(!all)}>{ink(all ? "Show less" : `${more} more`)}</Button>}
  </div>;
}

function Account({ locks }: { locks: boolean }) {
  const [account, setAccount] = useState<{ name: string; picture: number[] | null }>();
  useEffect(() => { invoke<typeof account>("account").then(setAccount, () => {}); }, []);
  const picture = useArt(account?.picture);
  return <div className="lock-account">
    <i>{picture ? <img src={picture} alt="" /> : account?.name.slice(0, 1).toUpperCase()}</i>
    <b>{account?.name}</b>
    <span>{locks ? "PC unlocked · Press Space to lock" : "PC unlocked · Press Space to close"}</span>
  </div>;
}

export function Progress({ m }: { m: Media }) {
  const now = useNow(m.playing && m.length > 0, 500);
  // Where the person jumped to, until the player reports it.
  const [jump, setJump] = useState<number | null>(null);
  useEffect(() => setJump(null), [m]);
  const pos = jump ?? positionAt(m, now), live = m.can_seek && m.length > 0;
  const seek = (secs: number) => {
    if (!live) return;
    const to = Math.max(0, Math.min(m.length, secs));
    setJump(to);
    void invoke("media_seek", { secs: to });
  };
  const keys = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" ? 5 : e.key === "ArrowLeft" ? -5 : 0;
    if (by) { e.stopPropagation(); seek(pos + by); }
  };
  return <div className="lock-progress">
    <span>{m.length ? clockTime(pos) : ""}</span>
    <div className={live ? "live" : undefined} role="slider" tabIndex={live ? 0 : -1} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(m.length)}
      aria-valuenow={Math.round(pos)} aria-valuetext={clockTime(pos)} aria-disabled={!live} onKeyDown={keys}
      onClick={e => { const r = e.currentTarget.getBoundingClientRect(); seek((e.clientX - r.left) / r.width * m.length); }}>
      <i style={{ width: m.length ? `${pos / m.length * 100}%` : 0 }} />
    </div>
    <span>{m.length ? "−" + clockTime(m.length - pos) : ""}</span>
  </div>;
}

function Lyrics({ m, on }: { m: Media; on: boolean }) {
  const { status, lines } = useLyrics(m.title, m.artist, on);
  const synced = status === "synced" && m.at > 0;
  const now = useNow(on && synced && m.playing, 100);
  const cur = synced ? currentLine(lines, positionAt(m, now)) : -1;
  const view = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState(0), [pull, setPull] = useState(0);
  // The current line rests about a third of the way down.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    const place = () => {
      const line = v.querySelectorAll<HTMLElement>(".lock-line")[Math.max(0, cur)];
      setTarget((line?.offsetTop ?? 0) - v.clientHeight * 0.3);
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(v);
    return () => size.disconnect();
  }, [cur, lines]);
  // New lyrics appear in place; only later moves glide.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    v.toggleAttribute("data-fresh", true);
    const id = setTimeout(() => v.removeAttribute("data-fresh"), 100);
    return () => clearTimeout(id);
  }, [lines]);
  useEffect(() => setPull(0), [lines]);
  // Synced lyrics glide back to the song after a manual scroll.
  useEffect(() => {
    if (!pull || !synced) return;
    const id = setTimeout(() => setPull(0), 3500);
    return () => clearTimeout(id);
  }, [pull, synced]);
  const jump = (l: Line) => m.can_seek && synced ? () => { void invoke("media_seek", { secs: l.t }); } : undefined;
  const message = { loading: "Loading lyrics…", none: "No lyrics in your music files" }[status as string];
  const scroll = (deltaY: number) => {
    const height = view.current?.scrollHeight ?? 0;
    setPull(p => Math.max(-target - (view.current?.clientHeight ?? 0) * 0.3, Math.min(height - target, p + deltaY * 0.6)));
  };
  return <div ref={view} className="lock-lyrics" data-synced={synced || undefined} inert={!on} onWheel={e => scroll(e.deltaY)}>
    {message ? <p role="status">{message}</p> : lines.map((l, i) => {
      const rel = i - Math.max(0, cur), far = Math.min(6, Math.abs(rel));
      // Not `transform`: a line's `scale` would shrink that distance too.
      const style = { translate: `0 ${-(target + pull)}px`, "--tilt": Math.max(-4, Math.min(4, rel)), "--lag": Math.max(0, Math.min(8, rel)), "--far": i === cur ? 0 : Math.max(1, far) } as CSSProperties;
      const cls = `lock-line${i === cur ? " now" : Math.abs(rel) === 1 ? " near" : ""}`;
      const go = jump(l);
      return go && l.text
        ? <Button key={i} className={cls} style={style} tabIndex={-1} aria-current={i === cur || undefined} onClick={go}>{l.text}</Button>
        : <div key={i} className={cls} style={style} aria-current={i === cur || undefined}>{l.text || (synced ? "•••" : "\u00a0")}</div>;
    })}
  </div>;
}

/** Blur once at a small size. The full-resolution wallpaper continues playing underneath. */
function Backdrop({ art }: { art: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const el = canvas.current, ctx = el?.getContext("2d");
      if (!el || !ctx) return;
      const scale = Math.max(el.width / img.width, el.height / img.height) * 1.4;
      const w = img.width * scale, h = img.height * scale;
      ctx.filter = "blur(12px) saturate(1.2) brightness(.65)";
      ctx.drawImage(img, (el.width - w) / 2, (el.height - h) / 2, w, h);
      setReady(true);
    };
    img.src = art;
    return () => { img.onload = null; };
  }, [art]);
  return <canvas ref={canvas} width={320} height={180} data-ready={ready || undefined} />;
}

function Player({ m, art, big, lyrics, onBig, onLyrics }: { m: Media; art?: string; big: boolean; lyrics: boolean; onBig: () => void; onLyrics: () => void }) {
  const play = m.playing ? "pause" : "play";
  const key = (kind: string, label: string, what: string, w: number, h: number) =>
    <Button className="lock-key gel" aria-label={label} onClick={e => transport(e.currentTarget, what)} style={{ "--w": w, "--h": h } as CSSProperties}>
      <span className="ink"><Morph k={kind}><Glyph kind={kind} w={w} h={h} u={1} /></Morph></span>
    </Button>;
  return <div className="lock-player lock-glass">
    <Button className="lock-cover pl-art" aria-label={big ? "Make the cover small" : "Make the cover big"} aria-expanded={big} onClick={onBig}>
      <Morph k={art ?? "idle"} soft>{art ? <img src={art} alt="" draggable={false} /> : <IdleArt />}</Morph>
    </Button>
    <div className="lock-title"><Morph k={m.title} soft><b>{m.title}</b></Morph></div>
    <div className="lock-artist"><Morph k={m.artist} soft><span>{m.artist}</span></Morph></div>
    <Progress m={m} />
    <div className="lock-keys">
      {key("prev", "Previous track", "prev", 30, 17)}
      {key(play, m.playing ? "Pause" : "Play", "toggle", 21, 26)}
      {key("next", "Next track", "next", 30, 17)}
      <Button className="lock-key lock-words gel" aria-label="Lyrics" aria-pressed={lyrics} onClick={onLyrics}><span className="ink"><Icon bare name="lyrics" size="lg" /></span></Button>
    </div>
  </div>;
}

export default function Lock({ main }: { main: boolean }) {
  const [shown, setShown] = useState(false), [leaving, setLeaving] = useState(false);
  const [live, setLive] = useState(false);
  const [wall, setWall] = useState<{ url: string; fit: string; part?: string; view?: string }>();
  const [hour12, setHour12] = useState<boolean>();
  const [locks, setLocks] = useState(false), [glassClock, setGlassClock] = useState(false);
  const [big, setBig] = useState(() => localStorage.getItem("lock.cover") !== "small");
  const [lyrics, setLyrics] = useState(false);
  const m = useHeldMedia(true);
  const art = useArt(m?.art);
  const [covers, setCovers] = useState<string[]>([]);
  useEffect(() => {
    if (art && big) setCovers(old => [...old.filter(url => url !== art).slice(-1), art]);
  }, [art, big]);

  useEffect(() => followSettings(s => { applyDesign(s); setHour12(timeFormat(s as Settings).hour12);
    setLocks(pick(s as Settings, "lock.exit", ["Lock PC", "Desktop"] as const, "Lock PC") === "Lock PC");
    setGlassClock((s as Settings)["lock.glassClock"] !== false); }).dispose, []);
  useEffect(() => {
    let disposed = false, url = "";
    const show = async () => {
      try {
        const { fit, part, image } = parse(await invoke<ArrayBuffer>("lock_wallpaper"));
        if (disposed || !image.length) return;
        url = URL.createObjectURL(new Blob([image.slice()]));
        const img = new Image();
        img.src = url;
        await img.decode();
        if (disposed) return;
        const r = part && fitRect(fit, img.naturalWidth, img.naturalHeight, innerWidth, innerHeight, part);
        const view = r && "inset(" + [-r.y / r.h, 1 - (innerWidth - r.x) / r.w, 1 - (innerHeight - r.y) / r.h, -r.x / r.w].map(v => v * 100 + "%").join(" ") + ")";
        setWall({ url, fit, part: part?.join(" "), view });
      } catch (e) {
        console.error("lock_wallpaper", e);
      } finally {
        if (!disposed) {
          setLive(await invoke<boolean>("lock_ready"));
          setShown(true);
        }
      }
    };
    void show();
    return () => { disposed = true; URL.revokeObjectURL(url); };
  }, []);
  // The big cover is shared with the other screens through storage.
  useEffect(() => {
    const follow = (e: StorageEvent) => { if (e.key === "lock.cover") setBig(e.newValue !== "small"); };
    addEventListener("storage", follow);
    return () => removeEventListener("storage", follow);
  }, []);
  useEffect(() => {
    const off = listen("lock:leave", () => setLeaving(true));
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Tab" || /^(Shift|Control|Alt|Meta|AltGraph|Media|Audio)/.test(e.key)) return;
      if (e.key === "Enter" && document.activeElement?.matches("button")) return;
      if (e.key === " ") e.preventDefault();
      if (!e.repeat) void invoke("lock_leave");
    };
    addEventListener("keydown", key);
    return () => { void off.then(f => f()); removeEventListener("keydown", key); };
  }, []);
  const root = useRef<HTMLElement>(null), slab = useRef<HTMLCanvasElement>(null);
  // Follow the rendered transition, including reversals, reduced motion and speed changes.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || (!shown && !leaving)) return;
    let frame = 0, last = -1;
    const fade = () => {
      const alpha = Math.round(Number(getComputedStyle(el).opacity) * 255);
      if (live && alpha !== last) {
        last = alpha;
        void invoke("lock_opacity", { alpha }).catch(() => setLive(false));
      }
      if (alpha !== (leaving ? 0 : 255)) frame = requestAnimationFrame(fade);
      else if (leaving) void getCurrentWindow().close();
    };
    fade();
    return () => cancelAnimationFrame(frame);
  }, [shown, live, leaving]);
  const glass = useLockGlass(root, slab, main, [shown, big, lyrics, !!m, wall, covers]);
  const toggleBig = () => { setBig(!big); localStorage.setItem("lock.cover", big ? "small" : "big"); };

  return <main ref={root} className="lock" data-live={live || undefined} data-glass={glass.on || undefined} data-solid={glass.solid || undefined} data-shown={shown && !leaving || undefined} data-leaving={leaving || undefined}
    data-big={!!m && big || undefined} data-lyrics={!!m && lyrics || undefined}>
    {wall && <img className="lock-wall" src={wall.url} data-fit={wall.fit} data-part={wall.part} style={wall.view ? { objectViewBox: wall.view } as CSSProperties : undefined} alt="" />}
    <div className="lock-backdrop" aria-hidden="true" data-active={big && !!art || undefined}>
      {covers.map(url => <Backdrop key={url} art={url} />)}
    </div>
    {main && <>
      <div className="lock-shade" />
      {glass.on && <canvas ref={slab} key={glass.key} className="lock-slab" aria-hidden />}
      <Clock hour12={hour12} mode={m && big ? "line" : m && lyrics ? "middle" : "tall"} glass={glassClock && glass.look} />
      {SHOW_NOTES && <Notes />}
      {m && <Player m={m} art={art} big={big} lyrics={lyrics} onBig={toggleBig} onLyrics={() => setLyrics(!lyrics)} />}
      {m && <Lyrics m={m} on={lyrics} />}
      <Account locks={locks} />
    </>}
  </main>;
}
