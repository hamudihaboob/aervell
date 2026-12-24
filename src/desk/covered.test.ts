import { expect, it } from "vitest";
import { hold } from "./covered";

it("pauses what moves and restarts only what it paused", () => {
  const at = (playState: AnimationPlayState) => ({ playState, pause() { this.playState = "paused"; }, play() { this.playState = "running"; } });
  const all = [at("running"), at("finished")];
  hold(true, all);
  expect(all.map(a => a.playState)).toEqual(["paused", "finished"]);
  hold(false, all);
  expect(all.map(a => a.playState)).toEqual(["running", "finished"]);
});
