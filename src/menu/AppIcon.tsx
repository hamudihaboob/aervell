import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { iconUrl } from "../icon";

const px = (size: number) => Math.ceil(Math.max(32, size) * devicePixelRatio);
// Retain the grid and search thumbnails, never the original shell pixels after rendering.
type Thumbnail = Promise<string | undefined>;
const apps = new Map<string, Map<number, Thumbnail>>();
const files = new Map<string, Thumbnail>();
const pending = new Map<string, Promise<ArrayBuffer>>();

function draw(path: string, width: number) {
  let pixels = pending.get(path);
  if (!pixels) {
    pixels = invoke<ArrayBuffer>("icon", { path }).finally(() => pending.delete(path));
    pending.set(path, pixels);
  }
  return pixels.then(b => iconUrl(b, width)).catch(() => undefined);
}

function load(path: string, size: number) {
  const width = px(size);
  const app = apps.get(path);
  if (app) {
    if (!app.has(width)) app.set(width, draw(path, width));
    return app.get(width)!;
  }
  const key = `${width}:${path}`;
  if (!files.has(key)) {
    if (files.size >= 128) files.delete(files.keys().next().value!);
    files.set(key, draw(path, width));
  }
  return files.get(key)!;
}

/** Draw icons ahead of time, one at a time so the shell's main thread stays free between them. */
export async function preloadIcons(paths: string[], sizes: number[]) {
  const current = new Set(paths);
  for (const path of apps.keys()) if (!current.has(path)) apps.delete(path);
  for (const path of current) if (!apps.has(path)) apps.set(path, new Map());
  for (const path of current) await Promise.all(sizes.map(size => load(path, size)));
}

/** The shell's icon for an app, file or folder (cached per path), with a plain glyph while it loads. */
export function AppIcon({ path, fallback = "app-window", size = 20 }: { path: string; fallback?: string; size?: number }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let live = true;
    load(path, size).then((s) => live && setSrc(s));
    return () => { live = false; };
  }, [path, size]);
  return <span className="tile-icon">{src ? <img src={src} alt="" width={size} height={size} /> : <Icon name={fallback} size={size - 2} />}</span>;
}
