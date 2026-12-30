/** Behind a maximized or fullscreen app nobody sees this layer, but its motion was still drawn: one long title that
 *  scrolled there cost about 20 % of a core on each screen. Paused, it goes on from the same place afterwards. */
export function cover(on: boolean) {
  document.documentElement.toggleAttribute("data-covered", on);
  hold(on, document.getAnimations());
}

export function hold(on: boolean, moving: Pick<Animation, "playState" | "pause" | "play">[]) {
  for (const a of moving) {
    if (on && a.playState === "running") a.pause();
    // Not the finished ones that still hold their last value: play() would start them again.
    else if (!on && a.playState === "paused") a.play();
  }
}

export const covered = () => document.documentElement.hasAttribute("data-covered");

/** Preserve the 34 px/s pace without redrawing at the monitor's full refresh rate. */
export function scrollTiming(shift: number) {
  const seconds = shift / 34;
  return { duration: seconds * 1000, easing: `steps(${Math.max(1, Math.floor(seconds * 60))})` };
}
