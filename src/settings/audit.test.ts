import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", {});
const { APPLIED, real } = await import("./actions");
const { COMMANDS, HANDLED_IN_UI } = await import("./commands");
const { allFeatures } = await import("./features");

/** Ids not built yet; each task of the no-placeholders plan removes its own. Must end empty. */
const PENDING = new Set<string>([
]);

const features = allFeatures();

describe("no placeholders", () => {
  it("every_feature_is_applied_handled_or_unavailable", () => {
    const loose = features.filter((f) => !PENDING.has(f.id)
      && !(APPLIED.has(real(f.id)) || f.id in COMMANDS || HANDLED_IN_UI.has(f.id) || !!f.unavailable));
    expect(loose.map((f) => f.id)).toEqual([]);
  });

  it("pending_ids_are_real", () => {
    const ids = new Set(features.map((f) => f.id));
    expect([...PENDING].filter((id) => !ids.has(id))).toEqual([]);
  });
  it("no_placeholder_path_left", async () => {
    const actions = await import("./actions");
    expect("onPlaceholder" in actions).toBe(false);
    const heard: string[] = [];
    const off = actions.onSay((t) => heard.push(t));
    actions.run("no.such.setting", true);
    off();
    expect(heard).toEqual([]);
  });
});

describe("strip-down", () => {
  // Rebuild item 3 brought the Dock page back.
  // Rebuild item 4 moved Keys to its own page.
  it("only exposes the current settings and their first-launch defaults", async () => {
    const {preferences}=await import("./features");
    expect(preferences()).toEqual({
      "general.visibility":"Always", "general.launchAtSignIn":true, "general.batterySaver":"Automatic", "dock.snap":true, "menu.captures":false, "general.clock":"12-hour", "general.earPause":true,
      "dock.special":"Windows", "dock.size":56, "general.edge":4,
      // Desktop widgets (2026-12-20): the Weather city, temperature unit and currency pairs.
      "desk.weatherCity":undefined, "desk.tempUnit":"Celsius", "desk.rates":undefined,
      // What widget glass shows of a moving wallpaper (2026-12-23).
      "desk.wallpaper":"Live", "desk.fpsMode":"Manual", "desk.fps":30,
      "general.menuSwitch":"Click", "general.barVisibility":"Automatic", "general.barBackground":"Adaptive", "dock.genie":false,
      // Dynamic Island (2026-12-22): an option, off until the person turns it on.
      "island.on":false, "island.style":"Island", "island.calendar":undefined,
      // Our lock screen (2026-12-23): idle opening is off until the person picks a time.
      "lock.idle":"Off", "lock.exit":"Lock PC", "lock.glassClock":true
    });
  });
  it("removed_settings_are_gone", () => {
    const gone = /^(appearance|calendar|accounts|integrations|automations|modules|recipes|advanced|report|wizard|weather)\.|^general\.(taskbar|language|reportBug|windowAnimation)$/;
    expect(features.map((f) => f.id).filter((id) => gone.test(id))).toEqual([]);
    expect([...APPLIED].filter((id) => gone.test(id))).toEqual([]);
  });
  it("only_the_core_widgets_are_real", async () => {
    const { REAL_WIDGETS } = await import("./features");
    expect([...REAL_WIDGETS].sort()).toEqual(["widget.battery", "widget.clock", "widget.network", "widget.now-playing", "widget.volume"]);
  });
  // An upgraded settings file still holds these keys: the dock must not read them.
  it("dock_ignores_removed_settings", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/App.tsx", "src-tauri/src/main.rs"]) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/"(general\.taskbar|general\.language|appearance\.[a-zA-Z]+)"/);
    }
  });
});

it("reset preserves pins and custom order and restores hidden preferences", async () => {
  const {run, valueOf, resetPreferences}=await import("./actions");
  const {preferences}=await import("./features");
  const pins={app:{name:"App",path:"app.exe"}};
  run("dock.pins",pins,{preview:true});
  run("dock.order",["app"],{preview:true});
  run("dock.genie",true,{preview:true});
  run("dock.size",90,{preview:true});
  run("general.visibility","Peek",{preview:true});
  await resetPreferences(preferences());
  expect(valueOf("dock.pins",{})).toEqual(pins);
  expect(valueOf("dock.order",[])).toEqual(["app"]);
  expect(valueOf("widgets.appOrder","")).toBe("Custom");
  expect(valueOf("dock.genie",true)).toBe(false);
  expect(valueOf("dock.size",0)).toBe(56);
  expect(valueOf("general.visibility","")).toBe("Always");
});

it("links to Discord and GitHub, and to the donation page only once there is one", async () => {
  const { SUPPORT_URL } = await import("./features");
  const ids = features.map((f) => f.id);
  expect(ids).toContain("general.discord");
  expect(ids).toContain("general.github");
  expect(ids.includes("general.coffee")).toBe(!!SUPPORT_URL);
});

// The settings window's panes (MacShell's grouped sidebar).
it("groups the panes and finds them by name, setting or hint", async () => {
  const { PAGES, searchPages } = await import("./features");
  expect(PAGES.map((p) => [p.id, p.group])).toEqual([["general", 1], ["presets", 1], ["dock", 2], ["menubar", 2], ["widgets", 3]]);
  const ids = (q: string) => searchPages(q).map((p) => p.id);
  expect(ids("")).toEqual(["general", "presets", "dock", "menubar", "widgets"]);
  expect(ids("fahrenheit")).toEqual(["widgets"]);
  expect(ids("GENIE")).toEqual(["dock"]);
  expect(ids("screenshots")).toEqual(["general"]);
  expect(ids("hover")).toEqual(["menubar"]);
  expect(ids("no such thing")).toEqual([]);
});
