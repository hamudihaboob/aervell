import { version } from "./support";
// Every feature the app UI shows, as data. A feature's `id` is the key its real handler will be
// registered under in actions.ts; the screens only read this file.
// Stripped down on 2026-12-08: features come back one
// at a time as they are rebuilt.

export type Control =
  | { kind: "toggle"; on?: boolean }
  | { kind: "choice"; options: string[]; value?: string }
  /** `scale`: the shown number is the saved value times this (roundness saves 0-26 and shows 0-100 %). */
  | { kind: "slider"; min: number; max: number; step?: number; value: number; unit?: string; scale?: number }
  | { kind: "swatches"; options: { name: string; color: string }[]; value?: string }
  | { kind: "field"; placeholder: string; type?: "text" | "url" | "number" }
  | { kind: "action"; button: string; tone?: "primary" | "danger" }
  /** A place searched by name and picked from a list (the Weather widget's location). */
  | { kind: "place" };

/** `unavailable`: shown disabled with this reason instead of pretending to work. `keys`: key caps shown before the label. */
export type Feature = { id: string; label: string; hint?: string; control: Control; unavailable?: string; keys?: string[] };
/** `empty` shows when a section has no features. */
export type Section = { title: string; features: Feature[]; empty?: { text: string; action: Feature }; filter?: boolean };
/** A sidebar pane. `group`: panes of one group sit together, a gap before the next. `icon` and `tint`: its badge. `keys`: extra search words. */
export type Page = { id: string; title: string; group: number; icon: string; tint: "gray" | "violet" | "sky" | "blue"; keys?: string; sections: Section[] };

const toggle = (id: string, label: string, hint?: string, on = false): Feature => ({ id, label, hint, control: { kind: "toggle", on } });
const choice = (id: string, label: string, options: string[], hint?: string): Feature => ({ id, label, hint, control: { kind: "choice", options, value: options[0] } });
const slider = (id: string, label: string, min: number, max: number, value: number, unit?: string, step?: number): Feature => ({ id, label, control: { kind: "slider", min, max, value, unit, step } });
const action = (id: string, label: string, button: string, hint?: string, tone?: "primary" | "danger"): Feature => ({ id, label, hint, control: { kind: "action", button, tone } });

