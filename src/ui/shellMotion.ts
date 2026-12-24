import type { Position } from "../settings-bar";
import { reducedMotion, timing } from "./tokens";

/** Sample once at the start of an interaction, never once per icon. */
export function speed() {
  const root = document.documentElement;
  return root.dataset.pop === "Off" || reducedMotion()
    ? 0 : parseFloat(root.style.getPropertyValue("--speed")) || 1;
}

export function popupExit(kind: "menu" | "controls", factor = speed()) {
  return (kind === "controls" ? timing.close : timing.exit) * factor;
}

/** Exponential approach. Fixed logical centres prevent magnification feeding back into hit testing. */
export function dockScale(current: number, target: number, elapsed: number, leaving: boolean, factor: number) {
  if (!factor) return target;
  const tau = (leaving ? timing.dockOut : timing.dockIn) * factor;
  const next = current + (target - current) * (1 - Math.exp(-elapsed / tau));
  return Math.abs(target - next) < .001 ? target : next;
}

/** Translation goes on the lift wrapper, never the magnified face or the hit target. */
export function bounce(el: Element | null, tile: number, pos: Position) {
  if (!el) return;
  const duration = timing.bounce * speed();
  if (!duration) return;
  const h = tile * .5;
  const up = pos === "Bottom" ? `translateY(${-h}px)` : pos === "Top" ? `translateY(${h}px)` : pos === "Left" ? `translateX(${h}px)` : `translateX(${-h}px)`;
  const style = getComputedStyle(document.documentElement);
  const rise = { easing: style.getPropertyValue("--e-rise").trim() };
  const fall = { easing: style.getPropertyValue("--e-fall").trim() };
  el.animate([
    { transform: "none", ...rise }, { transform: up, offset: .25, ...fall }, { transform: "none", offset: .5, ...rise },
    { transform: up, offset: .75, ...fall }, { transform: "none" },
  ], { duration });
}

export function crossfadeHeading(old: HTMLElement, text: HTMLElement, previous: string) {
  const duration = timing.heading * speed();
  if (!duration) return;
  old.textContent = previous;
  const out = old.animate([{opacity:1},{opacity:0,offset:.55},{opacity:0}], {duration});
  const into = text.animate([{opacity:0},{opacity:0,offset:.18},{opacity:1}], {duration, easing:"ease-out"});
  return () => { out.cancel(); into.cancel(); old.textContent = ""; };
}
