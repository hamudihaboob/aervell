import { Mixer } from "./Mixer";
import { Networks } from "./Pickers";
import { Module } from "../ui/Surfaces";
import { Slider, Toggle as SwitchControl, Button, IconButton } from "../ui/Controls";
// The menu bar's own small menus: Wi-Fi and sound. Built from the same
// commands and parts as Quick Settings; Windows' pages hold the rest.
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { listen } from "@tauri-apps/api/event";
import { latest } from "./latest";
import { HOLD, hold } from "./levels";
import { type Output } from "./Quick";
import { volumeIcon } from "../topbar/status";

/** The menu pops at most this long after opening, with or without its state (ms), as Quick Settings does. */
const WAIT_MS = 600;

type Props = { close: () => void; onReady: () => void };
type Net = { wifi: boolean | null; ssid: string | null; ethernet: boolean };

/** Calls `onReady` once `load` settles, or after WAIT_MS. */
function useLoad(load: () => Promise<unknown>, onReady: () => void) {
  useEffect(() => {
    const t = window.setTimeout(onReady, WAIT_MS);
    void load().finally(onReady);
    return () => clearTimeout(t);
  }, []);
}

function More({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button className="link more" onClick={onClick}>{label}<Icon name="chevron-right" size="md" /></Button>;
}

export function WifiMenu({ close, onReady }: Props) {
  const [s, setS] = useState<Net | null>(null);
  const [browse, setBrowse] = useState(false);
  const refresh = () => invoke<Net>("network_state").then(setS, () => {});
  useLoad(refresh, onReady);
  const go = (uri: string) => { void invoke("launch", { path: uri }); close(); };
  const flip = (on: boolean) => {
    setS((v) => v && { ...v, wifi: on });
    invoke("set_radio", { kind: "wifi", on }).catch((e) => console.error("set_radio", e)).finally(refresh);
  };
  return (
    <>
      <Module className="module rows" aria-label="Wi-Fi">
        {s?.wifi === null
          ? <div className="choice"><span className="round"><Icon name="ethernet" size="lg" /></span><span className="choice-name">{s.ethernet ? "Ethernet connected" : "Not connected"}</span></div>
          : <label className="switch-row"><span>Wi-Fi</span>
              <SwitchControl checked={!!s?.wifi} disabled={!s} onCheckedChange={flip} /></label>}
        {s?.wifi && !browse && (
          <div className={`choice${s.ssid ? " on" : ""}`}>
            <span className="round"><Icon name="wifi" size="lg" /></span>
            <span className="choice-name">{s.ssid ?? "Not connected"}</span>
            {s.ssid && <Icon name="check" size="md" />}
          </div>
        )}
      </Module>
      {s?.wifi && (browse ? <Module className="module rows"><Networks go={go} refresh={refresh} /></Module> : <More label="Other networks" onClick={() => setBrowse(true)} />)}
      <More label="Network settings" onClick={() => go("ms-settings:network")} />
    </>
  );
}

export function VolumeMenu({ close, onReady }: Props) {
  const [v, setV] = useState<[number, boolean] | null>(null);
  const [outs, setOuts] = useState<Output[] | null>(null);
  const loadOuts = () => invoke<Output[]>("audio_outputs").then(setOuts, () => setOuts([]));
  useLoad(() => Promise.all([invoke<[number, boolean] | null>("master_volume").then(setV, () => {}), loadOuts()]), onReady);
  const held = useMemo(() => hold(HOLD.volume), []);
  useEffect(() => {
    const off = listen<[number, boolean] | null>("level:volume", (e) => { if (held.free()) setV((old) => String(old) === String(e.payload) ? old : e.payload); });
    return () => { void off.then((f) => f()); };
  }, []);
  const volume = useMemo(() => latest((level: number) => invoke("set_master", { level })), []);
  const pick = (id: string) => {
    setOuts((l) => l && l.map((o) => ({ ...o, default: o.id === id })));
    invoke("set_output", { id }).catch((e) => console.error("set_output", e)).finally(loadOuts);
  };
  return (
    <>
      {v && (
        <Module className="module" aria-label="Sound">
          <b className="module-title">Sound</b>
          <Slider icon={volumeIcon(v)} label="Volume" value={v[0]}
            onChange={(n) => { held.touch(); setV([n, false]); volume(n); if (v[1]) void invoke("set_master", { muted: false }); }}
            onIcon={() => { held.touch(); setV([v[0], !v[1]]); void invoke("set_master", { muted: !v[1] }); }} />
        </Module>
      )}
      <Module className="module rows"><Mixer /></Module>
      {!!outs?.length && (
        <Module className="module rows" aria-label="Output">
          <b className="module-title">Output</b>
          {outs.map((o) => (
            <Button key={o.id} className={`choice${o.default ? " on" : ""}`} aria-pressed={o.default} onClick={() => pick(o.id)}>
              <span className="round"><Icon name="volume" size="lg" /></span>
              <span className="choice-name">{o.name}</span>
              {o.default && <Icon name="check" size="md" />}
            </Button>
          ))}
        </Module>
      )}
      <More label="Sound settings" onClick={() => { void invoke("launch", { path: "ms-settings:sound" }); close(); }} />
    </>
  );
}
