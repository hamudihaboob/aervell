// The core system widgets: volume (Battery has its own file).
import { useCallback, useEffect, useState, type WheelEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Pct, TONE } from "./Chip";
import { Seg, type WidgetProps } from "./seg";

/** Polls a backend command every `ms`; `again()` re-reads now. */
function usePoll<T>(cmd: string, ms: number, args?: Record<string, unknown>): [T | null, () => void] {
  const [v, setV] = useState<T | null>(null);
  const key = JSON.stringify(args ?? {});
  const again = useCallback(() => { invoke<T>(cmd, JSON.parse(key)).then(setV, () => setV(null)); }, [cmd, key]);
  useEffect(() => {
    again();
    const t = setInterval(again, ms);
    return () => clearInterval(t);
  }, [ms, again]);
  return [v, again];
}

export function Volume(p: WidgetProps) {
  const [cur, again] = usePoll<[number, boolean] | null>("master_volume", 3000);
  if (!cur) return null;
  const step = Number(p.settings["widgets.volumeStep"]) || 5;
  const wheel = (e: WheelEvent) => { void invoke("set_master", { level: Math.max(0, Math.min(100, cur[0] + (e.deltaY < 0 ? step : -step))) }).then(again); };
  const mute = () => { void invoke("set_master", { muted: !cur[1] }).then(again); };
  return (
    <div onWheel={wheel}>
      <Seg id="widget.volume" title={`Volume${cur[1] ? ", muted" : ""}. Scroll to change, click to mute`} onClick={mute}>
        <Pct icon={cur[1] ? "volume-off" : "volume"} value={cur[1] ? 0 : cur[0]} tone={TONE.sound} />
      </Seg>
    </div>
  );
}
