import { invoke } from "@tauri-apps/api/core";

export type Fit = "fill" | "fit" | "stretch" | "center" | "tile" | "span";

/** This screen's place in the whole desktop, in screens: its left and top edge, then the desktop's width and height. */
export type Part = [x: number, y: number, w: number, h: number];

/** Where Windows draws a bw x bh picture on a sw x sh screen. "span" lays one picture across every screen. */
export function fitRect(fit: Fit, bw: number, bh: number, sw: number, sh: number, part: Part = [0, 0, 1, 1]): { x: number; y: number; w: number; h: number } {
  if (fit === "span") {
    const all = fitRect("fill", bw, bh, part[2] * sw, part[3] * sh);
    return { ...all, x: all.x - Math.round(part[0] * sw), y: all.y - Math.round(part[1] * sh) };
  }
  if (fit === "stretch") return { x: 0, y: 0, w: sw, h: sh };
  const scale = fit === "center" || fit === "tile" ? 1 : fit === "fit" ? Math.min(sw / bw, sh / bh) : Math.max(sw / bw, sh / bh);
  const w = Math.round(bw * scale), h = Math.round(bh * scale);
  return { x: Math.round((sw - w) / 2), y: Math.round((sh - h) / 2), w, h };
}

/** desk_wallpaper's reply: fit name length, fit name (after "span" also this screen's part), then the picture file. */
export function parse(buffer: ArrayBuffer) {
  const all = new Uint8Array(buffer), n = all[0] ?? 0;
  const [fit, ...part] = new TextDecoder().decode(all.subarray(1, 1 + n)).split(" ");
  return { fit: fit as Fit, part: part.length === 4 ? part.map(Number) as Part : undefined, image: all.subarray(1 + n) };
}

/** Fills what a captured frame lacks (alpha 0: an app window was there) from `under`, the wallpaper at the same size.
 *  Returns whether anything is still missing. */
export function fillHoles(px: Uint8Array, under?: Uint8Array | null) {
  const to = new Uint32Array(px.buffer, px.byteOffset, px.length >> 2);
  const from = under?.length === px.length ? new Uint32Array(under.buffer, under.byteOffset, to.length) : null;
  let missing = false;
  for (let i = 0; i < to.length; i++) if (to[i] >>> 24 === 0) { if (from) to[i] = from[i]; else missing = true; }
  return missing;
}

/** Calls `again` a few times in the first minute. After a PC start this page can load before Wallpaper Engine has drawn
 *  anything, and nothing tells when it has. */
export function whileStarting(again: () => void) {
  const timers = [1, 2, 4, 8, 16, 32, 64].map(s => setTimeout(again, s * 1000));
  return () => timers.forEach(clearTimeout);
}

/** This screen's wallpaper as BGRA rows (top row first, like the dock's captured strip) at w x h device pixels; null for a plain colour. */
export async function wallpaperPixels(w: number, h: number): Promise<Uint8Array | null> {
  const { fit, part, image } = parse(await invoke<ArrayBuffer>("desk_wallpaper"));
  if (!image.length || !w || !h) return null;
  const bitmap = await createImageBitmap(new Blob([image.slice()]));
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext("2d")!;
  if (fit === "tile") {
    ctx.fillStyle = ctx.createPattern(bitmap, "repeat")!;
    ctx.fillRect(0, 0, w, h);
  } else {
    const r = fitRect(fit, bitmap.width, bitmap.height, w, h, part);
    ctx.drawImage(bitmap, r.x, r.y, r.w, r.h);
  }
  bitmap.close();
  const px = ctx.getImageData(0, 0, w, h).data;
  for (let i = 0; i < px.length; i += 4) { const r = px[i]; px[i] = px[i + 2]; px[i + 2] = r; }
  return new Uint8Array(px.buffer);
}
