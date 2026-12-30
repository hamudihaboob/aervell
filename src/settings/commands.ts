// Buttons and settings whose work is a backend call, by feature id. run() (actions.ts) looks here first.
import { invoke } from "@tauri-apps/api/core";
import { DISCORD_URL, GITHUB_URL, SUPPORT_URL } from "./features";

const call = (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args).catch((e) => console.error(cmd, e));

export const COMMANDS: Record<string, (v?: unknown) => unknown> = {
  "general.storage": () => call("system_action", { what: "storage" }),
  "general.discord": () => call("launch", { path: DISCORD_URL }),
  "general.github": () => call("launch", { path: GITHUB_URL }),
  "general.coffee": () => SUPPORT_URL && call("launch", { path: SUPPORT_URL }),
  "general.licences": () => call("open_licences"),
  "menu.lock": () => call("power", { what: "lock" }),
  "lock.open": () => call("lock_open"),
  "menu.sleep": () => call("power", { what: "sleep" }),
};

/** Ids a window handles itself: Settings.tsx moves between its own screens; the Win menu confirms
 *  Restart, Shut down and Sign out with a second click. */
export const HANDLED_IN_UI = new Set(["widgets.add", "menu.restart", "menu.shutdown", "menu.signout", "general.updates", "general.report", "desktop.presets"]);
