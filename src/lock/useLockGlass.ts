// Our glass (src/glass.ts) for the lock screen's cards. It bends the page's own background, not a capture of the desktop.
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { Glass } from "../glass";
import { useLook } from "../look";
import { setEco } from "../optics";
import { glassParams } from "../settings-bar";
import { tokenMs } from "../ui";
import { speed } from "../ui/shellMotion";
import { scene } from "./scene";

/** Background pixels per CSS px. The glass blurs more than this loses. */
const SHARE = 0.5;

/** Draws every .lock-glass inside `root` on `canvas`. `deps`: what moves the cards or changes the background; it follows
 *  them until their motion is over and then rests. */
export function useLockGlass(root: RefObject<HTMLElement | null>, canvas: RefObject<HTMLCanvasElement | null>, main: boolean, deps: unknown[]) {
  const look = useLook();
  const glassy = !!look && look.mode !== "Solid", on = main && glassy;
  const glass = useRef<Glass | null>(null), follow = useRef<() => void>(() => {});
  useLayoutEffect(() => setEco(look?.mode === "Eco"), [look?.mode]);
  useLayoutEffect(() => {
    const el = root.current, slab = canvas.current;
    if (!on || !el || !slab) return;
    let g: Glass;
    try {
      g = new Glass(slab, "", false);
    } catch (e) {
      console.error("Glass unavailable", e);
      el.removeAttribute("data-glass");
      return;
    }
    glass.current = g;
    const picture = new OffscreenCanvas(1, 1), pen = picture.getContext("2d", { willReadFrequently: true })!;
    let last = "", raf = 0, until = 0;
    const paint = () => {
      const page = scene(el), w = innerWidth, h = innerHeight;
      if (page.key === last) return;
      last = page.key;
      picture.width = Math.round(w * SHARE);
      picture.height = Math.round(h * SHARE);
      pen.setTransform(picture.width / w, 0, 0, picture.height / h, 0, 0);
      page.paint(pen);
      const px = pen.getImageData(0, 0, picture.width, picture.height).data;
      for (let i = 0; i < px.length; i += 4) { const r = px[i]; px[i] = px[i + 2]; px[i + 2] = r; }
      g.upload(picture.width, picture.height, new Uint8Array(px.buffer));
    };
    const frame = () => {
      raf = 0;
      paint();
      const cards = [...el.querySelectorAll<HTMLElement>(".lock-glass")];
      if (cards[0]) g.setParams({ ...glassParams({}), backdrop: true, radius: parseFloat(getComputedStyle(cards[0]).borderTopLeftRadius) });
      g.setPills(cards.map(c => c.getBoundingClientRect()));
      g.flushFrame();
      if (performance.now() < until) raf = requestAnimationFrame(frame);
    };
    follow.current = () => {
      until = performance.now() + tokenMs("--d-lock") * speed() + 200;
      if (!raf) raf = requestAnimationFrame(frame);
    };
    // Jelly motion (src/ui/gel.ts) asks for a paint in its own frame.
    const jelly = () => { if (!raf && el.querySelector("[data-gel] .lock-glass")) frame(); };
    document.addEventListener("gel", jelly);
    const resize = () => { g.resize(); follow.current(); };
    addEventListener("resize", resize);
    // Notifications come and go by themselves, and a cover's blurred copy is ready a moment later.
    const watch = new MutationObserver(() => follow.current());
    for (const part of el.querySelectorAll(".lock-notes, .lock-backdrop")) watch.observe(part, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-ready", "data-active"] });
    const grow = new ResizeObserver(() => follow.current());
    for (const part of el.querySelectorAll(".lock-notes")) grow.observe(part);
    follow.current();
    return () => {
      follow.current = () => {};
      cancelAnimationFrame(raf);
      watch.disconnect();
      grow.disconnect();
      removeEventListener("resize", resize);
      document.removeEventListener("gel", jelly);
      glass.current = null;
      g.dispose();
    };
  }, [on, root, canvas]);
  useEffect(() => follow.current(), deps);
  // Each switch back to glass gets a new canvas, never a lost WebGL context.
  return { on, look: glassy, solid: look?.mode === "Solid", key: on ? "glass" : "solid" };
}
