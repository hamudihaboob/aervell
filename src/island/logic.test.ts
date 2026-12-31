import { expect, it } from "vitest";
import { batteryNews, bytesLabel, cornersOf, coverHue, GAP, openScale, pullOf, scaleFor, IDLE, left, load, pause, SIZE, sizeOf, start, timeLabel, viewOf, WINDOW } from "./logic";

const MIN = 60_000;

it("counts a timer down, holds it while paused and goes on from there", () => {
  let t = start({ ...IDLE, length: 5 * MIN }, 1000);
  expect(left(t, 1000 + MIN)).toBe(4 * MIN);
  t = pause(t, 1000 + MIN);
  expect(left(t, 1000 + 9 * MIN)).toBe(4 * MIN);
  t = start(t, 1000 + 9 * MIN);
  expect(left(t, 1000 + 12 * MIN)).toBe(MIN);
  expect(left(t, 1000 + 99 * MIN)).toBe(0);
});

it("shows whole seconds, never 0:00 before the end", () => {
  expect(timeLabel(5 * MIN)).toBe("5:00");
  expect(timeLabel(400)).toBe("0:01");
  expect(timeLabel(61 * MIN + 5000)).toBe("1:01:05");
});

it("keeps a running timer over a restart and drops one that ended long ago", () => {
  const t = start({ ...IDLE, length: 5 * MIN }, 0);
  expect(load(JSON.stringify(t), MIN)).toEqual(t);
  expect(load(JSON.stringify(t), 5 * MIN + 30_000)).toEqual(t);
  expect(load(JSON.stringify(t), 60 * MIN)).toEqual({ ...IDLE, length: 5 * MIN });
  for (const bad of [null, "", "{", '{"length":"x"}', '{"length":-1,"end":null,"left":0}']) expect(load(bad, 0)).toEqual(IDLE);
});

it("puts the timer's end first, then what the person opened, then a notice", () => {
  const all = { open: "timer", notice: "volume", music: true, timer: true } as const;
  expect(viewOf({ ...all, notice: "done" })).toBe("done");
  expect(viewOf(all)).toBe("open-timer");
  expect(viewOf({ ...all, open: null })).toBe("volume");
  expect(viewOf({ ...all, open: null, notice: null })).toBe("both");
  const none = { open: null, notice: null, music: false, timer: false };
  expect(viewOf(none)).toBe("rest");
  // A download and an appointment wait behind music and a timer.
  expect(viewOf({ ...none, download: true, event: true })).toBe("download");
  expect(viewOf({ ...none, event: true })).toBe("event");
  expect(viewOf({ ...none, music: true, download: true })).toBe("music");
  expect(viewOf({ ...none, music: true, download: true, notice: "saved" })).toBe("saved");
});

it("writes sizes as Windows does", () => {
  expect([0, 900, 5000, 1.5 * 1024 ** 2, 212 * 1024 ** 2, 1010 * 1024 ** 2, 3.2 * 1024 ** 3].map(bytesLabel)).toEqual(["0 KB", "1 KB", "5 KB", "1.5 MB", "212 MB", "1.0 GB", "3.2 GB"]);
});

it("reports the charger and a low battery once, not every percent", () => {
  expect(batteryNews([80, false], [80, true])).toBe(true);
  expect(batteryNews([80, true], [80, false])).toBe(true);
  expect(batteryNews([21, false], [20, false])).toBe(true);
  expect(batteryNews([20, false], [19, false])).toBe(false);
  expect(batteryNews([12, false], [9, false])).toBe(true);
  expect(batteryNews([19, true], [20, true])).toBe(false);
});

it("floats clear of the edge as an island and hangs from it as a notch", () => {
  expect(sizeOf("music", false, true)).toEqual([230, 37]);
  expect(sizeOf("music", false, false)).toEqual([176, 24]);
  expect(cornersOf(166, 0)).toEqual({ top: 0, bottom: 24, wide: 1, bend: 1.17 });
});

it("has the long buttons' ends as a pill, the widgets' corners as a panel, and no jump between them", () => {
  expect(cornersOf(28, 1)).toEqual({ top: 14, bottom: 14, wide: 1.2, bend: 1.17 });
  expect(cornersOf(160, 1)).toMatchObject({ top: 61, bottom: 61, wide: 1, bend: expect.closeTo(1.55) });
  for (let h = 20; h < 200; h++) {
    const a = cornersOf(h, 1), b = cornersOf(h + 1, 1);
    expect(Math.abs(b.top - a.top)).toBeLessThanOrEqual(.5);
    expect(Math.abs(b.bend - a.bend)).toBeLessThan(.02);
  }
});

it("scales an island to the screen and leaves the notch alone", () => {
  expect([720, 1080, 1440, 2160].map(scaleFor)).toEqual([.65, .75, .85, .85]);
  expect(sizeOf("music", false, true, .75)).toEqual([172, 28]);
  expect(sizeOf("open-music", false, true, openScale(.75))).toEqual([316, 158]);
  expect(sizeOf("music", false, false, .9)).toEqual([176, 24]);
});

it("keeps every state inside the window, on whole pixels", () => {
  for (const floats of [false, true]) for (const view of Object.keys(SIZE) as (keyof typeof SIZE)[]) {
    const [w, height] = sizeOf(view, true, floats), h = height + (floats ? GAP : 0);
    expect(w % 2, view).toBe(0);
    expect(w, view).toBeLessThanOrEqual(WINDOW[0] - 20);
    expect(h, view).toBeLessThanOrEqual(WINDOW[1] - 20);
  }
});

it("takes the bars' colour from the cover, and none from a grey or dark one", () => {
  const cover = (...px: number[][]) => px.flatMap(p => [...p, 255]);
  expect(coverHue(cover([200, 20, 20], [210, 30, 25], [240, 240, 240]))?.h).toBeLessThan(5);
  // Red and blue do not turn into purple.
  expect(coverHue(cover([20, 40, 220], [20, 40, 220], [220, 30, 30]))?.h).toBeCloseTo(234, -1);
  expect(coverHue(cover([90, 90, 90], [200, 201, 200], [0, 0, 0]))).toBeNull();
  expect(coverHue(cover([12, 4, 4], [8, 8, 14], [3, 3, 3]))).toBeNull();
});

it("follows a grab less and less, and never leaves the screen's edge", () => {
  const [near] = pullOf(6, 0), [far] = pullOf(400, 0);
  expect(near).toBeGreaterThan(2);
  expect(far).toBeGreaterThan(near);
  expect(far).toBeLessThan(12);
  expect(pullOf(-400, 0)[0]).toBeCloseTo(-far);
  // Under the pointer and pressed it is half a pixel from the edge.
  expect(pullOf(0, -400)[1]).toBeGreaterThan(-.5);
  expect(pullOf(0, 0)).toEqual([0, 0]);
});

it("keeps the shelf reachable without displacing music, timers or notifications", () => {
  const state = { music: false, timer: false, notice: null, open: null, shelf: true } as const;
  expect(viewOf(state)).toBe("shelf");
  expect(viewOf({ ...state, music: true })).toBe("music");
  expect(viewOf({ ...state, timer: true })).toBe("timer");
  expect(viewOf({ ...state, notice: "note" })).toBe("note");
  expect(viewOf({ ...state, open: "shelf", music: true })).toBe("open-shelf");
  expect(viewOf({ ...state, open: "shelf", notice: "done" })).toBe("done");
});
