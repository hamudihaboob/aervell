// The dock's text colour from how bright its glass really is (the shader's maths, see glass.ts).

export type Rgb = [number, number, number];

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lumOf = ([r, g, b]: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** White lift shared by all glass surfaces and the dock ink model. */
export const GLASS_LIFT = 0.02;

/** The pill's brightness (0-1) over a backdrop of brightness `backdrop`: the shader's veil and lift (glass.ts). */
export function glassLuma(backdrop: number, tint: number, tintRgb: Rgb): number {
  const veil = Math.min(0.9, 0.231 * (0.78 + 0.5 * smooth(0.3, 0.8, backdrop)) + 0.26 * tint);
  const l = backdrop * (1 - veil) + lumOf(tintRgb) * veil;
  const lift = GLASS_LIFT + 0.2 * tint;
  return l * (1 - lift) + lift;
}

/** Dark text on bright glass; the gap between 0.5 and 0.6 keeps it from flickering as windows move behind. */
export const darkInk = (luma: number, wasDark: boolean) => luma > (wasDark ? 0.5 : 0.6);
