import { describe, expect, it } from "vitest";
import {
  ACTIONS, calc, cleanPins, convert, countLaunch, flat, groupResults, isPackaged, rankApps, spotResults, isTypingKey, keepSelection, matchSettings, nextIndex, pinnedView, relTime,
  togglePin, webUrl, type FileHit,
} from "./logic";

const app = (name: string) => ({ name, path: `shell:AppsFolder\\${name}` });
it("keeps the screen saver out of Windows lock actions", () => {
  expect(matchSettings("lock", ACTIONS).map(a => a.uri)).toEqual(["power:lock"]);
  expect(matchSettings("screensaver", ACTIONS).map(a => a.uri)).toEqual(["studio:lock"]);
});
const file = (name: string): FileHit => ({ name, path: `C:\\d\\${name}`, folder: "C:\\d", dir: false });
const titles = (q: string, apps: { name: string; path: string }[], files: FileHit[] | null) =>
  groupResults(q, apps, files).map((g) => g.title);

describe("search results", () => {
  it("best_match_prefers_app", () => {
    const g = groupResults("blue", [app("Blender")], null);
    expect(g.map((x) => x.title)).toEqual(["Top Hit", "System Settings", "Web"]);
    expect(g[0].hits[0].name).toBe("Blender");
    expect(g[1].hits.map((h) => h.name)).toContain("Bluetooth and devices");
  });
  it("best_match_falls_to_setting_then_file", () => {
    expect(titles("zzqq", [], [file("zzqq.txt")])).toEqual(["Top Hit", "Web"]);
    expect(groupResults("zzqq", [], [file("zzqq.txt")])[0].hits[0].kind).toBe("file");
    expect(titles("zzqq", [], null)).toEqual(["Web"]);
    expect(groupResults("display", [], null)[0].hits[0].kind).toBe("setting");
  });
  it("group_caps", () => {
    const apps = Array.from({ length: 9 }, (_, i) => app(`App ${i}`));
    const files = Array.from({ length: 9 }, (_, i) => file(`f${i}.txt`));
    const g = groupResults("zzqq", apps, files);
    expect(g.find((x) => x.title === "Top Hit")!.hits).toHaveLength(1);
    expect(g.find((x) => x.title === "Applications")!.hits).toHaveLength(5);
    expect(g.find((x) => x.title === "Documents")!.hits).toHaveLength(5);
  });
  it("spotlight_modes_narrow_results", () => {
    expect(groupResults("sleep", [], null)[0].hits[0].path).toBe("power:sleep");
    expect(groupResults("lock", [], null, "actions")[0].hits.map((h) => h.path)).toEqual(["power:lock"]);
    expect(groupResults("restart", [app("Restart helper")], null, "actions")[0].hits[0].path).toBe("power:restart");
    expect(groupResults("zzqq", [app("zzqq")], [file("zzqq.txt")], "files").map((g) => g.title)).toEqual(["Documents"]);
    expect(groupResults("zzqq", [], null, "files")).toEqual([]);
  });
  it("settings_match_word_prefix", () => {
    expect(matchSettings("dev").map((p) => p.name)).toContain("Bluetooth and devices");
    expect(matchSettings("xyz")).toEqual([]);
    expect(matchSettings("s").length).toBeLessThanOrEqual(4);
  });
  it("keeps_selection_when_files_arrive", () => {
    const before = flat(groupResults("zzqq", [app("zzqq app")], null));
    const web = before[before.length - 1];
    expect(web.kind).toBe("web");
    const after = flat(groupResults("zzqq", [app("zzqq app")], [file("a"), file("b"), file("c")]));
    expect(keepSelection(web, after)).toBe(after.length - 1);
    expect(keepSelection({ kind: "file", name: "gone", path: "nope" }, after)).toBe(0);
    expect(keepSelection(undefined, after)).toBe(0);
  });
  it("next_index_clamps", () => {
    expect(nextIndex(0, -1, 3)).toBe(0);
    expect(nextIndex(2, 1, 3)).toBe(2);
    expect(nextIndex(1, 1, 3)).toBe(2);
    expect(nextIndex(0, 1, 0)).toBe(0);
  });
  it("web_url_encodes", () => {
    expect(webUrl("a&b #c")).toBe("https://www.bing.com/search?q=a%26b%20%23c");
  });
});

