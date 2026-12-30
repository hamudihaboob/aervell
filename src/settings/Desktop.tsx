import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { Button, Row } from "../ui/Controls";
import { onSetting, valueOf } from "./actions";
import { changes, makePreset, parsePreset, type Preset, type Screen } from "./presets";
import { gridOf, settle, SPANS } from "../desk/layout";
import { folderName, folderPaths } from "../folders";

type Settings = Record<string, unknown>;
const getSettings = () => invoke<Settings>("get_settings");
const getScreens = () => invoke<Screen[]>("preset_screens");
const write = (id: string, value: unknown) => invoke("set_setting", { id, value, preview: false });

async function apply(values: Settings, current: Settings) {
  const saved: Settings = {};
  try {
    for (const [id, value] of Object.entries(values)) {
      if (JSON.stringify(value) === JSON.stringify(current[id])) continue;
      saved[id] = current[id] ?? null;
      await write(id, value);
    }
  } catch (error) {
    await Promise.all(Object.entries(saved).map(([id, value]) => write(id, value)));
    throw error;
  }
  return saved;
}

export function PresetRows() {
  const [screens, setScreens] = useState<Screen[]>([]);
  const [preview, setPreview] = useState<Preset>();
  const [undo, setUndo] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  async function perform(action: "save" | "open" | "apply" | "undo") {
    setBusy(true);
    setStatus("");
    try {
      if (action === "save") {
        const preset = makePreset(await getSettings(), await getScreens());
        const contents = JSON.stringify(preset, null, 2);
        if (await invoke("preset_file", { contents }) !== null) setStatus("Preset saved.");
      } else if (action === "open") {
        const file = await invoke<string | null>("preset_file");
        if (file !== null) {
          setScreens(await getScreens());
          setPreview(parsePreset(file));
        }
      } else if (action === "apply" && preview) {
        const current = await getSettings();
        const saved = await apply(changes(preview, current, await getScreens()), current);
        if (Object.keys(saved).length) setUndo(saved);
        setPreview(undefined);
        setStatus("Preset applied.");
      } else if (action === "undo" && undo) {
        await apply(undo, await getSettings());
        setUndo(undefined);
        setStatus("Previous layout restored.");
      }
    } catch {
      setStatus(action === "open" ? "Choose a valid Aervell preset." : "Couldn’t " + action + " the preset. Try again.");
    } finally { setBusy(false); }
  }
  return <>
    <Row>
      <div className="row-text"><span className="row-label">Save this desktop</span>
        <span className="row-hint">Share your dock settings, menu bar, Island and widget layouts in a .aervell file. Personal content, apps and folder paths stay on this PC.</span>
      </div>
      <Button variant="tinted" disabled={busy} onClick={() => perform("save")}>Save preset…</Button>
    </Row>
    <Row>
      <div className="row-text"><span className="row-label">Import a preset</span>
        <span className="row-hint">Review the layout before applying it. Displays are matched starting with the main screen.</span>
      </div>
      <Button variant="tinted" disabled={busy || !!preview} onClick={() => perform("open")}>Choose file…</Button>
    </Row>
    {preview && <Row className="row preset-review">
      <div className="row-text"><span className="row-label">Preview</span>
        <span className="row-hint">Dock {String(preview.options["dock.size"])} px · {String(preview.options["general.visibility"])} · Menu bar {String(preview.options["general.barVisibility"])} · {preview.options["island.on"] ? String(preview.options["island.style"]) : "Island off"}</span>
        {preview.screens.map((tiles, i) => <LayoutPreview key={i} tiles={tiles} screen={screens[i]} index={i} />)}
      </div>
      <div className="row-controls">
        <Button variant="tinted" disabled={busy} onClick={() => setPreview(undefined)}>Cancel</Button>
        <Button variant="filled" disabled={busy} onClick={() => perform("apply")}>Apply</Button>
      </div>
    </Row>}
    {(status || undo) && <Row>
      <span role="status" className="row-text">{status}</span>
      {undo && !preview && <Button variant="tinted" disabled={busy} onClick={() => perform("undo")}>Undo import</Button>}
    </Row>}
  </>;
}

export function FolderRows() {
  const [paths, setPaths] = useState(() => folderPaths(valueOf("dock.folders", [])));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => onSetting("dock.folders", v => setPaths(folderPaths(v))), []);
  async function change(remove?: string) {
    setBusy(true);
    setMessage("");
    try {
      if (remove) await write("dock.folders", paths.filter(p => p !== remove));
      else {
        const path = await invoke<string | null>("choose_folder");
        if (!path) return;
        if (paths.some(p => p.toLowerCase() === path.toLowerCase())) setMessage("This folder is already on your dock.");
        else await write("dock.folders", [...paths, path]);
      }
    } catch { setMessage("Couldn’t update your dock folders."); }
    finally { setBusy(false); }
  }
  return <>
    <Row><div className="row-text"><span className="row-label">Pinned folders</span>
      <span role="status" className="row-hint">{message || "Click a folder on the dock to see its files. Removing a shortcut leaves the folder on your PC."}</span></div>
      <Button variant="tinted" disabled={busy} onClick={() => change()}>Add folder…</Button>
    </Row>
    {paths.map(path => <Row key={path}>
      <div className="row-text"><span className="row-label">{folderName(path)}</span>
        <span className="row-hint" style={{ overflowWrap: "anywhere" }}>{path}</span></div>
      <Button variant="tinted" aria-label={"Remove " + folderName(path)} disabled={busy} onClick={() => change(path)}>Remove</Button>
    </Row>)}
  </>;
}

const symbols: Record<string, string> = { clock: "timer", player: "music", weather: "cloud-sun", stocks: "globe", photos: "photo", image: "photo", batteries: "battery", reminders: "check", notes: "clipboard" };
const names: Record<string, string> = { player: "Music", stocks: "Currencies", image: "Picture" };

function LayoutPreview({ tiles, screen, index }: { tiles: Preset["screens"][number]; screen?: Screen; index: number }) {
  if (!screen) return <span className="row-hint">Display {index + 1} is disconnected and will be skipped.</span>;
  const grid = gridOf(screen[1], screen[2]);
  const visible = settle(tiles.map((t, i) => ({ ...t, id: String(i) })), grid);
  return <div className="preset-screen">
    <span className="row-hint">Display {index + 1}{index === 0 && " · Main"} · {visible.length === tiles.length ? (tiles.length === 1 ? "1 widget" : tiles.length + " widgets") : visible.length + " of " + tiles.length + " widgets fit"}</span>
    <div className="preset-grid" style={{ gridTemplateColumns: "repeat(" + grid.cols + ", minmax(0, 1fr))",
      gridTemplateRows: "repeat(" + grid.rows + ", minmax(0, 1fr))" }}>
      {visible.map(t => {
        const [w, h] = SPANS[t.size];
        const label = names[t.kind] ?? t.kind[0].toUpperCase() + t.kind.slice(1);
        return <span key={t.id} title={label + " · " + t.size + " · " + t.style}
          style={{ gridColumn: (t.col + 1) + " / span " + w, gridRow: (t.row + 1) + " / span " + h }}>
          <Icon name={symbols[t.kind] ?? t.kind} /><span>{label}</span>
        </span>;
      })}
    </div>
  </div>;
}
