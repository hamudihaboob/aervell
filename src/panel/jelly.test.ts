import { expect, test, vi } from "vitest";
import { playPop, cssMs, jelly, jellyEnd, smooth, SMOOTH_MS } from "./jelly";

const END = jellyEnd(0.5);

test("starts folded and ends exactly open", () => {
  expect(jelly(0)).toEqual([0, 0]);
  expect(jelly(END)).toEqual([1, 1]);
  expect(jelly(END * 3)).toEqual([1, 1]);
});

test("stretches away from the dock first: the lead axis is past open while the other still grows", () => {
  const [lead, lag] = jelly(160);
  expect(lead).toBeGreaterThan(1.04);
  expect(lead).toBeLessThan(1.06);
  expect(lag).toBeLessThan(1);
});

test("then squashes: the lagging axis swings past while the lead settles back", () => {
  const [lead, lag] = jelly(220);
  expect(lag).toBeGreaterThan(1.04);
  expect(lag).toBeGreaterThan(lead);
});

test("settles with no visible snap at the end, at any wobble", () => {
  for (const w of [0, 0.25, 0.5, 1]) {
    const [lead, lag] = jelly(jellyEnd(w) - 1, w);
    expect(Math.abs(1 - lead)).toBeLessThan(0.003);
    expect(Math.abs(1 - lag)).toBeLessThan(0.003);
  }
});

test("wobble sets the overshoot: none at 0, about 5 % at the default, about 10 % at full", () => {
  const peak = (w: number) => Math.max(...Array.from({ length: 700 }, (_, t) => jelly(t, w)[0]));
  expect(peak(0)).toBeLessThan(1.002);
  expect(peak(0.5)).toBeCloseTo(1.05, 2);
  expect(peak(1)).toBeCloseTo(1.1, 2);
  expect(jellyEnd(1)).toBeGreaterThan(jellyEnd(0.5));
});

test("smooth grows evenly to open with no overshoot", () => {
  expect(smooth(0)).toBe(0);
  expect(smooth(SMOOTH_MS)).toBe(1);
  let prev = 0;
  for (let t = 10; t <= SMOOTH_MS; t += 10) {
    const p = smooth(t);
    expect(p).toBeGreaterThanOrEqual(prev);
    expect(p).toBeLessThanOrEqual(1);
    prev = p;
  }
});

test("css times read in ms whatever the unit (the build minifies 260ms to .26s)", () => {
  expect(cssMs(".26s")).toBeCloseTo(260);
  expect(cssMs(" 340ms")).toBe(340);
  expect(cssMs("")).toBe(0);
});
test("Solid retains jelly unless the person disables motion", () => {
  const root = { dataset: { pop: "Jelly" }, style: { getPropertyValue: () => "" }, classList: { contains: () => true } };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    const el = {style:{transform:"",transitionProperty:""}} as HTMLElement;
    vi.stubGlobal("getComputedStyle", () => root.style);
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const cancel = playPop(el, true, false);
    expect(el.style.transform).toBe("scale(0.4, 0.4)");
    cancel();
    root.dataset.pop = "Off";
    playPop(el, true, false);
    expect(el.style.transform).toBe("");
  } finally { vi.unstubAllGlobals(); }
});

test("Balanced reverses without a position jump or velocity reset, then stops scheduling", () => {
  const values = new Map<string,string>();
  const root = { dataset:{pop:"Balanced"}, style:{getPropertyValue:(k:string)=>values.get(k)??""} };
  const el = {style:{transform:"",transitionProperty:""}} as HTMLElement;
  let now=0;
  const frames = new Map<number, FrameRequestCallback>();
  let id=0;
  const tick = (t:number) => {
    now=t;
    const queue=[...frames.values()]; frames.clear();
    queue.forEach(fn=>fn(now));
  };
  vi.stubGlobal("document",{documentElement:root});
  vi.stubGlobal("matchMedia",()=>({matches:false}));
  vi.stubGlobal("getComputedStyle",()=>root.style);
  vi.stubGlobal("performance",{now:()=>now});
  vi.stubGlobal("requestAnimationFrame",(fn:FrameRequestCallback)=>{frames.set(++id,fn); return id;});
  vi.stubGlobal("cancelAnimationFrame",(i:number)=>frames.delete(i));
  const scale=()=>parseFloat(el.style.transform.slice(6));
  try {
    const cancel=playPop(el,true,false);
    expect(scale()).toBeCloseTo(.94);
    tick(100);
    expect(scale()).toBeCloseTo(.9833225813372614, 10);
    tick(120);
    const mid=scale();
    cancel();
    const close=playPop(el,false,false);
    expect(scale()).toBeCloseTo(mid,10);
    tick(121);
    expect(scale()).toBeGreaterThan(mid);
    tick(180);
    const folding=scale();
    close();
    playPop(el,true,false);
    expect(scale()).toBeCloseTo(folding,10);
    tick(2000);
    expect(frames.size).toBe(0);
    expect(el.style.transform).toBe("");
    vi.stubGlobal("matchMedia",()=>({matches:true}));
    playPop(el,true,false);
    expect(frames.size).toBe(0);
  } finally {vi.unstubAllGlobals();}
});
