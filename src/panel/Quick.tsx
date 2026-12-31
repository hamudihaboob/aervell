import { Mixer } from "./Mixer";
import { BluetoothPicker, Cast, Networks, PowerStatus, Project } from "./Pickers";
import { Module } from "../ui/Surfaces";
import { SplitTile, Tile, Slider, Toggle as SwitchControl, Button, IconButton } from "../ui/Controls";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { useArt, useMedia } from "../widgets/NowPlaying";

import { listen } from "@tauri-apps/api/event";
import { latest } from "./latest";
import { HOLD, hold, take } from "./levels";
import WidgetPage from "../desk/WidgetPage";

type QuickState = {
  wifi: boolean | null; bluetooth: boolean | null; ssid: string | null; ethernet: boolean;
  brightness: number | null; volume: [number, boolean] | null; battery: [number, boolean] | null;
  airplane: boolean | null; night_light: boolean | null; dnd: boolean | null; dnd_auto: boolean;
};

function MediaTile() {
  const session = useMedia(true);
  const art = useArt(session?.art);
  const transport = (what: string, label: string, glyph: string) => (
    <IconButton disabled={!session} aria-label={label} onClick={() => void invoke("media_do", { what })}>
      <Icon bare name={glyph} size="transport" />
    </IconButton>
  );
  return <Module className="island playback" aria-label="Now playing">
    {art ? <img src={art} alt="" /> : <span className="music"><Icon bare name="music" size="art" /></span>}
    <b>{session?.title || "Not Playing"}</b>
    <small>{session?.artist}</small>
    <div>{transport("prev", "Previous track", "cc-next")}
      {session?.playing ? transport("toggle", "Pause", "pause") : transport("toggle", "Play", "play")}
      {transport("next", "Next track", "cc-next")}</div>
  </Module>;
}

export type Output = { id: string; name: string; default: boolean };

/** Keep the same navigation and grouping on every Control Center detail page. */
function Page({ title, back, more, children }: { title: string; back: () => void; more?: () => void; children: ReactNode }) {
  return (
    <>
      <div className="page-bar">
        <IconButton className="round-sm gel" aria-label="Back" onClick={back}><span className="ink"><Icon name="chevron-left" size="lg" /></span></IconButton>
        <b>{title}</b>
      </div>
      <Module className="module rows">{children}</Module>
      {more && <Button className="link more" onClick={more}>{title === "Cast" || title === "Project" ? "Display Settings…" : "Windows Settings…"}<Icon name="chevron-right" size="md" /></Button>}
    </>
  );
}

function Outputs({ back, go }: { back: () => void; go: (uri: string) => void }) {
  const [list, setList] = useState<Output[] | null>(null);
  const load = () => invoke<Output[]>("audio_outputs").then(setList, () => setList([]));
  useEffect(() => { void load(); }, []);
  const pick = (id: string) => {
    setList((l) => l && l.map((o) => ({ ...o, default: o.id === id })));
    invoke("set_output", { id }).catch((e) => console.error("set_output", e)).finally(load);
  };
  return (
    <Page title="Sound output" back={back} more={() => go("ms-settings:sound")}>
      {list?.map((o) => (
        <Button key={o.id} className={`choice${o.default ? " on" : ""}`} aria-pressed={o.default} onClick={() => pick(o.id)}>
          <span className="round"><Icon name="mb-volume" size="lg" /></span>
          <span className="choice-name">{o.name}</span>
          {o.default && <Icon name="check" size="md" />}
        </Button>
      ))}
      {list?.length === 0 && <small className="empty">No sound outputs</small>}
      <Mixer />
    </Page>
  );
}

const ASSISTS = [["magnifier", "Magnifier"], ["narrator", "Narrator"], ["live_captions", "Live captions"], ["sticky_keys", "Sticky keys"]] as const;

function Access({ back, go }: { back: () => void; go: (uri: string) => void }) {
  const [on, setOn] = useState<Record<string, boolean> | null>(null);
  const load = () => invoke<Record<string, boolean>>("access_state").then(setOn, () => setOn({}));
  useEffect(() => { void load(); }, []);
  const flip = (kind: string, v: boolean) => {
    setOn((o) => o && { ...o, [kind]: v });
    // The apps take a moment to start or end: read back after they have.
    invoke("set_quick", { kind, on: v }).catch((e) => console.error("set_quick", e)).finally(() => setTimeout(load, 800));
  };
  return (
    <Page title="Accessibility" back={back} more={() => go("ms-settings:easeofaccess")}>
      {on && ASSISTS.filter(([k]) => k in on).map(([k, label]) => (
        <label key={k} className="switch-row">
          <span>{label}</span>
          <SwitchControl checked={on[k]} onCheckedChange={v => flip(k, v)} />
        </label>
      ))}
      <Button className="switch-row" onClick={() => go("ms-settings:easeofaccess-colorfilter")}>Color filter settings…<Icon name="chevron-right" size="md" /></Button>
      <Button className="switch-row" onClick={() => go("ms-settings:easeofaccess-audio")}>Mono audio settings…<Icon name="chevron-right" size="md" /></Button>
    </Page>
  );
}

