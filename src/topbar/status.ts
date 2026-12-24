/** The menus the menu bar opens, each a kind of the shared panel (src/panel). */
export type MenuKind = import("./menus").Left | "tray" | "wifi" | "volume" | "quick" | "calendar";

/** The network symbol: Wi-Fi, the cable on a PC without Wi-Fi, or offline. */
export function wifiIcon(s: { wifi: boolean | null; ethernet: boolean } | null): string {
  if (!s) return "wifi";
  if (s.wifi === null) return s.ethernet ? "ethernet" : "offline";
  return s.wifi ? "wifi" : "offline";
}

/** The speaker symbol, crossed out when muted or at zero. */
export function volumeIcon(v: [number, boolean] | null): string {
  return v && (v[1] || v[0] === 0) ? "volume-off" : "volume";
}
