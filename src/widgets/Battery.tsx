import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Pct, TONE } from "./Chip";
import { Seg } from "./seg";

/** [percent, on mains] or null without a battery; polled every 30 s. */
function useBattery(on: boolean): [number, boolean] | null {
  const [b, setB] = useState<[number, boolean] | null>(null);
  useEffect(() => {
    if (!on) return;
    const poll = () => invoke<[number, boolean] | null>("battery").then(setB, () => setB(null));
    poll();
    const t = setInterval(poll, 30000);
    return () => clearInterval(t);
  }, [on]);
  return b;
}

export default function Battery() {
  const b = useBattery(true);
  if (!b) return null;
  return <Seg id="widget.battery" title={`Battery${b[1] ? ", charging" : ""}. Click for Quick Settings`} open="quick"><Pct icon={b[1] ? "charging" : "battery"} value={b[0]} tone={b[0] <= 15 && !b[1] ? TONE.bad : TONE.good} /></Seg>;
}
