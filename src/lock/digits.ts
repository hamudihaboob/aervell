// The lock screen's digits, drawn by us: lines of one width whose straight parts grow, after the iPhone's tall clock.
// Ends are flat with slightly rounded corners. Corners are made of overlapping strokes, so they stay square.
// clockGlass.ts draws them, as glass or white.
export type Point = readonly [number, number];
/** An open or closed line. `inside`: its start or end lies in another stroke and needs no rounding. `floor`: its start is cut off level there. */
export type Stroke = { points: Point[]; closed?: boolean; inside?: [start?: boolean, end?: boolean]; floor?: number };

/** Heights in layout units: in the line with the date, with open lyrics, with the room to itself. */
export const SMALL = 150, MIDDLE = 200, TALL = 550;
/** Outer digit width, the space between digits, and the rounding of a flat end. */
const WIDE = 108, GAP = 20;
export const ROUND = 4;
/** Taller digits have slightly wider lines; the small ones beside the date are bold. */
export const lineWidth = (height: number) => 25 + 4.5 * (height - SMALL) / (TALL - SMALL) + 9 * Math.max(0, (MIDDLE - height) / (MIDDLE - SMALL));
export const dotWidth = (height: number) => 1.18 * lineWidth(height);

const STEPS = 10;
/** A quarter of a slightly squared ellipse round `c`, from angle `from` to `to` in quarters (0 right, 1 down, 2 left, 3 up). */
function bend(cx: number, cy: number, rx: number, ry: number, from: number, to: number): Point[] {
  const flat = (v: number) => Math.sign(v) * Math.abs(v) ** (2 / 2.25);
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const a = (from + (to - from) * i / STEPS) * Math.PI / 2;
    return [cx + rx * flat(Math.cos(a)), cy + ry * flat(Math.sin(a))] as const;
  });
}
function curve(a: Point, b: Point, c: Point, d: Point): Point[] {
  return Array.from({ length: 2 * STEPS + 1 }, (_, i) => {
    const t = i / (2 * STEPS), s = 1 - t, at = (k: 0 | 1) => s ** 3 * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t ** 3 * d[k];
    return [at(0), at(1)] as const;
  });
}

/** The strokes of one digit, `height` tall and WIDE wide, from 0,0. The same number of points at every height. */
export function strokes(n: string, height: number): Stroke[] {
  const s = lineWidth(height), o = s / 2, l = o, r = WIDE - o, t = o, b = height - o, w = r - l, cx = WIDE / 2, rx = w / 2, full = rx * 1.12;
  const ring = (top: number, bottom: number, inset = 0): Stroke => {
    const x = rx - inset, y = Math.min(full, (bottom - top) / 2);
    return { closed: true, points: [...bend(cx, top + y, x, y, 2, 3), ...bend(cx, top + y, x, y, 3, 4), ...bend(cx, bottom - y, x, y, 0, 1), ...bend(cx, bottom - y, x, y, 1, 2)] };
  };
  const bar = (y: number, from = 0, to = WIDE): Stroke => ({ points: [[from, y], [to, y]] });
  switch (n) {
    case "0": return [ring(t, b)];
    case "1": {
      const x = WIDE * .56, flag: Point = [x - o, ROUND], dx = -.8, dy = .6, long = WIDE * .5;
      const from: Point = [flag[0] + dy * o, flag[1] - dx * o];
      return [{ points: [[x, 0], [x, height]] }, { points: [from, [from[0] + dx * long, from[1] + dy * long]], inside: [true] }];
    }
    case "2": {
      const stub = height * .295, y = Math.min(full, stub - t);
      return [{ points: [[l, stub], ...bend(cx, t + y, rx, y, 2, 3), ...bend(cx, t + y, rx, y, 3, 4),
        ...curve([r, t + y], [r, t + y + (b - t - y) * .32], [l + w * .4, t + (b - t) * .66], [l, b])], inside: [false, true] }, bar(b)];
    }
    case "3": {
      const m = height * .48, stub = height * .27, y = Math.min(full, stub - t, (m - t) / 2), z = Math.min(full, stub - t, (b - m) / 2), x = rx - 2;
      return [{ points: [[l + 2, stub], ...bend(cx, t + y, x, y, 2, 3), ...bend(cx, t + y, x, y, 3, 4), ...bend(cx, m - y, x, y, 0, 1), [WIDE * .34, m]] },
        { points: [[WIDE * .34, m], ...bend(cx, m + z, rx, z, 3, 4), ...bend(cx, b - z, rx, z, 0, 1), ...bend(cx, b - z, rx, z, 1, 2), [l, height - stub]] }];
    }
    case "4": {
      const x = WIDE * .74, y = height * .74, end: Point = [l, y];
      // Its upper edge starts under the stem's rounded corner and stays inside the stem.
      const dx = end[0] - x, dy = end[1], long = Math.hypot(dx, dy), nx = -dy / long, ny = dx / long;
      return [{ points: [[x, 0], [x, height]] }, { points: [[x - o - nx * o, ROUND - ny * o], end], inside: [true, true] }, bar(y)];
    }
    case "5": {
      const top = height * .36 + o, stem = height * .57, y = Math.min(full, (b - top) / 2), z = Math.min(full, (b - top) / 2, height * .295 - o);
      return [bar(t, 0, WIDE - 4), { points: [[l, 0], [l, stem]] },
        { points: [...bend(cx, top + y, rx, y, 2, 3), ...bend(cx, top + y, rx, y, 3, 4), ...bend(cx, b - z, rx, z, 0, 1), ...bend(cx, b - z, rx, z, 1, 2), [l, height * .705]], inside: [true], floor: stem }];
    }
    case "6": {
      const top = height * .37 + o, stub = height * .27, y = Math.min(full, stub - t), z = Math.min(full, (b - top) / 2);
      return [{ points: [[r, stub], ...bend(cx, t + y, rx, y, 4, 3), ...bend(cx, t + y, rx, y, 3, 2), ...bend(cx, b - z, rx, z, 2, 1), ...bend(cx, b - z, rx, z, 1, 0),
        ...bend(cx, top + z, rx, z, 4, 3), ...bend(cx, top + z, rx, z, 3, 2)], inside: [false, true] }];
    }
    case "7": return [bar(t), { points: curve([r, t], [r, height * .34], [WIDE * .4, height * .62], [WIDE * .36, height]), inside: [true] }];
    case "8": { const m = height * .48; return [ring(t, m, 3), ring(m, b)]; }
    default: return strokes("6", height).map(k => ({ ...k, points: k.points.map(([x, y]) => [WIDE - x, height - y] as const) }));
  }
}