describe("menu helpers", () => {
  it("rel_time_labels", () => {
    const now = new Date(2026, 11, 8, 12, 0).getTime();
    expect(relTime(now - 30_000, now)).toBe("Just now");
    expect(relTime(now - 12 * 60_000, now)).toBe("12 min ago");
    expect(relTime(now - 3 * 3_600_000, now)).toBe("3 hr ago");
    expect(relTime(new Date(2026, 11, 7, 18, 0).getTime(), now)).toBe("Yesterday");
    expect(relTime(new Date(2026, 11, 6, 9, 0).getTime(), now, "en-US")).toBe("Dec 6");
  });
  it("pins_toggle_and_clean", () => {
    expect(togglePin(["a"], "b")).toEqual(["a", "b"]);
    expect(togglePin(["a", "b"], "a")).toEqual(["b"]);
    expect(cleanPins(["a", "a", 3, "b"])).toEqual(["a", "b"]);
    expect(cleanPins("x")).toEqual([]);
  });
  it("pinned_view_skips_unknown", () => {
    expect(pinnedView(["x", "a"], [{ name: "A", path: "a" }])).toEqual([{ name: "A", path: "a" }]);
  });
  it("packaged_paths", () => {
    expect(isPackaged("shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App")).toBe(true);
    expect(isPackaged("shell:AppsFolder\\{6D809377-6AF0-444B-8957-A3773F02200E}\\app.exe")).toBe(false);
    expect(isPackaged("C:\\a!b.lnk")).toBe(false);
  });
  it("typing_key", () => {
    const k = (key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) =>
      isTypingKey({ key, ctrlKey: false, altKey: false, metaKey: false, ...mods });
    expect(k("a")).toBe(true);
    expect(k(" ")).toBe(true);
    expect(k("a", { ctrlKey: true })).toBe(false);
    expect(k("Enter")).toBe(false);
  });
});

describe("spotlight home search", () => {
  it("ranks_apps_by_match_then_usage", () => {
    const apps = [app("Notes Pro"), app("Notepad"), app("My Notes"), app("Keynote")];
    expect(rankApps("note", apps).map((a) => a.name)).toEqual(["Notepad", "Notes Pro", "My Notes", "Keynote"]);
    const used = countLaunch(countLaunch({}, apps[0].path), apps[0].path);
    expect(rankApps("note", apps, { ...used, [apps[0].path]: 30 })[0].name).toBe("Notes Pro");
    expect(rankApps(" ", apps)).toEqual([]);
  });
  it("calculates_arithmetic_only", () => {
    expect(calc("2+3*4")).toBe(14);
    expect(calc("(1+2)/4")).toBe(.75);
    expect(calc("=7%3")).toBe(1);
    expect(calc("6x7")).toBe(42);
    expect(calc("-3+5")).toBe(2);
    expect(calc("1/0")).toBeNull();
    expect(calc("note")).toBeNull();
    expect(calc("2+")).toBeNull();
  });
  it("converts_units", () => {
    expect(convert("5 km to mi")!.value).toBeCloseTo(3.10686, 4);
    expect(convert("212 f in c")!.value).toBeCloseTo(100);
    expect(convert("0 c to f")!.value).toBeCloseTo(32);
    expect(convert("5 kg to km")).toBeNull();
  });
  it("lists_answer_apps_windows_actions_settings_files_web", () => {
    const r = spotResults("2*21", { apps: [], windows: [], files: null });
    expect(r[0]).toMatchObject({ kind: "calc", name: "42", path: "42" });
    const kinds = spotResults("sleep", { apps: [app("Sleepy")], windows: [{ name: "sleep notes - Notepad", hwnd: 7 }], files: [file("sleep.txt")] }).map((h) => h.kind);
    expect(kinds).toEqual(["app", "window", "action", "setting", "file", "web"]);
    expect(spotResults("42", { apps: [], windows: [], files: null })[0].kind).toBe("web");
  });
});
