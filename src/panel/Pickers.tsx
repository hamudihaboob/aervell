import { useLook } from "../look";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";

type Identity = { adapter: string; ssid: string; security: number };
type Network = Identity & { id: string; name: string; connected: boolean; quality: number;
  kind: "open" | "saved" | "WPA2PSK" | "WPA3SAE" | "advanced" | "unavailable" };
export function networkMatch(target: Identity, row: Identity & { connected: boolean }) {
  return row.connected && target.adapter === row.adapter && target.ssid === row.ssid && target.security === row.security;
}

const describe = { open: "Open", saved: "Saved", WPA2PSK: "WPA2", WPA3SAE: "WPA3", advanced: "Windows setup", unavailable: "Unavailable" };
export function Networks({ go, refresh }: { go: (uri: string) => void; refresh?: () => void }) {
  const [rows, setRows] = useState<Network[]>([]);
  const [selected, select] = useState<Network>();
  const [busy, setBusy] = useState("Looking for networks…");
  const [error, fail] = useState("");
  const generation = useRef(0);

  // Windows returns cached results first. Re-read once the scan has settled.
  const scan = async () => {
    const current = ++generation.current;
    fail(""); select(undefined); setBusy("Looking for networks…");
    try {
      for (const scan of [true, false]) {
        if (!scan) await new Promise(resolve => setTimeout(resolve, 3000));
        if (generation.current !== current) return;
        const list = await invoke<Network[]>("networks", { scan });
        if (generation.current !== current) return;
        setRows(list);
      }
    } catch (e) { if (current === generation.current) fail(String(e)); }
    finally { if (current === generation.current) setBusy(""); }
  };
  useEffect(() => { void scan(); return () => { ++generation.current; }; }, []);

  const join = async (target: Network, password: string) => {
    const current = ++generation.current;
    setBusy("Connecting…"); fail("");
    try {
      await invoke("join_network", { id: target.id, password });
      // WlanConnect only acknowledges the request. Verify the actual link.
      for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setTimeout(resolve, 600));
        if (current !== generation.current) return;
        const next = await invoke<Network[]>("networks", { scan: false });
        if (current !== generation.current) return;
        setRows(next);
        if (next.some(row => networkMatch(target, row))) {
          select(undefined); refresh?.(); return;
        }
      }
      fail("Couldn’t confirm the connection. Check your password and try again.");
    } catch (e) { fail(String(e)); }
    finally { if (current === generation.current) setBusy(""); }
  };

  return <>
    {busy && <small role="status">{busy}</small>}
    {error && <small role="alert">{error}</small>}
    {selected ? <form className="rows" onSubmit={e => {
      e.preventDefault();
      const form = e.currentTarget;
      const password = String(new FormData(form).get("password") ?? "");
      form.reset();
      void join(selected, password);
    }}>
      <b className="choice-name">{selected.name}</b>
      {selected.kind === "open" && <small>This network is unsecured.</small>}
      {selected.kind.startsWith("WPA") && <>
        <input aria-label="Wi-Fi password" type="password" placeholder="Wi-Fi password" autoComplete="new-password" name="password" required minLength={8} maxLength={63} />
        <small>Connect once without saving your password.</small>
      </>}
      <Button className="link" disabled={!!busy} type="submit">Connect</Button>
      <Button className="link" disabled={!!busy} onClick={() => { select(undefined); fail(""); }}>Cancel</Button>
    </form> : <>
      {rows.map(row => <Button className="choice" key={row.id} disabled={row.connected || row.kind === "unavailable"}
        onClick={() => {
          if (row.kind === "advanced") return go("ms-availablenetworks:");
          ++generation.current; setBusy(""); fail(""); select(row);
        }}>
        <Icon name="mb-wifi" />
        <span className="choice-name">{row.name}</span>
        <small>{row.connected ? "Connected" : describe[row.kind]} · {row.quality}%</small>
      </Button>)}
      {!busy && !error && !rows.length && <small>No nearby networks</small>}
      {error.includes("location access") && <Button className="link" onClick={() => go("ms-settings:privacy-location")}>Location permissions…</Button>}
      <Button className="link" disabled={!!busy} onClick={scan}>Refresh networks</Button>
      <Button className="link" onClick={() => go("ms-availablenetworks:")}>Advanced Windows network setup…</Button>
    </>}
  </>;
}

