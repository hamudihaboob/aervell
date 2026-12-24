import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { iconUrl } from "../icon";

const px = (size: number) => Math.ceil(Math.max(32, size) * devicePixelRatio);
// Raw shell pixels per path (one native call for every size), drawn URLs per size and path.
const raw = new Map<string, Promise<ArrayBuffer | undefined>>();
const cache = new Map<string, Promise<string | undefined>>();

function load(path: string, size: number) {
  const key = `${px(size)}:${path}`;
  if (!raw.has(path)) raw.set(path, invoke<ArrayBuffer>("icon", { path }).catch(() => undefined));
  if (!cache.has(key)) cache.set(key, raw.get(path)!.then((b) => (b ? iconUrl(b, px(size)) : undefined)).catch(() => undefined));
  return cache.get(key)!;
}

/** Draw icons ahead of time, one at a time so the shell's main thread stays free between them. */
export async function preloadIcons(paths: string[], sizes: number[]) {
  for (const path of paths) for (const size of sizes) await load(path, size);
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
