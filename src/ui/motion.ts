import { speed, popupExit } from "./shellMotion";
import { playPop } from "../panel/jelly";
import { controlPose, popControls } from "../panel/controlMotion";
import { timing } from "./tokens";
export { reducedMotion, motionMs } from "./tokens";
export { BALANCED, solve } from "../spring";

type Pop = { opening: boolean } & (
  | { from: "dock"; sideways: boolean; sync?: () => void }
  | { from: "submenu"; sync: () => void }
  | { from: "controls"; sync: () => void }
  | { from: "menu"; sync: () => void; switching: boolean; canvas: HTMLCanvasElement | null }
);

export function pop(el: HTMLElement, options: Pop) {
  const { opening } = options;
  if (options.from === "dock") return playPop(el, opening, options.sideways, options.sync);
  if (options.from === "controls") return popControls(el, opening, options.sync);
  if (options.from === "submenu") return opening ? submenu(el, options.sync) : undefined;
  options.sync();
  const root = el.closest<HTMLElement>(".root")!;
  const duration = opening ? (options.switching ? 0 : timing.enter * speed()) : popupExit("menu");
  if (!duration) return;
  const fade = root.animate({ opacity: opening ? [0, 1] : [1, 0] }, { duration, easing: "ease-out", fill: "forwards" });
  const glass = opening ? options.canvas?.animate({ scale: [.98, 1] }, { duration, easing: "ease-out" }) : null;
  return () => { fade.cancel(); glass?.cancel(); };
}

function submenu(el: HTMLElement, sync: () => void) {
  const duration = timing.submenu * speed();
  if (!duration) return;
  let frame = 0;
  const start = performance.now();
  const step = (now:number) => {
    const t = Math.min(1,Math.max(0,(now-start)/duration));
    const {scale,opacity} = controlPose(t,true,0);
    el.style.transform = t===1 ? "" : `scale(${scale})`;
    el.style.opacity = t===1 ? "" : String(opacity);
    if (!el.closest(".root")?.querySelector(".departing")) sync();
    if(t<1) frame=requestAnimationFrame(step);
  };
  step(start);
  return ()=>cancelAnimationFrame(frame);
}