export const SOON = "Coming later";
/** The donation page. While it is empty the row is not shown. */
export const SUPPORT_URL: string = "https://ko-fi.com/hamudihabibi";
/** Where bugs and ideas go. */
export const DISCORD_URL = "https://discord.gg/awU9CXXxne";
export const GITHUB_URL = "https://github.com/hamudihaboob/aervell";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Panes and grouping follow MacShell's settings window (MIT, (c) 2026 Rickky, github.com/0-ss/MacShell, MacShell/MacDock.qml panes).
// A section titled like its pane shows no header.
export const PAGES: Page[] = [
  { id: "general", title: "General", group: 1, icon: "pane-general", tint: "gray", keys: "startup sign in login screenshots recordings reset airpods ear detection lock music lyrics idle screensaver pin open source licences licenses credits discord github help support donate", sections: [
    { title: "General", features: [
      toggle("general.launchAtSignIn", "Launch at sign-in", undefined, true),
      toggle("menu.captures", "Visible in captures", "Include the dock and menus in screenshots and recordings."),
      choice("general.batterySaver", "Battery Saver", ["Automatic", "Always", "Off"], "Limit live glass and wallpaper sampling to 15 FPS. Automatic applies on battery or when Windows Energy saver is on."),
      choice("general.clock", "Time format", ["12-hour", "24-hour"], "12-hour shows AM and PM. Applies to the menu bar, Dock and widget clocks."),
      toggle("general.earPause", "Pause when an AirPod comes out", "Music plays again when you put it back.", true),
    ] },
    { title: "Screen Saver", features: [
      action("lock.open", "Clock, music and lyrics", "Show", "Your PC stays unlocked while the screen saver is visible. Press Win + L to lock Windows immediately. Lyrics come from your music files or matching .lrc files."),
      choice("lock.idle", "Show when idle", ["Off", "1 minute", "2 minutes", "5 minutes", "10 minutes", "15 minutes", "30 minutes"], "Not during fullscreen apps or while a video keeps the screen on."),
      toggle("lock.glassClock", "Glass clock", "The digits show the wallpaper through them. Off makes them white.", true),
      choice("lock.exit", "When it closes", ["Lock PC", "Desktop"], "Lock the PC with the normal Windows lock screen, which asks for your PIN or password, or go back to the desktop."),
    ] },
    { title: "About", features: [
      action("general.updates", `Aervell ${version}`, "Check for updates", "Check GitHub for a newer release."),
      action("general.report", "Report a bug", "Copy and open GitHub", "Copy the app version, display sizes and scaling. Paste them into a GitHub issue and review before posting."),
      action("general.discord", "Discord", "Open", "Ask questions, share ideas and report bugs."),
      action("general.github", "GitHub", "Open", "New versions and known problems."),
      ...(SUPPORT_URL ? [action("general.coffee", "Support Aervell", "Donate", "Aervell is free. A donation is voluntary and unlocks nothing.")] : []),
      action("general.licences", "Open source licences", "Show", "The people whose work is part of Aervell, and their licences."),
    ] },
  ] },
  { id: "presets", title: "Desktop Presets", group: 1, icon: "pane-appearance", tint: "violet", keys: "layout share backup appearance", sections: [
    { title: "Desktop Presets", features: [
      action("desktop.presets", "Desktop layout", "Save preset", "Save or import a .aervell file with dock, menu bar, Island and widget layout settings."),
    ] },
  ] },
  { id: "dock", title: "Desktop & Dock", group: 2, icon: "pane-dock", tint: "sky", keys: "icon size edge distance special genie animation minimize", sections: [
    { title: "Desktop & Dock", features: [
      choice("general.visibility", "Show dock", ["Always", "Smart hide", "Peek", "Only on desktop"], "Smart hide moves the dock away when a window overlaps it. Move to the screen edge to bring it back."),
      choice("dock.special", "Special icon", ["Windows", "Recycle Bin", "This PC", "Downloads"]),
      slider("dock.size", "Icon size", 32, 96, 56, "px"),
      slider("general.edge", "Distance from edge", 0, 32, 4, "px"),
    ] },
    { title: "Dock Folders", features: [
      action("dock.folders", "Pinned folders", "Add folder", "Open a folder from the dock to browse its contents."),
    ] },
    { title: "Experimental", features: [
      toggle("dock.snap", "Window snapping", "Hold Shift while dragging a window. Release the mouse over a layout near the top of the screen.", true),
      toggle("dock.genie", "Genie animation", "Animate windows into and out of the Dock. Shadows may flicker. Replaces Windows minimize and maximize animations while enabled."),
    ] },
  ] },
  { id: "menubar", title: "Menu Bar", group: 2, icon: "pane-menubar", tint: "blue", keys: "top bar island file shelf drag drop music timer notifications airpods downloads calendar appointment event ical click hover hide always automatic edge background adaptive blur clear maximized", sections: [
    { title: "Menu Bar", features: [
      choice("general.menuSwitch", "Switch between menus", ["Click", "Hover"]),
      choice("general.barVisibility", "Show menu bar", ["Automatic", "Always", "At top edge"], "Always reserves space above maximized apps. Fullscreen games and videos still hide the bar."),
      choice("general.barBackground", "Background when maximized", ["Adaptive", "Blurred", "Clear"], "Applies when Always is selected. Adaptive matches the app’s title bar."),
    ] },
    { title: "Island", features: [
      toggle("island.on", "Show island", "Music, a timer, controls, AirPods, downloads, volume and notifications at the top centre of each screen. Drop files or folders onto the island to keep them on the File Shelf until Aervell quits."),
      choice("island.style", "Shape", ["Island", "Notch"], "Island floats below the top edge. Notch hangs from it."),
      { id: "island.calendar", label: "Calendar link", hint: "Shows your next appointment. Paste your calendar’s private iCal link. In Google Calendar: Settings, your calendar, Secret address in iCal format. It is saved on this PC.", control: { kind: "field", type: "url", placeholder: "https://…/basic.ics" } },
    ] },
  ] },
  // MacShell's Widgets pane (MacDock.qml paneWidgets): Weather unit and location; ours adds the currency pairs.
  { id: "widgets", title: "Widgets", group: 3, icon: "pane-widgets", tint: "orange", keys: "desktop widgets weather temperature fahrenheit celsius city location place currencies currency exchange rates euro dollar wallpaper live still glass fps frame rate", sections: [
    { title: "Glass", features: [
      choice("desk.wallpaper", "Wallpaper behind glass", ["Live", "Still"], "Live follows animated wallpapers. Still keeps one picture to save power."),
      choice("desk.fpsMode", "Live wallpaper FPS", ["Manual", "Auto"], "Auto follows Wallpaper Engine’s saved FPS. If it’s unavailable, widgets use the manual limit."),
      slider("desk.fps", "Manual frame limit", 1, 60, 30, "FPS"),
    ] },
    { title: "Weather", features: [
      { id: "desk.tempUnit", label: "Temperature unit", hint: "Used by the Weather widget", control: { kind: "choice", options: ["Celsius", "Fahrenheit"], value: "Celsius" } },
      { id: "desk.weatherPlace", label: "Location", hint: "Search for a city and pick it from the list. Only the city’s coordinates are sent to Open-Meteo. Weather data by Open-Meteo.com. City list by GeoNames.", control: { kind: "place" } },
    ] },
    { title: "Currencies", features: [
      { id: "desk.rates", label: "Pairs", hint: "Separated by commas, up to 4 shown. Rates by the European Central Bank, new each working day.", control: { kind: "field", placeholder: "EUR/USD, EUR/GBP" } },
    ] },
  ] },
];

