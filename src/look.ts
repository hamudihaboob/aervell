import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Look = {
  policy: "Automatic" | "Always" | "Off";
  saving: boolean;
  backdrop: boolean;
  mode: "Glass" | "Eco" | "Solid";
  reason: "battery" | "saver" | "normal" | "transparency";
};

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
