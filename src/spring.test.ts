import { expect, it } from "vitest";
import { BALANCED, solve, type State } from "./spring";

it("matches the approved Balanced peak and preserves initial velocity", () => {
  expect(BALANCED).toEqual({ response: .28, ratio: .85 });
  const peak = .28 / (2 * Math.sqrt(1 - .85 ** 2));
  const { x, v } = solve({x:0,v:0}, 1, peak, BALANCED);
  expect(x).toBeCloseTo(1.0062876037849583, 12);
  expect(v).toBeCloseTo(0, 12);
  const mid = solve({ x:0, v:0 }, 1, .12, BALANCED);
  expect(solve(mid, 0, 0, BALANCED)).toEqual(mid);
  expect(solve(mid, 0, .001, BALANCED).x).toBeGreaterThan(mid.x);
});

it("agrees with an independent Runge-Kutta integration across the tuning range", () => {
  for (const ratio of [.55, .7, .85, .999999999, 1, 1.000000001, 1.15, 1.35]) {
    for (const response of [.2, .28, .5, .8]) {
      const w = 2*Math.PI/response, h=.0001;
      const f = ({x,v}: State) => ({x:v, v:-w*w*(x-1)-2*ratio*w*v});
      const add = (s: State, k: State, dt: number) => ({x:s.x+dt*k.x, v:s.v+dt*k.v});
      const initial = {x:-.15,v:1.3};
      let s = initial;
      for (let i=0;i<10000;i++) {
        if (i%100===0) {
          const exact = solve(initial,1,i*h,{response,ratio});
          expect(exact.x).toBeCloseTo(s.x,8);
          expect(exact.v).toBeCloseTo(s.v,8);
        }
        const a=f(s), b=f(add(s,a,h/2)), c=f(add(s,b,h/2)), d=f(add(s,c,h));
        s=add(s,{x:a.x+2*b.x+2*c.x+d.x,v:a.v+2*b.v+2*c.v+d.v},h/6);
      }
    }
  }
});

it("reaches the same state through a reversal at every display refresh rate", () => {
  for (const ratio of [.7,.85,1,1.35]) {
    const spring = { response:BALANCED.response, ratio };
    const start = solve({x:0,v:0},1,.12,spring);
    const expected = solve(start,0,1,spring);
    for (const hz of [60,90,120,144,240]) {
      let state = start;
      for (let i=0;i<hz;i++) state=solve(state,0,1/hz,spring);
      expect(state.x).toBeCloseTo(expected.x,12);
      expect(state.v).toBeCloseTo(expected.v,12);
    }
  }
});