/** Panes whose name, search words, settings or hints contain the query (MacShell's sidebar filter). */
export function searchPages(query: string): Page[] {
  const q = query.trim().toLowerCase();
  if (!q) return PAGES;
  return PAGES.filter((p) => [p.title, p.keys ?? "", ...p.sections.flatMap((s) => [s.title, ...s.features.flatMap((f) => [f.label, f.hint ?? ""])])]
    .join(" ").toLowerCase().includes(q));
}

/** Defaults are derived from the same controls used on first launch. */
export function preferences() {
  return Object.fromEntries(PAGES.flatMap(p=>p.sections.flatMap(s=>s.features.map(({id,control})=>
    [id,control.kind==="toggle" ? !!control.on : "value" in control ? control.value : undefined]
  ))));
}

/** The Win menu's power actions. Lock and Sign out sit in the account menu, the rest in the footer. */
export const SYSTEM_MENU = {
  power: [action("menu.lock", "", "Lock"), action("menu.signout", "", "Sign out"), action("menu.sleep", "", "Sleep"),
    action("menu.restart", "", "Restart"), action("menu.shutdown", "", "Shut down")],
};

/** The widget picker's catalogue: the core set while the rest is reviewed one by one. */
export const WIDGETS: Record<string, string[]> = {
  System: ["Network", "Volume", "Battery"],
  Media: ["Now playing"],
  Time: ["Clock"],
};
export const widgetId = (name: string) => `widget.${slug(name)}`;
/** Widgets the dock really renders. */
export const REAL_WIDGETS = ["widget.clock", "widget.network", "widget.volume", "widget.battery", "widget.now-playing"] as const;
export type WidgetId = (typeof REAL_WIDGETS)[number];

/** Every feature on every screen (pages, their empty-state actions, the system menu). */
export function allFeatures(): Feature[] {
  const pages = PAGES.flatMap((p) => p.sections.flatMap((s) => [...s.features, ...(s.empty ? [s.empty.action] : [])]));
  return [...pages, ...SYSTEM_MENU.power];
}
