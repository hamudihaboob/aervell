import { expect, it } from "vitest";
import { add, gridOf, move, place, resize, settle, fitSize, keepOverflow, storedWidgets, type Placed } from "./layout";

it("shares the same first-run widgets between Control Center and desktop, respecting empty screens", () => {
  const grid = gridOf(1920, 1080);
  expect(storedWidgets(undefined, grid).map(p => p.kind)).toEqual(["clock", "calendar"]);
  expect(storedWidgets([], grid)).toEqual([]);
  expect(storedWidgets([{ style: "normal" }], grid)[0].style).toBe("dark");
});

const g = gridOf(1920, 1080);
const w = (id: string, size: Placed["size"], col: number, row: number): Placed => ({ id, kind: "clock", size, col, row, style: "glass" });
const fill = (grid = g) => Array.from({ length: grid.rows }, (_, row) =>
  Array.from({ length: grid.cols }, (_, col) => w(`${col},${row}`, "small", col, row))).flat();

it("fits MacShell's grid to the screen and centres the columns", () => {
  expect(g.cols).toBe(9);
  expect(g.rows).toBe(4);
  expect(g.left).toBe(21 + Math.floor((1920 - 42 - (9 * 179 + 8 * 28)) / 2));
  expect(place(w("a", "small", 1, 1), g)).toEqual({ x: g.left + 207, y: 56 + 202, w: 185, h: 185 });
});

it("adds a widget in the first free slot from the top left", () => {
  const list = [w("a", "medium", 0, 0)];
  expect(add(list, "calendar", "small", g)?.slice(-1)[0]).toMatchObject({ kind: "calendar", col: 2, row: 0, style: "glass" });
  expect(add(fill(), "clock", "small", g)).toBeNull();
});

it("moves to the nearest free slot and never overlaps", () => {
  const list = [w("a", "small", 0, 0), w("b", "small", 1, 0)];
  const b = place(list[1], g);
  // Dropped a little right of b: the nearest free slot is beside it, not on it.
  expect(move(list, "a", b.x + 30, b.y, g).find(p => p.id === "a")).toMatchObject({ col: 2, row: 0 });
  const target = place(w("x", "small", 3, 2), g);
  expect(move(list, "a", target.x, target.y, g).find(p => p.id === "a")).toMatchObject({ col: 3, row: 2 });
});

it("maps a dragged corner to 1x1, 2x1 or 2x2", () => {
  expect(fitSize([], w("a", "small", 0, 0), 150, 190, g)).toBe("small");
  expect(fitSize([], w("a", "small", 0, 0), 330, 190, g)).toBe("medium");
  expect(fitSize([], w("a", "small", 0, 0), 330, 380, g)).toBe("large");
  // A single-column drag remains small until the nearest legal footprint changes.
  expect(fitSize([], w("a", "small", 0, 0), 185, 380, g)).toBe("large");
});

it("keeps the top left fixed and uses only available sizes when resizing", () => {
  expect(resize([w("a", "small", 0, 0)], "a", "large", g)[0]).toMatchObject({ size: "large", col: 0, row: 0 });
  const blocked = [w("a", "small", 0, 0), w("b", "small", 1, 0)];
  expect(resize(blocked, "a", "medium", g)).toEqual(blocked);
  expect(fitSize(blocked, blocked[0], 395, 385, g)).toBe("small");
  const below = [w("a", "small", 0, 0), w("b", "small", 0, 1)];
  expect(fitSize(below, below[0], 395, 385, g)).toBe("medium");
  expect(resize(fill(), "0,0", "large", g).find(p => p.id === "0,0")).toMatchObject({ size: "small", col: 0, row: 0 });
});

it("scales the grid and the actual widget footprint together", () => {
  const scaled = gridOf(1920, 1080, 1.5);
  expect(place(w("a", "small", 0, 0), scaled).w).toBe(278);
  expect(scaled.cols).toBeLessThan(g.cols);
  expect(fitSize([], w("a", "small", 0, 0), 278, 278, scaled)).toBe("small");
});

it("keeps off-screen widgets when a visible widget is removed", () => {
  const list = [w("a", "small", 0, 0), w("b", "large", 3, 0)];
  const visible = settle(list, gridOf(300, 400));
  expect(visible).toHaveLength(1);
  expect(keepOverflow(list, visible, [])).toEqual([list[1]]);
});

it("pulls a widget that no longer fits back onto a smaller screen", () => {
  const small = gridOf(1280, 720);
  const out = move([w("a", "small", 8, 3)], "a", 0, 0, small);
  expect(out[0]).toMatchObject({ col: 0, row: 0 });
});

it("settles saved widgets onto the grid without overlaps", () => {
  const small = gridOf(1280, 720);
  const out = settle([w("a", "small", 0, 0), w("b", "large", 0, 0), w("c", "small", 40, 40)], small);
  expect(out.map(p => [p.id, p.col, p.row])).toEqual([["a", 0, 0], ["b", 1, 0], ["c", 5, 1]]);
});
