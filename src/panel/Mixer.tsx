import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Slider } from "../ui/Controls";
import { latest } from "./latest";
import { hold, HOLD } from "./levels";

type App = { id: string; name: string; level: number; muted: boolean };

function MixerRow({ app }: { app: App }) {
  const [row, set] = useState(app);
  const held = useMemo(() => hold(HOLD.volume), []);
  const [error, fail] = useState(false);
  const send = useMemo(() => latest(async (next: { level?: number; muted: boolean }) => {
    try {
      await invoke("set_mixer", { id: app.id, ...next });
      fail(false);
    } catch { fail(true); }
    held.touch();
  }), [app.id, held]);
  useEffect(() => { if (held.free()) set(app); }, [app, held]);
  function update(muted: boolean, level?: number) {
    held.touch();
    set({ ...row, level: level ?? row.level, muted });
    send({ level, muted });
  }
  return <div>
    <div className="mixer-name"><span className="choice-name">{row.name}</span>
      <small>{error ? "Unavailable" : row.muted ? "Muted" : row.level + "%"}</small></div>
    <Slider label={row.name} value={row.level} icon={row.muted || !row.level ? "mb-volume-off" : "mb-volume"}
      iconLabel={(row.muted ? "Unmute " : "Mute ") + row.name}
      onIcon={() => update(!row.muted)} onChange={level => update(false, level)} />
  </div>;
}

export function Mixer() {
  const [rows, set] = useState<App[] | null>();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function read() {
      if (!root.current?.closest(".hidden, .folding")) {
        const apps = await invoke<App[]>("mixer_apps").catch(() => null);
        if (active) set(apps);
      }
      if (active) timer = window.setTimeout(read, 1500);
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  return <div ref={root} className="mixer">
    <b className="module-title">Volume mixer</b>
    {rows?.length ? rows.map(app => <MixerRow app={app} key={app.id} />)
      : <small>{rows === undefined ? "Loading…" : rows === null ? "Mixer unavailable" : "Play audio to see apps here."}</small>}
  </div>;
}
