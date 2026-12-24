import { fitRect, type Fit, type Part } from "../desk/wallpaper";

/** What the page shows behind its glass right now: a key that changes with it, and a painter in CSS px of the page. */
export function scene(el: HTMLElement) {
  const wall = el.querySelector<HTMLImageElement>(".lock-wall");
  const layer = el.querySelector<HTMLElement>(".lock-backdrop")!;
  const covers = [...layer.querySelectorAll("canvas")];
  const opacity = +getComputedStyle(layer).opacity;
  const alpha = covers.map(c => opacity * +getComputedStyle(c).opacity);
  const scale = wall ? +getComputedStyle(wall).scale || 1 : 1;
  const w = innerWidth, h = innerHeight;
  return {
    key: [w, h, wall?.src, scale.toFixed(3), ...alpha.map(a => a.toFixed(3))].join(),
    paint(pen: OffscreenCanvasRenderingContext2D) {
      const style = getComputedStyle(el);
      pen.fillStyle = style.backgroundColor;
      pen.fillRect(0, 0, w, h);
      if (wall?.naturalWidth) {
        // As lock.css places it: everything but these two covers the screen.
        const fit: Fit = wall.dataset.fit === "fit" || wall.dataset.fit === "stretch" || wall.dataset.part ? wall.dataset.fit as Fit : "fill";
        const r = fitRect(fit, wall.naturalWidth, wall.naturalHeight, w, h, wall.dataset.part?.split(" ").map(Number) as Part | undefined);
        pen.drawImage(wall, w / 2 + (r.x - w / 2) * scale, h / 2 + (r.y - h / 2) * scale, r.w * scale, r.h * scale);
      }
      covers.forEach((canvas, i) => {
        pen.globalAlpha = alpha[i];
        pen.drawImage(canvas, 0, 0, w, h);
      });
      pen.globalAlpha = 1;
      // The same shade as .lock-shade.
      const shade = pen.createLinearGradient(0, 0, 0, h), clear = "transparent";
      shade.addColorStop(0, style.getPropertyValue("--c-black-a22"));
      shade.addColorStop(.35, clear);
      shade.addColorStop(.65, clear);
      shade.addColorStop(1, style.getPropertyValue("--c-black-a30"));
      pen.fillStyle = shade;
      pen.fillRect(0, 0, w, h);
    },
  };
}
