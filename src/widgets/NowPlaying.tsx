import { Button } from "../ui/Button";
import { useEffect, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Seg } from "./seg";
import { Icon } from "../ui/Icon";

type Media = { title: string; artist: string; playing: boolean; art: number[] | null; position: number; length: number; at: number; rate?: number;
  album: string; shuffle: boolean; repeat: number; can_shuffle: boolean; can_repeat: boolean; can_seek: boolean };


/** The current media session, or null; follows `media:changed`. */
export function useMedia(on: boolean): Media | null {
  const [m, setM] = useState<Media | null>(null);
  useEffect(() => {
    if (!on) return;
    invoke<Media | null>("media").then(setM, () => {});
    const off = listen<Media | null>("media:changed", (e) => setM(e.payload));
    return () => { off.then((f) => f(), () => {}); };
  }, [on]);
  return m;
}

/** An object URL for the artwork bytes, revoked when they change. Every media update (play, pause, seek) sends the
 *  bytes again as a new array, so the URL follows their content: the same cover keeps its URL and is not redrawn. */
export function useArt(bytes: number[] | null | undefined): string | undefined {
  const [art, setArt] = useState<{ bytes: number[]; url: string }>();
  useEffect(() => {
    if (!bytes?.length) { setArt(undefined); return; }
    setArt(prev => prev && sameBytes(prev.bytes, bytes) ? prev : { bytes, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)])) });
  }, [bytes]);
  useEffect(() => art && (() => URL.revokeObjectURL(art.url)), [art]);
  return art?.url;
}
export const sameBytes = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export default function NowPlaying() {
  const m = useMedia(true);
  const art = useArt(m?.art);
  if (!m) return null;
  const act = (what: string) => (e: MouseEvent) => { e.stopPropagation(); void invoke("media_do", { what }); };
  return (
    <Seg id="widget.now-playing" title={m.artist ? `${m.title} · ${m.artist}` : m.title}>
      <div className="np">
        {art ? <img className="np-art" src={art} alt="" draggable={false} /> : <span className="np-art"><Icon bare name="music" size="md" /></span>}
        <div className="np-text"><b>{m.title}</b>{m.artist && <span>{m.artist}</span>}</div>
        <Button type="button" className="np-btn tap" aria-label={m.playing ? "Pause" : "Play"} onClick={act("toggle")}><Icon bare name={m.playing ? "pause" : "play"} size="md" /></Button>
        <Button type="button" className="np-btn tap" aria-label="Next track" onClick={act("next")}><Icon bare name="next" size="md" /></Button>
      </div>
    </Seg>
  );
}
