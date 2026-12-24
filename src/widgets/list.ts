import { REAL_WIDGETS, type WidgetId } from "../settings/features";

/** The stock taskbar's corner, in its order: media, network, volume, battery, then the clock. */
export const DEFAULT_WIDGETS: WidgetId[] = ["widget.now-playing", "widget.network", "widget.volume", "widget.battery", "widget.clock"];

const known = new Set<string>(REAL_WIDGETS);

/** The saved `widgets.list` as real widget ids in order: unknown ids and repeats dropped; unset gives the default. */
export function widgetList(v: unknown): WidgetId[] {
  if (!Array.isArray(v)) return DEFAULT_WIDGETS;
  return [...new Set(v.filter((id): id is WidgetId => typeof id === "string" && known.has(id)))];
}

/** The list to save: `next`, then the saved ids no longer offered (kept on disk for when they are rebuilt). */
export function keepRemoved(saved: unknown, next: WidgetId[]): string[] {
  const old = Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string" && !known.has(id)) : [];
  return [...next, ...old];
}
