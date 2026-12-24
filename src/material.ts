import { islandBounds } from "./panel/controlMotion";
import { heldKnob } from "./ui/gel";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Glass } from "./glass";
import { tintSolid, useLook } from "./look";
import { setEco } from "./optics";
import { glassParams } from "./settings-bar";

/** Each switch back to glass gets a new canvas, never a lost WebGL context. */
export function useMaterial(canvas: RefObject<HTMLCanvasElement | null>, restricted = false, surface: "dock" | "popup" = "dock") {
  const look = useLook();
  useLayoutEffect(() => setEco(look?.mode === "Eco"), [look?.mode]);
  const solid = !look || look.mode === "Solid" || restricted;
  const backdrop = !solid && look?.backdrop === true;
  const canvasKey = solid ? "solid" : backdrop ? "live" : "translucent";
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("solid-tint", tintSolid(look?.mode, look?.reason) || (restricted && look?.mode !== "Solid" && !!look));
  }, [look?.mode, look?.reason, restricted]);
  const glass = useRef<Glass | null>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("solid", solid);
    root.classList.add("opaque");
    if (solid) return;
    const me = getCurrentWebviewWindow();
    let g: Glass;
    try {
      g = new Glass(canvas.current!, me.label, backdrop, surface);
    } catch (error) {
      console.error("Glass unavailable", error);
      root.classList.add("solid");
      return;
    }
    glass.current = g;
    const debug = window as Window & { __glass?: Glass };
    debug.__glass = g;
    const off = backdrop ? me.listen("glass:frame", () => g.load()) : undefined;
    void off?.then(() => g.load());
    return () => {
      glass.current = null;
      delete debug.__glass;
      void off?.then(f => f());
      g.dispose();
    };
  }, [solid, backdrop, canvas, surface]);
  return { glass, solid, backdrop, canvasKey };
}

export function usePopupGlass(canvas: RefObject<HTMLCanvasElement | null>, box: RefObject<HTMLElement | null>) {
  const { glass, backdrop, canvasKey } = useMaterial(canvas, false, "popup");
  const sync = useRef(() => {});
  useLayoutEffect(() => {
    const g = glass.current;
    if (!g) return;
    const p = { ...glassParams({}), backdrop };
    const corners = () => {
      if (box.current) g.setParams({ ...p, radius: parseFloat(getComputedStyle(box.current).getPropertyValue("--surface-corner")) });
    };
    corners();
    window.addEventListener("surface-corner", corners);
    let wasMenu: boolean | undefined;
    const fit = () => {
      const el = box.current;
      if (!el) return;
      // Dock actions share the menu radius but use the Control Center animation host.
      const menu = el.matches(".dock-menu, .left-menu .panel");
      if (menu !== wasMenu) { corners(); wasMenu = menu; }
      g.setKnob(heldKnob());
      const parts = el.querySelectorAll<HTMLElement>(".island");
      if (parts.length) {
        g.setPills(Array.from(parts, islandBounds), 0,
          Array.from(parts, part => Number(part.style.opacity || 1)), parts);
      } else g.setPills([el.getBoundingClientRect()]);
    };
    sync.current = () => { fit(); g.flushFrame(); };
    const resize = () => { g.resize(); fit(); };
    addEventListener("resize", resize);
    fit();
    return () => { window.removeEventListener("surface-corner", corners); sync.current = () => {}; removeEventListener("resize", resize); };
  }, [canvasKey, backdrop, box, glass]);
  const paint = (rects: DOMRect[]) => {
    glass.current?.setPills(rects);
    glass.current?.flushFrame();
  };
  return { canvasKey, sync, paint };
}
