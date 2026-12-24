// Now Playing widget, laid out as MacShell's PlayerWidget.qml, PlayerBtn.qml, PlayerGlyph.qml and PlayerArt.qml
// (MIT, (c) 2026 Rickky), for the Windows media session. Everything is placed in MacShell's reference units (RU):
// Small and Medium are 202 RU tall, Large is 446 RU wide, and the contents are drawn at MacShell's 0.8 player scale.
import { covered } from "./covered";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "../ui";
import { useArt, useMedia } from "../widgets/NowPlaying";
import { Card, DESIGN, type CardProps } from "./Card";
import { coverTint } from "./data";
import { reducedMotion, tokenMs } from "../ui/tokens";

export function transport(button: HTMLButtonElement, what: string) {
  void invoke("media_do", { what });
  if (still() || (what !== "prev" && what !== "next")) return;
  const icon = button.querySelector("svg");
  if (!icon) return;
  const direction = what === "next" ? 1 : -1;
  for (const a of icon.getAnimations()) a.cancel();
  icon.animate([
    { translate: "0", opacity: 1 },
    { translate: direction * 30 + "%", opacity: 0, offset: .4 },
    { translate: direction * -30 + "%", opacity: 0, offset: .4 },
    { translate: "0", opacity: 1 },
  ], { duration: tokenMs("--d-pop"), easing: getComputedStyle(button).getPropertyValue("--e-out") });
}
const fmt = (sec: number) => { const s = Math.max(0, Math.floor(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

const still = () => reducedMotion() || document.documentElement.dataset.pop === "Off";

/** PlayerBtn.qml's morph: when `k` changes the old content blurs and shrinks away while the new one comes into focus.
 *  Used for the play / pause glyph, the cover and the text, so pausing, stopping and a new track all morph. */
export function Morph({ k, soft, children }: { k: string; soft?: boolean; children: ReactNode }) {
  const [gone, setGone] = useState<{ k: string; node: ReactNode }[]>([]);
  const last = useRef({ k, node: children }), changed = useRef(false);
  if (last.current.k !== k) {
    changed.current = !still();
    const old = last.current;
    if (changed.current) setGone(g => [...g.filter(x => x.k !== k && x.k !== old.k), old]);
  }
  last.current = { k, node: children };
  const cls = `morph${soft ? " soft" : ""}`;
  // One keyed list: the old content keeps its element, so a title that is scrolling fades out from where it is.
  return [
    ...gone.map(g => <span key={g.k} className={cls + " out"} aria-hidden onAnimationEnd={() => setGone(x => x.filter(y => y !== g))}>{g.node}</span>),
    <span key={k} className={cls + (changed.current ? " in" : "")}>{children}</span>,
  ];
}

/** MarqueeText.qml: one line that, when too long, rests 2.4 s, scrolls left at 34 px/s in a loop and fades at both ends.
 *  As in MarqueeText (startPad), the line reaches --pad further left than the text's resting place: at rest the text
 *  sits clear of the left fade, and it slides into the fade as it scrolls. */
function Marquee({ text }: { text: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const b = box.current, strip = b?.firstElementChild as HTMLElement | null;
    if (!b || !strip) return;
    const measure = () => setOver((strip.firstElementChild as HTMLElement).offsetWidth > b.clientWidth - parseFloat(getComputedStyle(b).paddingLeft) + 1);
    measure();
    void document.fonts.ready.then(measure);
  }, [text]);
  useEffect(() => {
    const strip = box.current?.firstElementChild as HTMLElement | null;
    if (!over || !strip || still()) return;
    // Rest, scroll one length (the copy lands where the text started), drop the animation and rest again: at rest
    // nothing animates, so the text is drawn sharp.
    let a: Animation | undefined, wait = 0;
    const rest = () => { wait = window.setTimeout(() => {
      // Measured now: at the start the font may not have loaded yet.
      const shift = (strip.firstElementChild as HTMLElement).offsetWidth + parseFloat(getComputedStyle(strip).columnGap);
      a = strip.animate([{ translate: "0" }, { translate: `${-shift}px` }], { duration: shift / 34 * 1000, easing: "linear" });
      if (covered()) a.pause();
      a.onfinish = () => { a?.cancel(); rest(); };
    }, 2400); };
    rest();
    return () => { clearTimeout(wait); a?.cancel(); };
  }, [over, text]);
  return <span ref={box} className={`marquee${over ? " over" : ""}`}>
    <span className="marquee-strip"><span>{text}</span>{over && <span aria-hidden>{text}</span>}</span>
  </span>;
}

/** PlayerGlyph.qml's shapes in a w x h box. */
export function Glyph({ kind, w, h, u }: { kind: string; w: number; h: number; u: number }) {
  const W = (f: number) => f * w, H = (f: number) => f * h;
  // Rounded shoulders and tip, with the point optically centred between the bars.
  const triangle = "M10 19 Q10 6 22 12 L87 45 Q96 50 87 55 L22 88 Q10 94 10 81Z";
  const head = (x: number, y: number, dir: number, sz: number) => `M${x} ${y}L${x - dir * sz} ${y - sz * 0.8}L${x - dir * sz} ${y + sz * 0.8}Z`;
  let body: ReactNode;
  if (kind === "play" || kind === "pause" || kind === "next" || kind === "prev") {
    return <svg className="pl-glyph" width={w * u} height={h * u} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
      <g stroke="none">
        {kind === "play" ? <path d={triangle} /> : kind === "pause" ? <>
          <rect x="10" y="9" width="32" height="82" rx="8" />
          <rect x="58" y="9" width="32" height="82" rx="8" />
        </> : <g transform={kind === "prev" ? "translate(100 0) scale(-1 1)" : undefined}>
          <path d={triangle} transform="translate(-4 -6) scale(.59 1.12)" />
          <path d={triangle} transform="translate(44 -6) scale(.59 1.12)" />
        </g>}
      </g>
    </svg>;
  }
  if (kind === "shuffle") body = <>
    <path className="line" strokeWidth={H(0.11)} d={`M${W(0.03)} ${H(0.26)}H${W(0.22)}C${W(0.46)} ${H(0.26)} ${W(0.5)} ${H(0.74)} ${W(0.74)} ${H(0.74)}H${W(0.8)}`} />
    <path className="line" strokeWidth={H(0.11)} d={`M${W(0.03)} ${H(0.74)}H${W(0.22)}C${W(0.46)} ${H(0.74)} ${W(0.5)} ${H(0.26)} ${W(0.74)} ${H(0.26)}H${W(0.8)}`} />
    <path strokeWidth={H(0.05)} d={head(W(0.99), H(0.26), 1, W(0.22)) + head(W(0.99), H(0.74), 1, W(0.22))} />
  </>;
  else body = <>
    <path className="line" strokeWidth={H(0.11)} d={`M${W(0.14)} ${H(0.58)}V${H(0.44)}Q${W(0.14)} ${H(0.2)} ${W(0.36)} ${H(0.2)}H${W(0.7)}`} />
    <path className="line" strokeWidth={H(0.11)} d={`M${W(0.86)} ${H(0.42)}V${H(0.56)}Q${W(0.86)} ${H(0.8)} ${W(0.64)} ${H(0.8)}H${W(0.3)}`} />
    <path strokeWidth={H(0.05)} d={head(W(0.9), H(0.2), 1, W(0.2)) + head(W(0.1), H(0.8), -1, W(0.2))} />
  </>;
  return <svg className="pl-glyph" width={w * u} height={h * u} viewBox={`0 0 ${w} ${h}`} aria-hidden>{body}</svg>;
}

/** The placeholder cover: our own eighth note on grey, in a 512 grid. */
const NOTE = "M247 146H265C269 193 331 203 331 262C331 288 321 306 309 320C314 274 291 251 265 244V334C265 364 238 386 208 386C183 386 167 372 167 352C167 326 193 306 222 306C232 306 240 308 247 312Z";
export function IdleArt() {
  return <svg viewBox="0 0 512 512" aria-hidden>
    <defs>
      <linearGradient id="pl-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" className="art-1" /><stop offset="1" className="art-2" /></linearGradient>
      <linearGradient id="pl-note" x1="0" y1="0" x2="0" y2="512" gradientUnits="userSpaceOnUse"><stop offset="0" className="note-1" /><stop offset="1" className="note-2" /></linearGradient>
      <filter id="pl-drop" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="4" stdDeviation="8" floodOpacity=".28" /></filter>
    </defs>
    <rect width="512" height="512" fill="url(#pl-bg)" />
    <path d={NOTE} fill="url(#pl-note)" filter="url(#pl-drop)" transform="translate(7 -10)" />
  </svg>;
}

type Btn = { x: number; y: number; w: number; h: number; kind: string; gw: number; gh: number; label: string; what: string;
  on?: boolean; tone?: string; off?: boolean; badge?: string };

export default function Player(p: CardProps & { preview?: boolean }) {
  const m = useMedia(!p.preview);
  const art = useArt(m?.art);
  const [now, setNow] = useState(Date.now());
  const [seek, setSeek] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!m?.playing || !m.length) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [m?.playing, m?.length]);
  // The face takes the cover's colour (PlayerWidget.tintFace); dropped at once for the next cover.
  useLayoutEffect(() => {
    const widget = root.current?.closest<HTMLElement>(".widget");
    if (!widget || p.preview || !art) return;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = 16;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!alive || !g) return;
      g.drawImage(img, 0, 0, 16, 16);
      const t = coverTint(g.getImageData(0, 0, 16, 16).data);
      if (!t) return;
      widget.style.setProperty("--tint-h", String(t.h));
      widget.style.setProperty("--tint-dark", `${Math.min(0.7, t.s * 0.75) * 100}%`);
      widget.style.setProperty("--tint-light", `${Math.min(0.7, t.s * 0.85) * 100}%`);
      widget.dataset.tint = "";
    };
    img.src = art;
    return () => { alive = false; delete widget.dataset.tint; };
  }, [art, p.preview]);

  const [dw, dh] = DESIGN[p.size];
  const small = p.size === "small", medium = p.size === "medium", large = p.size === "large";
  const u = 0.8 * (medium ? dh : dw) / (large ? 446 : 202), wr = dw / u, hr = dh / u, mx = 23;
  const artS = small ? 110 : medium ? hr - 142 : hr - 218, artX = large ? (wr - artS) / 2 : mx, artY = 23;
  const textX = medium ? mx + artS + 18 : mx, textW = wr - textX - mx - (medium ? 50 : 0);
  const titleCY = small ? hr - 60 : medium ? artY + artS / 2 - 16 : hr - 165;
  const subCY = small ? hr - 31 : medium ? artY + artS / 2 + 16 : hr - 137.5;
  const barCY = hr - 95.5, timeCY = hr - 75.2, ctlCY = hr - 44;
  const at = (x: number, y: number, w?: number, h?: number, fs?: number): CSSProperties =>
    ({ left: x * u, top: y * u, width: w && w * u, height: h && h * u, ["--fs" as string]: fs && fs * u });

  const length = m?.length ?? 0;
  const pos = seek ?? (length ? Math.min(length, m!.position + (m!.playing && m!.at ? Math.max(0, now - m!.at) / 1000 : 0)) : 0);
  const title = m ? m.title || "Unknown Title" : "Not Playing";
  const sub = m ? (m.artist ? (m.album ? `${m.artist} — ${m.album}` : m.artist) : m.album) : "Open a music app";
  const playKind = m?.playing ? "pause" : "play";
  const seekTo = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * length;
  };
  const button = (b: Btn) => <Button key={b.what} className={`pl-btn gel${b.on ? " on" : ""}${b.tone ? " " + b.tone : ""}`} aria-label={b.label}
    aria-pressed={b.on} disabled={!m || b.off} style={at(b.x, b.y, b.w, b.h)} onClick={e => transport(e.currentTarget, b.what)}>
    <span className="ink">
    <Morph k={b.kind}><Glyph kind={b.kind} w={b.gw} h={b.gh} u={u} /></Morph>
    {b.badge && <b className="pl-badge" style={{ ["--fs" as string]: b.gh * 0.42 * u }}>{b.badge}</b>}
    </span>
  </Button>;

  return <Card {...p} pad={false} className="player">
    <div ref={root} className="pl-art" style={{ ...at(artX, artY, artS, artS), borderRadius: `calc(${(large ? 22 : small ? 18 : 20) * u} * var(--t-desk-unit))` }}>
      <Morph k={art ?? "idle"} soft>{art ? <img src={art} alt="" draggable={false} /> : <IdleArt />}</Morph>
    </div>
    <b className="pl-title" style={{ ...at(textX, titleCY - 15, textW, 30, small ? 21 : 24), lineHeight: `${30 * u}px`, ["--pad" as string]: `${16 * u}px` }}><Morph k={title} soft><Marquee text={title} /></Morph></b>
    <span className="pl-sub" style={{ ...at(textX, subCY, textW, (small ? 18 : 21) * 1.3, small ? 18 : 21), lineHeight: `${(small ? 18 : 21) * 1.3 * u}px`, ["--pad" as string]: `${16 * u}px` }}><Morph k={sub} soft><Marquee text={sub} /></Morph></span>
    {small ? button({ x: (artX + artS + wr - mx) / 2 - 23, y: artY + artS / 2 - 23, w: 46, h: 46, kind: playKind, gw: 22, gh: 26, label: m?.playing ? "Pause" : "Play", what: "toggle", on: true })
      : <>
        <span className={`pl-bar${length && m?.can_seek ? " live" : ""}`} role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(length)}
          aria-valuenow={Math.round(pos)} style={{ ...at(mx, barCY, wr - 2 * mx), ["--h" as string]: 7 * u, ["--h-hot" as string]: 11 * u, ["--hit" as string]: 14 * u }}
          onPointerDown={e => { if (!length || !m?.can_seek) return; e.currentTarget.setPointerCapture(e.pointerId); setSeek(seekTo(e)); }}
          onPointerMove={e => { if (seek !== null) setSeek(seekTo(e)); }}
          onPointerUp={e => { if (seek === null) return; const s = seekTo(e); void invoke("media_seek", { secs: s }); setTimeout(() => setSeek(null), 900); }}>
          <i style={{ width: length ? `max(calc(var(--h) * var(--u)), ${pos / length * 100}%)` : 0 }} />
        </span>
        <span className="pl-time" style={at(mx, timeCY - 9, undefined, 18, 13)}>{m ? fmt(pos) : ""}</span>
        <span className="pl-time end" style={{ ...at(0, timeCY - 9, undefined, 18, 13), left: "auto", right: mx * u }}>{length ? "−" + fmt(length - pos) : ""}</span>
        {button({ x: 25, y: ctlCY - 22, w: 44, h: 44, kind: "shuffle", gw: 26, gh: 21, label: "Shuffle", what: "shuffle",
          on: !!m?.shuffle, tone: m?.shuffle ? undefined : "dim", off: !m?.can_shuffle })}
        {button({ x: 0.3 * wr - 28, y: ctlCY - 22, w: 56, h: 44, kind: "prev", gw: 44, gh: 25, label: "Previous track", what: "prev" })}
        {button({ x: 0.5 * wr - 26, y: ctlCY - 26, w: 52, h: 52, kind: playKind, gw: m?.playing ? 30 : 32, gh: 38, label: m?.playing ? "Pause" : "Play", what: "toggle", tone: "play" })}
        {button({ x: 0.7 * wr - 28, y: ctlCY - 22, w: 56, h: 44, kind: "next", gw: 44, gh: 25, label: "Next track", what: "next" })}
        {button({ x: wr - 25 - 44, y: ctlCY - 22, w: 44, h: 44, kind: "repeat", gw: 26, gh: 22, label: "Repeat", what: "repeat",
          on: !!m?.repeat, tone: m?.repeat ? undefined : "dim", off: !m?.can_repeat, badge: m?.repeat === 1 ? "1" : "" })}
      </>}
  </Card>;
}
