// Lyrics for the current track, from the person's own music file, after MacShell's MacLock/LockScreen.qml (MIT, (c) 2026 Rickky).
// Nothing is sent anywhere.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Line = { t: number; text: string };
export type Lyrics = { status: "loading" | "synced" | "plain" | "none"; lines: Line[] };
type Timed = { playing: boolean; position: number; length: number; at: number; rate?: number };

const CREDIT = /^(producer|lyricist|composer|lyrics|composed|written)( by)?\s*[:：]/i;

export function parseLrc(text: string): Line[] {
  // The file's own correction, in milliseconds; positive means sooner.
  const early = +(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(text)?.[1] ?? 0) / 1000;
  return text.split(/\r?\n/).flatMap(line => {
    const words = line.replace(/\[[^\]]*\]/g, "").trim();
    if (CREDIT.test(words)) return [];
    return [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)].map(m => ({ t: Math.max(0, +m[1] * 60 + +m[2] - early), text: words }));
  }).sort((a, b) => a.t - b.t);
}

/** Lyrics as a music file carries them: with times (LRC) or as plain text. */
export function ownLyrics(text: string): Lyrics {
  const lines = parseLrc(text);
  return lines.some(l => l.text) ? { status: "synced", lines } : { status: "plain", lines: text.trim().split(/\r?\n/).map(l => ({ t: -1, text: l.trim() })) };
}

export function positionAt(m: Timed, now: number): number {
  if (!m.length) return 0;
  return Math.max(0, Math.min(m.length, m.position + (m.playing && m.at > 0 ? Math.max(0, now - m.at) / 1000 * (m.rate ?? 1) : 0)));
}

/** A quarter of a second early, as MacShell and Apple Music. */
export const currentLine = (lines: Line[], position: number) => lines.findLastIndex(l => l.t <= position + 0.25);

const known = new Map<string, Lyrics>();
const LOADING: Lyrics = { status: "loading", lines: [] };

export function useLyrics(title: string, artist: string, on: boolean): Lyrics {
  const key = JSON.stringify([artist, title]);
  const [found, setFound] = useState<{ key: string; lyrics: Lyrics }>();
  useEffect(() => {
    if (!on || !title || known.has(key)) return;
    let cancelled = false;
    // Skipping through tracks looks only for the one that stays.
    const timer = window.setTimeout(() => invoke<string | null>("own_lyrics", { title, artist }).catch(() => null).then(own => {
      if (cancelled) return;
      const lyrics: Lyrics = own ? ownLyrics(own) : { status: "none", lines: [] };
      // Only what was found stays: a file may get its lyrics later.
      if (own) known.set(key, lyrics);
      setFound({ key, lyrics });
    }), 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key, on]);
  return known.get(key) ?? (found?.key === key ? found.lyrics : LOADING);
}
