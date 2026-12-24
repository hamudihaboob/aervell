export const iconPixels = (base: number, zoom: number, dpi: number) => Math.ceil(base * (1 + zoom) * dpi * 2);

/** Plates behind Dock icons are off for now: every icon shows bare. The classification below
 *  stays, so turning this back on restores the adaptive plates. */
export const PLATES = false;

export type IconBox = {
  kind: "own" | "bare" | "pearl" | "dark" | "sky" | "violet" | "tinted" | "windows";
  size: number;
  height?: number;
  left: number;
  top: number;
  hue?: number;
};

// Compare the visible mask with a rounded square so folders and discs don't get treated as tiles.
function measureIcon(px: Uint8ClampedArray, w: number, h: number, coreOnly = false) {
  // The shell Bin has a broad asymmetric shadow. Center its opaque silhouette.
  const MIN_A = coreOnly ? 160 : 0.12 * 255;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  let aSum = 0, lumSum = 0, chromaSum = 0;
  const bins = new Float64Array(24);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const A = px[i + 3];
      if (A < MIN_A) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const r = px[i], g = px[i + 1], b = px[i + 2], a = A / 255;
      aSum += a;
      lumSum += a * (0.2126 * r + 0.7152 * g + 0.0722 * b);
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      if (d < 30) continue;
      let hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      hue *= 60; if (hue < 0) hue += 360;
      const wgt = a * d;
      chromaSum += wgt;
      bins[Math.round(hue / 15) % 24] += wgt;
    }
  }
  if (x1 < 0) return undefined;

  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;

  // Offset of the opaque core's alpha mass from the bounds center; faint shadows and glows don't count.
  // Integer weights times half-pixel offsets sum exactly, so symmetric artwork stays at exactly zero.
  const gx = x0 + bw / 2, gy = y0 + bh / 2;
  let mw = 0, mx = 0, my = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const A = px[(y * w + x) * 4 + 3];
      if (A < 160) continue;
      mw += A; mx += A * (x + .5 - gx); my += A * (y + .5 - gy);
    }
  }

  let own = false;
  if (Math.min(bw, bh) / Math.max(bw, bh) > 0.94) {
    let inter = 0, union = 0;
    for (let y = y0; y <= y1; y++) {
      const ny = ((y - y0 + 0.5) / bh) * 2 - 1, ny4 = ny ** 4;
      for (let x = x0; x <= x1; x++) {
        const nx = ((x - x0 + 0.5) / bw) * 2 - 1;
        const inShape = nx ** 4 + ny4 <= 1;
        const inMask = px[(y * w + x) * 4 + 3] >= 128;
        if (inShape && inMask) inter++;
        if (inShape || inMask) union++;
      }
    }
    own = union > 0 && inter / union > 0.92;
  }

  let hue: number | null = null;
  if (chromaSum / aSum > 32) {
    let best = 0;
    for (let k = 1; k < 24; k++) if (bins[k] > bins[best]) best = k;
    hue = best * 15;
  }

  const longest = Math.max(bw, bh);
  return { x0, y0, bw, bh, own, light: lumSum / aSum, hue, density: aSum / (longest * longest),
    mx: mw ? mx / mw : 0, my: mw ? my / mw : 0 };
}

export function iconBox(px: Uint8ClampedArray, w: number, h: number, path = "", plates = true): IconBox {
  const bin = path.toLowerCase() === "shell:recyclebinfolder";
  const a = measureIcon(px, w, h, bin);
  if (!a) return { kind: "bare", size: 1, left: 0, top: 0 };
  const { x0, y0, bw, bh, own, hue, light, density, mx, my } = a;
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  const side = Math.max(bw, bh);
  let kind: IconBox["kind"];
  let scale: number;
  if (name === "shell:recyclebinfolder") {
    kind = "bare";
    scale = Math.min(1, .92 / Math.sqrt(density));
  } else if (own) {
    kind = "own";
    scale = 1;
  } else if (/^(file explorer|explorer|microsoft\.windows\.explorer)(\.lnk|\.exe)?$/.test(name)) {
    kind = "sky";
    scale = .81;
  } else if (/^firefox(\.lnk|\.exe)?$/.test(name)) {
    kind = "violet";
    scale = .88;
  } else {
    kind = hue !== null ? "tinted" : light > 178 ? "dark" : "pearl";
    scale = Math.max(.74, Math.min(.83, .69 / Math.sqrt(density)));
  }
  // Without plates every icon is bare; logos fill the body by their visible bounds, like the Recycle Bin.
  if (!plates) { kind = "bare"; scale = own ? 1 : Math.min(1, .92 / Math.sqrt(density)); }
  // Center the visible pixels once, independently of transparent margins in the shell bitmap.
  const unit = scale / side;
  // Then move halfway toward the opaque mass, at most 2.5% of the body and never past its edge; tiles stay put.
  const nudge = (m: number, span: number) => {
    const lim = own || bin ? 0 : Math.min(.025, Math.max(0, (1 - span * unit) / 2));
    return Math.max(-lim, Math.min(lim, m * unit / 2));
  };
  return { kind, size: w * unit, height: h * unit, left: .5 - (x0 + bw / 2) * unit - nudge(mx, bw),
    top: .5 - (y0 + bh / 2) * unit - nudge(my, bh), hue: hue ?? undefined };
}

/** An app icon for the Dock: its data URL and how to box it. */
export async function dockIcon(buf: ArrayBuffer, px: number, path: string): Promise<{ src: string; box: IconBox } | undefined> {
  if (buf.byteLength <= 8) return undefined;
  const v = new DataView(buf);
  const w = v.getUint32(0, true), h = v.getUint32(4, true);
  if (!w || !h || w * h > (buf.byteLength - 8) / 4) return undefined;
  const src = await iconUrl(buf, px);
  return src ? { src, box: iconBox(new Uint8ClampedArray(buf, 8, w * h * 4), w, h, path, PLATES) } : undefined;
}

/** An app icon from the `icon` command (u32 width, u32 height, RGBA) as a data URL `px` square, or undefined. */
export async function iconUrl(buf: ArrayBuffer, px: number): Promise<string | undefined> {
  if (buf.byteLength <= 8) return undefined;
  const v = new DataView(buf);
  const w = v.getUint32(0, true), h = v.getUint32(4, true);
  const img = new ImageData(new Uint8ClampedArray(buf, 8, w * h * 4), w, h);
  const bmp = await createImageBitmap(img, { resizeWidth: px, resizeHeight: px, resizeQuality: "high" });
  const c = document.createElement("canvas");
  c.width = c.height = px;
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  return c.toDataURL();
}