/** Only plain digits can be drawn; other scripts stay text. */
export const drawable = (text: string) => /^\d{1,2}:\d{2}$/.test(text);

/** Where each character stands, and how wide the time is. */
export function layout(text: string, height: number) {
  const dot = dotWidth(height), digits: { n: string; x: number }[] = [];
  let x = 0, colon = 0;
  for (const n of text) {
    if (n === ":") { colon = x + dot / 2; x += dot + GAP; continue; }
    // A 1 fills only part of its place.
    const [left, wide] = n === "1" ? [WIDE * .12, WIDE * .6] : [0, WIDE];
    digits.push({ n, x: x - left });
    x += wide + GAP;
  }
  return { digits, colon, dots: [height * .29, height * .71], dot, width: x - GAP };
}

/** A line's first point, and its outward direction there. */
function tip(points: Point[]): { at: Point; out: Point } {
  const [a] = points, b = points.find(p => Math.hypot(p[0] - a[0], p[1] - a[1]) > .01)!, long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { at: a, out: [(a[0] - b[0]) / long, (a[1] - b[1]) / long] };
}

/** Numbers per piece: its two points; the flat end it is near (point, outward direction; 2 long when inside another line); its stroke. */
export const PIECE = 12;
/** The digit as short straight pieces for the shader. */
export function pieces(n: string, height: number): number[] {
  const width = lineWidth(height), out: number[] = [];
  strokes(n, height).forEach(({ points, closed, inside, floor }, stroke) => {
    let line = closed ? [...points, points[0]] : points;
    // A straight line has both its ends in one piece: halve it.
    if (line.length === 2) line = [line[0], [(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2], line[1]];
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const long = at[at.length - 1], start = tip(line), end = tip([...line].reverse());
    for (let i = 1; i < line.length; i++) {
      if (at[i] - at[i - 1] < .01) continue;
      const first = at[i - 1] < (floor ? 2.5 * width : width) && at[i - 1] + at[i] < long, last = !first && long - at[i] < width;
      let cap = [0, 0, 0, 0];
      if (!closed && first && floor) cap = [0, floor, 0, 1];
      else if (!closed && (first || last)) {
        const { at: p, out: d } = first ? start : end, size = inside?.[first ? 0 : 1] ? 2 : 1;
        cap = [...p, d[0] * size, d[1] * size];
      }
      out.push(...line[i - 1], ...line[i], ...cap, stroke, 0, 0, 0);
    }
  });
  return out;
}
