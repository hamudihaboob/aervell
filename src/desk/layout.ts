// Desktop widget grid. Numbers and placement rules follow MacShell's MacWidgets.qml (MIT, (c) 2026 Rickky,
// github.com/0-ss/MacShell): cell 179, gaps 28 x 23, Small 185 x 185, Medium 395 x 185, Large 375 x 385 (ours 395 wide, so Medium and Large line up).
export type Size = "small" | "medium" | "large";
export type Kind = "clock" | "calendar" | "player" | "weather" | "photos" | "image" | "notes" | "reminders" | "batteries" | "stocks" | "alarms";
export type Style = "glass" | "dark" | "light";
/** `src`: the Image widget's picture file. */
export type Placed = { id: string; kind: Kind; size: Size; col: number; row: number; style: Style; src?: string };

export function storedWidgets(value: unknown, g: Grid): Placed[] {
  if (!Array.isArray(value)) return add(add([], "clock", "small", g) ?? [], "calendar", "small", g) ?? [];
  return value.map((p: Placed) => ["glass", "dark", "light"].includes(p.style) ? p : { ...p, style: "dark" });
}
export type Grid = { scale: number; cols: number; rows: number; left: number; top: number; pitchX: number; pitchY: number };

export const DIMS: Record<Size, [number, number]> = { small: [185, 185], medium: [395, 185], large: [395, 385] };
export const SPANS: Record<Size, [number, number]> = { small: [1, 1], medium: [2, 1], large: [2, 2] };
const CELL = 179, GAP_X = 28, GAP_Y = 23, LEFT = 21, TOP = 56, RIGHT = 21;
// MacShell keeps 24 at the bottom under its Dock; ours floats, so keep the Dock's band free.
export const BOTTOM = 104;

export function gridOf(width: number, height: number, scale = 1): Grid {
  const availW = width - LEFT - RIGHT, availH = height - TOP - BOTTOM;
  const cell = Math.round(CELL * scale), gapX = Math.round(GAP_X * scale), gapY = Math.round(GAP_Y * scale);
  const pitchX = cell + gapX, pitchY = cell + gapY;
  const cols = Math.max(1, Math.floor((availW + gapX) / pitchX));
  const rows = Math.max(1, Math.floor((availH + gapY) / pitchY));
  const spare = Math.max(0, availW - (cols * pitchX - gapX));
  return { scale, cols, rows, left: LEFT + Math.floor(spare / 2), top: TOP, pitchX, pitchY };
}

export const place = (p: Pick<Placed, "size" | "col" | "row">, g: Grid) =>
  ({ x: g.left + p.col * g.pitchX, y: g.top + p.row * g.pitchY, w: Math.round(DIMS[p.size][0] * g.scale), h: Math.round(DIMS[p.size][1] * g.scale) });

function fits(list: Placed[], size: Size, col: number, row: number, g: Grid, skip?: string) {
  const [sw, sh] = SPANS[size];
  if (col < 0 || row < 0 || col + sw > g.cols || row + sh > g.rows) return false;
  return list.every(o => {
    if (o.id === skip) return true;
    const [ow, oh] = SPANS[o.size];
    return col >= o.col + ow || col + sw <= o.col || row >= o.row + oh || row + sh <= o.row;
  });
}

function nearest(list: Placed[], size: Size, x: number, y: number, g: Grid, skip?: string) {
  let best: [number, number] | null = null, bestD = Infinity;
  for (let row = 0; row < g.rows; row++)
    for (let col = 0; col < g.cols; col++) {
      if (!fits(list, size, col, row, g, skip)) continue;
      const p = place({ size, col, row }, g), d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) { best = [col, row]; bestD = d; }
    }
  return best;
}

/** A new widget in the first free slot, rows top down, columns left to right; null when the screen is full. */
export function add(list: Placed[], kind: Kind, size: Size, g: Grid): Placed[] | null {
  for (let row = 0; row < g.rows; row++)
    for (let col = 0; col < g.cols; col++)
      if (fits(list, size, col, row, g))
        return [...list, { id: `${kind}-${Date.now().toString(36)}-${list.length}`, kind, size, col, row, style: "glass" }];
  return null;
}

/** Dropped with its top left corner at (x, y): snaps to the nearest free slot, or stays. */
export function move(list: Placed[], id: string, x: number, y: number, g: Grid): Placed[] {
  const me = list.find(p => p.id === id);
  const to = me && nearest(list, me.size, x, y, g, id);
  return to ? list.map(p => p.id === id ? { ...p, col: to[0], row: to[1] } : p) : list;
}

/** Match MacShell's corner resize: nearest legal footprint at the original anchor. */
export function fitSize(list: Placed[], me: Placed, width: number, height: number, g: Grid): Size {
  const x = (width + GAP_X * g.scale) / g.pitchX;
  const y = (height + GAP_Y * g.scale) / g.pitchY;
  let best = me.size, distance = Infinity;
  for (const size of Object.keys(SPANS) as Size[]) {
    if (!fits(list, size, me.col, me.row, g, me.id)) continue;
    const [cols, rows] = SPANS[size];
    const d = (cols - x) ** 2 + (rows - y) ** 2;
    if (d < distance) { best = size; distance = d; }
  }
  return best;
}

export function resize(list: Placed[], id: string, size: Size, g: Grid): Placed[] {
  const me = list.find(p => p.id === id);
  if (!me || me.size === size || !fits(list, size, me.col, me.row, g, id)) return list;
  return list.map(p => p.id === id ? { ...p, size } : p);
}

/** Hidden widgets still belong to this display when saving a smaller viewport. */
export function keepOverflow(saved: Placed[], visible: Placed[], next: Placed[]) {
  const ids = new Set(visible.map(p => p.id));
  return [...next, ...saved.filter(p => !ids.has(p.id))];
}

/** Reflow saved positions for display, keeping the original list intact. */
export function settle(list: Placed[], g: Grid): Placed[] {
  let out: Placed[] = [];
  for (const p of list) {
    if (fits(out, p.size, p.col, p.row, g)) { out.push(p); continue; }
    const at = nearest(out, p.size, place(p, g).x, place(p, g).y, g);
    if (at) out = [...out, { ...p, col: at[0], row: at[1] }];
  }
  return out;
}