type Device = { id: string; name: string; paired: boolean };
export function BluetoothPicker() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [busy, setBusy] = useState("Looking for devices…");
  const [error, fail] = useState("");
  const scan = () => {
    setBusy("Looking for devices…"); fail("");
    invoke<Device[]>("bluetooth_devices").then(setDevices, e => fail(String(e))).finally(() => setBusy(""));
  };
  useEffect(scan, []);
  const pair = async (id: string) => {
    setBusy("Pairing…"); fail("");
    try {
      await invoke("pair_device", { id });
      setDevices(ds => ds.map(d => d.id === id ? { ...d, paired: true } : d));
    } catch (e) { fail(String(e)); }
    finally { setBusy(""); }
  };
  return <>
    {busy && <small role="status">{busy}</small>}
    {error && <small role="alert">{error}</small>}
    {devices.map(d => <Button className="choice" key={d.id} disabled={d.paired || !!busy} onClick={() => pair(d.id)}>
      <Icon name="bluetooth" /><span className="choice-name">{d.name}</span><small>{d.paired ? "Paired" : "Pair"}</small>
    </Button>)}
    {!busy && !devices.length && !error && <small>No devices found. Turn on pairing mode and refresh.</small>}
    <Button className="link" disabled={!!busy} onClick={scan}>Refresh devices</Button>
  </>;
}

const modes = { internal: "PC screen only", duplicate: "Duplicate", extend: "Extend", external: "Second screen only" };
export function Cast({ wireless, project, output }: { wireless: () => void; project: () => void; output: () => void }) {
  const rows = [
    ["cc-cast", "Wireless display", wireless],
    ["cc-monitor", "Projection mode", project],
    ["mb-volume", "Sound output", output],
  ] as const;
  return <>{rows.map(([icon, label, action]) =>
    <Button className="choice" key={label} onClick={action}>
      <Icon name={icon} /><span className="choice-name">{label}</span>
      <Icon name="chevron-right" size="md" />
    </Button>
  )}</>;
}

export function Project({ close }: { close: () => void }) {
  const [mode, choose] = useState<keyof typeof modes>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  return <>
    {(Object.keys(modes) as (keyof typeof modes)[]).map(key =>
      <Button className="choice" key={key} disabled={busy} aria-pressed={key === mode} onClick={() => { choose(key); fail(""); }}>
        <Icon name="cc-monitor" /><span className="choice-name">{modes[key]}</span>{key === mode && <Icon name="check" />}
      </Button>)}
    {error && <small role="alert">{error}</small>}
    {mode && <Button className="link" disabled={busy} onClick={() => {
      setBusy(true);
      invoke("project_mode", { mode }).then(close, e => { fail(String(e)); setBusy(false); });
    }}>Apply {modes[mode]}</Button>}
  </>;
}

export function PowerStatus({ battery }: { battery?: [number, boolean] | null }) {
  const look = useLook();
  const [saver, setSaver] = useState<boolean | null>();
  useEffect(() => { void invoke<boolean | null>("power_status").then(setSaver, () => setSaver(null)); }, []);
  return <>
    {battery && <div className="choice"><Icon name="battery" />{battery[0]}% · {battery[1] ? "Plugged in" : "On battery"}</div>}
    <div className="choice"><Icon name="cc-leaf" />Energy saver · {saver == null ? "Unknown" : saver ? "On" : "Off"}</div>
    <div className="choice">Aervell Battery Saver · {look?.saving ? "On" : "Off"}</div>
    <small>Change Aervell Battery Saver in General settings.</small>
  </>;
}
