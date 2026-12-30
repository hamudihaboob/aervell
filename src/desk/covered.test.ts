import { expect, it } from "vitest";
import { hold, scrollTiming } from "./covered";

it("limits scrolling to 60 steps per second without changing the speed", () => {
  expect(scrollTiming(340)).toEqual({ duration: 10000, easing: "steps(600)" });
});

it("pauses what moves and restarts only what it paused", () => {
  const at = (playState: AnimationPlayState) => ({ playState, pause() { this.playState = "paused"; }, play() { this.playState = "running"; } });
  const all = [at("running"), at("finished")];
  hold(true, all);
  expect(all.map(a => a.playState)).toEqual(["paused", "finished"]);
  hold(false, all);
  expect(all.map(a => a.playState)).toEqual(["running", "finished"]);
});
