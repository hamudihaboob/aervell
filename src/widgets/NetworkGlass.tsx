import { useLayoutEffect, useRef } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Glass } from "../glass";
import { glassParams, type Position } from "../settings-bar";

/** The tooltip is separate from the merging dock pills. Reuse the bar's captured
 * strip without registering another shared buffer or changing its hit regions. */
export function NetworkGlass({ backdrop }: { backdrop: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const tip = canvas.parentElement!;
    const me = getCurrentWebviewWindow();
    let glass: Glass;
    try {
      glass = new Glass(canvas, me.label, false, "popup");
    } catch {
      return; // Keep the solid fallback if WebGL is unavailable.
    }
    const params = { ...glassParams({}), backdrop };
    const fit = () => {
      // Measure the resting box. The entry translation moves the canvas and
      // the labels together, and must not shift the sampled desktop pixels.
      const bounds = tip.getBoundingClientRect();
      const style = getComputedStyle(tip);
      const shift = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
      const r = new DOMRect(bounds.left - shift.e, bounds.top - shift.f, bounds.width, bounds.height);
      canvas.style.left = -r.left + "px";
      canvas.style.top = -r.top + "px";
      glass.setOrient((tip.closest<HTMLElement>("[data-pos]")?.dataset.pos ?? "Bottom") as Position);
      glass.setParams({ ...params, radius: parseFloat(style.getPropertyValue("--surface-corner")) });
      glass.setPills([r]);
    };
    const resize = () => { glass.resize(); fit(); };
    const observer = new ResizeObserver(fit);
    observer.observe(tip);
    window.addEventListener("resize", resize);
    window.addEventListener("surface-corner", fit);
    fit();
    const ready = () => { if (!tip.dataset.glass) tip.dataset.glass = "true"; };
    glass.onBackdrop = ready;
    if (!backdrop) ready();
    const load = () => { void glass.load().catch(() => delete tip.dataset.glass); };
    const off = backdrop ? me.listen("glass:frame", load) : undefined;
    void off?.then(load);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("surface-corner", fit);
      void off?.then(remove => remove());
      delete tip.dataset.glass;
      glass.dispose();
    };
  }, [backdrop]);
  return <canvas ref={ref} aria-hidden />;
}
