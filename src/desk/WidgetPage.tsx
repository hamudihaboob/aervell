import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { followSettings } from "../design";
import { timeFormat, type Settings } from "../settings-bar";
import Gallery from "./Gallery";
import { pairs } from "./Extras";
import { add, gridOf, keepOverflow, settle, storedWidgets, type Placed } from "./layout";
import { weatherWhere } from "./data";
import "./gallery.css";

type Display = [string, number, number];

export default function WidgetPage() {
  const [display, setDisplay] = useState<Display | null>(null);
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  useEffect(() => {
    void invoke<Display | null>("widget_display").then(d => {
      if (d) setDisplay(d);
      else setError("Display unavailable. Reopen Control Center.");
    }, e => setError(String(e)));
    const settings = followSettings(setSettings);
    void invoke("desk_edit", { on: true }).catch(e => setError(String(e)));
    return () => {
      settings.dispose();
      void invoke("desk_edit", { on: false });
    };
  }, []);
  // The host measures before either IPC reply. Keep the final footprint
  // from that first layout so the right edge stays anchored throughout.
  if (!display || !settings) return <div className="gallery" aria-busy={!error}>
    {error && <small role="alert">{error}</small>}
  </div>;
  const [device, w, h] = display;
  const key = "desk.widgets." + device;
  const grid = gridOf(w, h);
  const list = storedWidgets(settings[key], grid);
  const shown = settle(list, grid);
  const write = (id: string, value: unknown) => {
    setSettings(old => ({ ...old, [id]: value }));
    void invoke("set_setting", { id, value }).catch(e => setError(String(e)));
  };
  const save = (next: Placed[]) => write(key, keepOverflow(list, shown, next));
  return <div className="gallery" aria-label="Desktop widgets">
    <Gallery overflow={list.length - shown.length}
      city={weatherWhere(settings)}
      fahrenheit={settings["desk.tempUnit"] === "Fahrenheit"}
      symbols={pairs(settings["desk.rates"])}
      twelve={timeFormat(settings).hour12 ?? /^h1[12]$/.test(new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle ?? "")}
      onAdd={(kind, size, style) => {
        const next = add(shown, kind, size, grid);
        if (!next) return false;
        next[next.length - 1].style = style;
        save(next);
        return true;
      }} />
    {error && <small role="alert">{error}</small>}
  </div>;
}
