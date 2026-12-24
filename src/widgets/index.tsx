import type { ComponentType } from "react";
import type { WidgetId } from "../settings/features";
import Battery from "./Battery";
import Clock from "./Clock";
import NowPlaying from "./NowPlaying";
import Network from "./Network";
import { Volume } from "./System";
import { widgetList } from "./list";
import type { WidgetProps } from "./seg";

/** Each real widget's component. */
const REGISTRY: Record<WidgetId, ComponentType<WidgetProps>> = {
  "widget.clock": Clock,
  "widget.network": Network,
  "widget.volume": Volume,
  "widget.battery": Battery,
  "widget.now-playing": NowPlaying,
};

/** The left pill: the saved `widgets.list`, in order. */
export function WidgetHost({ settings, pill }: { settings: WidgetProps["settings"]; pill: string }) {
  const ids = widgetList(settings["widgets.list"]);
  if (!ids.length) return null;
  return (
    <div className={`${pill} widgets`}>
      {ids.map((id) => { const W = REGISTRY[id]; return <W key={id} settings={settings} />; })}
    </div>
  );
}
