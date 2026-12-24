import { useEffect, useRef, useState, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useLook } from "../look";
import { NetworkGlass } from "./NetworkGlass";
import { hoverStrength } from "../settings-bar";
import { Chip, Glyph, TONE } from "./Chip";
import { parts, rate } from "./format";
import type { WidgetProps } from "./seg";
import "./network.css";

type Reading = "Waiting" | "Unavailable" | "Offline" | { Rate: [number, number] };
const hints = {
  Waiting: "Measuring network traffic",
  Unavailable: "Network readings unavailable",
  Offline: "No active network adapter",
};

function row(arrow: string, value: string) {
  const [number, unit] = parts(value);
  return <div><i>{arrow}</i><b>{number}<small>{unit}</small></b></div>;
}

// Same 38 px Gaussian falloff as the central dock icons.
export const networkZoom = (distance: number, strength: number) =>
  strength * Math.exp(-(distance * distance) / (2 * 38 * 38));

// Leave enough space for the adjacent widget even at maximum dock zoom.
export const readingSize = (zoom: number) => 1 + Math.min(.24, zoom);

function detail(label: string, value: string) {
  const [number, unit] = parts(value);
  return <span className="network-detail">
    <Glyph name="down" />
    <span><small>{label}</small><b>{number}<em>{unit}</em></b></span>
  </span>;
}

export function NetworkChip({ reading, both, zoom = 0.3, glass }: { reading: Reading; both: boolean; zoom?: number; glass?: { backdrop: boolean } }) {
  const [phase, setPhase] = useState<"idle" | "open" | "closing">("idle");
  const tip = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (phase !== "closing") return;
    // Keep the material through the fade. A quick return cancels this cleanup.
    let live = true;
    const animations = tip.current?.getAnimations() ?? [];
    void Promise.allSettled(animations.map(a => a.finished)).then(() => {
      if (live) setPhase(p => p === "closing" ? "idle" : p);
    });
    return () => { live = false; };
  }, [phase]);
  const host = useRef<HTMLDivElement>(null);
  const clear = () => {
    setPhase(p => p === "open" ? "closing" : p);
    host.current?.style.removeProperty("--net-target");
  };
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    const vertical = el.closest('[data-pos="Left"],[data-pos="Right"]');

    // Use resting coordinates so the expanding icon cannot move its own target.
    const distance = vertical ? event.clientY - rect.top - rect.height / 2
      : event.clientX - rect.left - rect.width / 2;
    el.style.setProperty("--net-target", readingSize(networkZoom(distance, zoom)).toFixed(4));
    setPhase("open");
  };
  useEffect(() => {
    // The click-through window may stop receiving pointer events before pointerleave.
    const off = getCurrentWebviewWindow().listen("glass:leave", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("blur", clear);
      void off.then(remove => remove());
    };
  }, []);
  const [down, up] = typeof reading === "string" ? ["—", "—"] : reading.Rate.map(rate);
  const title = typeof reading === "string" ? hints[reading] : "Download " + down + " · Upload " + up;
  const stacked = both && typeof reading !== "string";
  return (
    <div className="seg network" data-widget="widget.network" role="group" aria-label={title}
      data-hover={phase === "open"} ref={host} onPointerEnter={follow} onPointerMove={follow}
      onPointerLeave={clear} onPointerCancel={clear}>
      <div aria-hidden className={stacked ? "network-reading network-both" : "network-reading"}>
        <div className="network-art">
          <Chip icon={reading === "Offline" ? "offline" : "down"} value={down} tone={TONE.net} />
          {stacked && <div className="network-rows">{row("↓", down)}{row("↑", up)}</div>}
        </div>
      </div>
      <span ref={tip} className="network-tip" role="tooltip">
        {phase !== "idle" && glass && <NetworkGlass key={String(glass.backdrop)} backdrop={glass.backdrop} />}
        {typeof reading === "string" ? title : <>{detail("Download", down)}{detail("Upload", up)}</>}
      </span>
    </div>
  );
}

export default function Network({ settings }: WidgetProps) {
  const look = useLook();
  const restricted = getCurrentWebviewWindow().label !== "bar" && settings["general.glassEveryScreen"] === false;
  const glass = look && look.mode !== "Solid" && !restricted ? look : undefined;
  const [reading, setReading] = useState<Reading>("Waiting");
  useEffect(() => {
    let live = true;
    const off = getCurrentWebviewWindow().listen<Reading>("network:rates", e => setReading(e.payload));
    void off.then(() => {
      if (live) return invoke("net_rates", { active: true });
    }).catch(() => setReading("Unavailable"));
    return () => {
      live = false;
      void off.then(remove => remove());
      void invoke("net_rates", { active: false });
    };
  }, []);
  return <NetworkChip glass={glass} reading={reading} zoom={hoverStrength(settings).zoom} both={settings["widgets.networkDisplay"] === "Both"} />;
}
