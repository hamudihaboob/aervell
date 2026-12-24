import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Look = {
  appearance: "Glass" | "Solid";
  policy: "Automatic" | "Always" | "Never";
  backdrop: boolean;
  mode: "Glass" | "Eco" | "Solid";
  reason: "battery" | "saver" | "normal" | "manual" | "transparency";
};

export const tintSolid = (mode?: Look["mode"], reason?: Look["reason"]) =>
  mode === "Solid" && reason === "manual";

export function useLook() {
  const [look, set] = useState<Look>();
  useEffect(() => {
    let active = true, received = false;
    const off = listen<Look>("look:changed", ({ payload }) => {
      received = true;
      if (active) set(payload);
    });
    void off.then(() => invoke<Look>("current_look")).then(value => {
      if (active && !received) set(value);
    }).catch(console.error);
    return () => { active = false; void off.then(f => f()); };
  }, []);
  return look;
}

export function lookStatus(look: Look) {
  if (look.reason === "transparency") return "Solid is active because Windows transparency effects are off.";
  if (look.mode === "Solid") return "Solid is active. Backdrop capture and glass effects are off.";
  if (!look.backdrop) return "Glass is visible in captures. Live refraction pauses to avoid capturing the dock itself.";
  if (look.mode === "Glass") return "Glass is active at full refresh.";
  const why = look.reason === "battery" ? " on battery" : look.reason === "saver" ? " with Windows energy saver" : "";
  return "Eco glass is active" + why + ". Backgrounds refresh up to 15 times a second.";
}