/** The last state read, so a reopened panel lays out at its real size at once (and refreshes behind). */
let last: QuickState | null = null;
/** The first open waits this long for the state before popping anyway. */
const WAIT_MS = 600;

type QuickPage = "main" | "output" | "access" | "wifi" | "bluetooth" | "power" | "project" | "ethernet" | "cast" | "widgets";

export default function Quick({ close, onReady, navigate, initialWidgets = false }: {
  initialWidgets?: boolean;
  close: () => void; onReady: () => void; navigate: (change: () => void) => void;
}) {
  const [path, setPath] = useState<QuickPage[]>(initialWidgets ? ["main", "widgets"] : ["main"]);
  const page = path[path.length - 1];
  const setPage = (next: QuickPage) => navigate(() => {
    fail("");
    setPath(previous => [...previous, next]);
  });

  const [error, fail] = useState("");
  const [s, setS] = useState<QuickState | null>(last);
  const held = useMemo(() => ({ volume: hold(HOLD.volume), brightness: hold(HOLD.brightness) }), []);
  const merge = (next: Partial<QuickState>) => setS((old) => last = old
    ? take(old, next, { volume: held.volume.free(), brightness: held.brightness.free() }) : old);
  const refresh = () => invoke<QuickState>("quick_state").then((v) => { if (last) merge(v); else setS(last = v); }, () => {});
  useEffect(() => {
    // The last state can be another screen's: take this screen's levels before showing it.
    if (last) void invoke<Pick<QuickState, "volume" | "brightness">>("levels").then(merge, () => {}).finally(onReady);
    const t = window.setTimeout(onReady, WAIT_MS);
    void refresh().finally(onReady);
    const offs = [
      listen<QuickState["volume"]>("level:volume", (e) => merge({ volume: e.payload })),
      listen<number>("level:brightness", (e) => merge({ brightness: e.payload })),
    ];
    return () => { clearTimeout(t); offs.forEach((off) => void off.then((f) => f())); };
  }, []);
  const setVolume = (v: [number, boolean]) => { held.volume.touch(); setS((old) => old && { ...old, volume: v }); };
  /** Windows' own page or flyout: the setting has no public API, or there is more to it than a switch. */
  const go = (uri: string) => { void invoke("launch", { path: uri }); close(); };
  const setRadio = (kind: "wifi" | "bluetooth", on: boolean) => {
    fail(""); setS((v) => v && { ...v, [kind]: on });
    invoke("set_radio", { kind, on }).catch((e) => fail(String(e))).finally(refresh);
  };
  /** Airplane mode and Night light: no public API, switched the way Windows' own Quick Settings does. */
  const setQuick = (kind: "airplane" | "night_light" | "dnd", on: boolean) => {
    fail(""); setS((v) => v && { ...v, [kind]: on });
    invoke("set_quick", { kind, on }).catch((e) => fail(String(e))).finally(refresh);
  };
  const brightness = useMemo(() => latest((level: number) => invoke("set_brightness", { level })), []);
  const volume = useMemo(() => latest((level: number) => invoke("set_master", { level })), []);

  const wifiSub = !s ? "" : s.wifi ? s.ssid ?? "Not connected" : "Off";
  const back = () => navigate(() => {
    setPath(previous => previous.slice(0, -1));
    fail("");
    if (path.length === 2) void refresh();
  });
  if (page === "widgets") return <Page title="Widgets" back={back}><WidgetPage /></Page>;
  if (page === "cast") return <Page title="Cast" back={back} more={() => go("ms-settings:display")}>
    <Cast wireless={() => void invoke("open_flyout", { uri: "ms-settings-connectabledevices:devicediscovery" }).then(close, e => fail(String(e)))}
      project={() => setPage("project")} output={() => setPage("output")} />
    {error && <small role="alert">{error}</small>}
  </Page>;
  if (page === "project") return <Page title="Project" back={back} more={() => go("ms-settings:display")}><Project close={close} /></Page>;
  if (page === "power") return <Page title="Power" back={back} more={() => go("ms-settings:batterysaver")}><PowerStatus battery={s?.battery} /></Page>;
  if (page === "ethernet") return <Page title="Ethernet" back={back} more={() => go("ms-settings:network-ethernet")}>
    <div className="choice"><Icon name="ethernet" />{s?.ethernet ? "Connected" : "Not connected"}</div>
    <Button className="link" onClick={refresh}>Refresh status</Button>
  </Page>;
  if (page === "wifi" || page === "bluetooth") {
    const label = page === "wifi" ? "Wi-Fi" : "Bluetooth";
    const enabled = s?.[page];
    return <Page title={label} back={back} more={() => go(page === "wifi" ? "ms-settings:network-wifi" : "ms-settings:bluetooth")}>
      {enabled == null ? <small>{label} is unavailable on this device.</small> :
        <label className="switch-row">{label}<SwitchControl checked={enabled} onCheckedChange={v => setRadio(page, v)} /></label>}
      {error && <small role="alert">{error}</small>}
      {enabled && (page === "wifi" ? <Networks go={go} refresh={refresh} /> : <BluetoothPicker />)}
    </Page>;
  }
  if (page === "output") return <Outputs back={back} go={go} />;
  if (page === "access") return <Access back={back} go={go} />;
  return (
    <>
      <div className="qs-top">
        <MediaTile />
        {s?.wifi !== null && <SplitTile icon="wifi" label="Wi-Fi" sub={wifiSub} on={!!s?.wifi} onToggle={s ? () => setRadio("wifi", !s.wifi) : undefined} more={() => setPage("wifi")} />}
        {s?.wifi === null && <SplitTile icon="ethernet" label="Ethernet" sub={s.ethernet ? "Connected" : "Not connected"} on={s.ethernet} more={() => setPage("ethernet")} />}
        <SplitTile icon="bluetooth" label="Bluetooth" sub={!s ? "" : s.bluetooth == null ? "Unavailable" : s.bluetooth ? "On" : "Off"}
          on={!!s?.bluetooth} onToggle={s?.bluetooth != null ? () => setRadio("bluetooth", !s.bluetooth) : undefined} more={() => setPage("bluetooth")} />
        <SplitTile icon="plane" label="Airplane" sub={s?.airplane == null ? "Settings" : s.airplane ? "On" : "Off"} on={!!s?.airplane}
          onToggle={s && s.airplane !== null ? () => setQuick("airplane", !s.airplane) : undefined} more={() => s?.airplane != null ? setQuick("airplane", !s.airplane) : go("ms-settings:network-airplanemode")} />
        {s?.dnd != null
          ? <Tile icon="moon" label="Focus" wide on={s.dnd} sub={s.dnd ? "Alerts off" : s.dnd_auto ? "Auto quiet" : "Alerts on"} onClick={() => setQuick("dnd", !s.dnd)} />
          : <Tile icon="moon" label="Focus" wide onClick={() => go("ms-settings:notifications")} />}
        <Tile icon="leaf" label="Energy saver" onClick={() => setPage("power")} />
        {s?.night_light != null
          ? <Tile icon="sunset" label="Night light" on={s.night_light} onClick={() => setQuick("night_light", !s.night_light)} />
          : <Tile icon="sunset" label="Night light" onClick={() => go("ms-settings:nightlight")} />}
        <Tile icon="cast" label="Cast" onClick={() => setPage("cast")} />
        <Tile icon="monitor" label="Project" onClick={() => setPage("project")} />
      </div>
      {s?.brightness != null && (
        <Module className="module island" aria-label="Display">
          <b className="module-title">Display</b>
          <Slider icon="cc-sun" label="Brightness" value={s.brightness} onChange={(v) => { held.brightness.touch(); setS((old) => old && { ...old, brightness: v }); brightness(v); }} />
        </Module>
      )}
      {s?.volume && (
        <Module className="module island" aria-label="Sound">
          <div className="module-bar">
            <b className="module-title">Sound</b>
            <Button className="link" onClick={() => setPage("output")}>Output &amp; mixer<Icon name="chevron-right" size="md" /></Button>
          </div>
          <Slider icon={s.volume[1] || s.volume[0] === 0 ? "mb-volume-off" : "mb-volume"} label="Volume" value={s.volume[0]}
            onChange={(v) => { setVolume([v, false]); volume(v); if (s.volume![1]) void invoke("set_master", { muted: false }); }}
            onIcon={() => { const m = !s.volume![1]; setVolume([s.volume![0], m]); void invoke("set_master", { muted: m }); }} />
        </Module>
      )}
      {error && <Module className="module island" role="alert">{error}</Module>}
      <div className="qs-row">
        <Tile inline icon="accessibility" label="Accessibility" onClick={() => setPage("access")} />
        <Tile inline icon="widgets" label="Edit Widgets" onClick={() => setPage("widgets")} />
        {s?.battery
          ? <Tile inline icon="battery" label="Battery" onClick={() => setPage("power")}>{s.battery[0]}%</Tile>
          : <Tile inline icon="settings" label="Settings" onClick={() => go("ms-settings:")} />}
      </div>
    </>
  );
}
