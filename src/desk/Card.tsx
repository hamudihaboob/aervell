// The card MacShell's extra widgets are drawn on (CardWidget.qml, MIT, (c) 2026 Rickky): each size has a design
// box (Small 158 x 158, Medium 338 x 158, Large 358 x 354) drawn at 168 / 358 wide inside the grid footprint, and
// its contents sit 16 x 14 in, laid out in design pixels and scaled as one.
import { useEffect, useState, type ReactNode } from "react";
import { refresh, subscribe } from "./poll";
import { DIMS, type Size } from "./layout";

export const DESIGN: Record<Size, [number, number]> = { small: [158, 158], medium: [338, 158], large: [358, 354] };
const BOX: Record<Size, [number, number]> = { small: [168, 168], medium: [358, 168], large: [358, 354] };

export type CardProps = { size: Size; width: number; height: number };

/** `bleed`: a picture that fills the whole widget face rather than MacShell's card box inside it. `under`: drawn at the
 *  card's real size, outside the scaled design box, so a picture is resampled once, at full quality. */
export function Card({ size, width, height, pad = true, bleed = false, className = "", under, children }: CardProps & { pad?: boolean; bleed?: boolean; className?: string; under?: ReactNode; children: ReactNode }) {
  const k = Math.min(width / DIMS[size][0], height / DIMS[size][1]);
  const bw = bleed ? width : BOX[size][0] * k, bh = bleed ? height : BOX[size][1] * k, s = BOX[size][0] * k / DESIGN[size][0];
  const [dw, dh] = bleed ? [bw / s, bh / s] : DESIGN[size], [ix, iy] = pad ? [16, 14] : [0, 0];
  return <div className={`card ${size} ${className}`} style={{ left: (width - bw) / 2, top: (height - bh) / 2, width: bw, height: bh }}>
    {under}
    <div className="card-body" style={{ width: dw - 2 * ix, height: dh - 2 * iy, transform: `translate(${ix * s}px, ${iy * s}px) scale(${s})` }}>
      {children}
    </div>
  </div>;
}

/** Equal source keys share one timer and one in-flight request per webview. */
export function usePoll<T>(key: string, load: (signal: AbortSignal) => Promise<T>, ms: number, initial: T): [T, () => void] {
  const [result, setResult] = useState<{key: string; value: T}>();
  useEffect(() => {
    const sub = subscribe(key, load, ms, value => setResult(old =>
      old?.key === key && Object.is(old.value, value) ? old : { key, value }));
    return sub;
    // The source key includes every parameter used by load.
  }, [key, ms]);
  return [result?.key === key ? result.value : initial, () => refresh(key)];
}
