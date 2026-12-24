// Windows notifications for the clock panel (src-tauri/src/notes.rs). Needs the app's package identity
// (scripts/identity.ps1); without it `access` is "unpackaged" and the panel offers Windows' own list.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { iconUrl } from "./icon";

export type Note = { id: number; app: string; exe: string | null; name: string; title: string; body: string; time: number; src?: string };
export type Notes = { access: "allowed" | "denied" | "unspecified" | "unpackaged"; items: Note[] };

/** The list is read again this often while the panel is open (ms). */
const POLL_MS = 2000;
let snapshot: Notes | undefined;
let expiry: ReturnType<typeof setTimeout>;
let pending: Promise<Notes> | undefined;

function remember(list: Notes) {
  snapshot = list;
  clearTimeout(expiry);
  expiry = setTimeout(() => { snapshot = undefined; }, POLL_MS);
}

export const recentNotes = () => snapshot;

export function readNotes(): Promise<Notes> {
  if (pending) return pending;
  const request = invoke<Notes>("notes_list").then(list => {
    if (pending !== request) return snapshot ?? readNotes();
    remember(list);
    return list;
  }).finally(() => { if (pending === request) pending = undefined; });
  pending = request;
  return request;
}

/** "now", "5m", "3h", then the date ("Dec 6"). */
export const ago = (time: number, now: number, locale: string): string => {
  const min = Math.floor((now - time) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`;
  return new Date(time).toLocaleDateString(locale, { month: "short", day: "numeric" });
};

/** App pictures by app and size: Windows' logo (PNG) or, for plain Win32 apps, the exe's icon. */
const pictures = new Map<string, Promise<string | undefined>>();
function picture(n: Note, px: number) {
  const key = `${n.app}:${px}`;
  if (!pictures.has(key)) {
    pictures.set(key, invoke<ArrayBuffer>("notes_icon", { app: n.app }).then((b) => {
      if (b.byteLength) return URL.createObjectURL(new Blob([b], { type: "image/png" }));
      return n.exe ? invoke<ArrayBuffer>("icon", { path: n.exe }).then((e) => iconUrl(e, px)) : undefined;
    }).catch(() => undefined));
  }
  return pictures.get(key)!;
}

/** Publish text first. Only request pictures for the portion rendered so far. */
export function useNotes(px: number, limit: number, paused: boolean): [Notes | undefined, (empty?: boolean) => void] {
  const [list, setList] = useState(recentNotes);
  const [icons, setIcons] = useState(new Map<string, string | undefined>());
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (paused) return;
    let live = true;
    let timer: number;
    const read = async () => {
      const result = await readNotes().catch((): Notes => ({ access: "unpackaged", items: [] }));
      if (!live) return;
      setList(result);
      timer = window.setTimeout(read, POLL_MS);
    };
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [paused, tick]);
  useEffect(() => {
    if (!list || paused) return;
    let live = true;
    const visible = list.items.slice(0, limit);
    void Promise.all(visible.map(async i => [i.app, await picture(i, px)] as const))
      .then(entries => { if (live) setIcons(new Map(entries)); });
    return () => { live = false; };
  }, [list, limit, px, paused]);
  const notes = list && { ...list, items: list.items.map(i => ({ ...i, src: icons.get(i.app) })) };
  return [notes, empty => {
    if (empty) setList({ access: "allowed", items: [] });
    setTick(n => n + 1);
  }];
}

export const dismiss = (id?: number) => invoke("notes_dismiss", { id: id ?? null }).then(() => {
  pending = undefined;
  if (id == null) remember({ access: "allowed", items: [] });
  else if (snapshot) remember({ ...snapshot, items: snapshot.items.filter(n => n.id !== id) });
  return true;
}, () => false);
