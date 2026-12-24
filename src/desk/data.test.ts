import { expect, it } from "vitest";
import { addReminder, asPlace, change, clockTime, condition, coverTint, dayLabel, hourLabel, editReminder, parseReminders, placeLabel, plainNotes, signed, sparkPath, toggleReminder } from "./data";
import { batteryState, pairs, RATES } from "./Extras";
import { findCities, parseCities } from "./places";

it("reads, ticks and adds reminders as Markdown task lines", () => {
  const t = "# List\n- [ ] Milk\n- [x] Bread\nnot a task\n* [X] Eggs";
  expect(parseReminders(t)).toEqual([
    { line: 1, done: false, text: "Milk" }, { line: 2, done: true, text: "Bread" }, { line: 4, done: true, text: "Eggs" }]);
  expect(toggleReminder(t, 1)).toContain("- [x] Milk");
  expect(toggleReminder(t, 2)).toContain("- [ ] Bread");
  expect(toggleReminder("- [x] Copy [ ]", 0)).toBe("- [ ] Copy [ ]");
  expect(toggleReminder(t, 3)).toBe(t);
  expect(addReminder("- [ ] A", " B ")).toBe("- [ ] A\n- [ ] B\n");
  expect(addReminder("x\n", "  ")).toBe("x\n");
});

it("shows notes without heading marks", () => {
  expect(plainNotes("# Notes\n\n## Sub\ntext")).toBe("Notes\n\nSub\ntext");
});

it("draws a sparkline across the box and formats changes", () => {
  const d = sparkPath([1, 3, 2], 2, 100, 20);
  expect(d.startsWith("M0.0 ")).toBe(true);
  expect(d).toContain("L100.0 ");
  expect(sparkPath([1], 0, 100, 20)).toBe("");
  expect(signed(change(102, 100))).toBe("+2.00%");
  expect(signed(change(99, 100))).toBe("-1.00%");
});

it("maps weather codes, units and track times", () => {
  expect(condition(0, true)).toEqual({ text: "Sunny", kind: "sun" });
  expect(condition(1, false)).toEqual({ text: "Mostly Clear", kind: "moon" });
  expect(condition(2, false).kind).toBe("partlyNight");
  expect(condition(63, true).text).toBe("Rain");
  expect(condition(99, true).kind).toBe("storm");
  expect(condition(42, true)).toEqual({ text: "Cloudy", kind: "cloud" });
  expect(hourLabel("2026-12-20T14:00", true)).toBe("Now");
  expect(hourLabel("2026-12-20T00:00", false)).toBe("12AM");
  expect(hourLabel("2026-12-20T14:00", false)).toBe("2PM");
  expect(dayLabel("2026-12-20", 0)).toBe("Today");
  expect(dayLabel("2026-12-21", 1)).toBe("Mon");
  expect(coverTint([255, 0, 0, 255, 255, 0, 0, 255])).toEqual({ h: 0, s: 1 });
  expect(coverTint([0, 0, 255, 255])?.h).toBe(240);
  expect(clockTime(65)).toBe("1:05");
  expect(clockTime(3725)).toBe("1:02:05");
});

it("currency pairs come from what was typed", () => {
  expect(pairs("eur/usd, AAPL gbp/chf")).toEqual(["EUR/USD", "GBP/CHF"]);
  expect(pairs("AAPL")).toEqual(RATES);
});

const CITIES = [
  "Paris\tÎle-de-France\tFR\t48.853\t2.349\tEurope/Paris\tParigi",
  "Munich\tBavaria\tDE\t48.137\t11.575\tEurope/Berlin\tMünchen",
  "Vienna\tVienna\tAT\t48.208\t16.372\tEurope/Vienna\tBath Town",
  "Gießen\tHesse\tDE\t50.587\t8.678\tEurope/Berlin\t",
  "Bathinda\tPunjab\tIN\t30.207\t74.948\tAsia/Kolkata\t",
  "Bath\tEngland\tGB\t51.379\t-2.364\tEurope/London\t",
  "Paris\tTexas\tUS\t33.661\t-95.556\tAmerica/Chicago\t"].join("\n");

it("cities are found by any spelling and narrowed by region or country", () => {
  const all = parseCities(CITIES), names = (q: string) => findCities(all, q).map(p => p.name);
  expect(names("munchen")).toEqual(["Munich"]);
  expect(names("Giessen")).toEqual(["Gießen"]);
  expect(names("bath")).toEqual(["Bath", "Bathinda", "Vienna"]);
  expect(findCities(all, "Paris, tex").map(p => p.tz)).toEqual(["America/Chicago"]);
  expect(names("p")).toEqual([]);
});

it("weather places keep region and country apart", () => {
  const list = findCities(parseCities(CITIES), "paris");
  expect(list.map(placeLabel)).toEqual(["Paris, Île-de-France, France", "Paris, Texas, United States"]);
  expect(placeLabel({ name: "Singapore", admin1: "Singapore", country: "Singapore", lat: 1, lon: 1 })).toBe("Singapore, Singapore");
  expect(asPlace(list[1])).toEqual(list[1]);
  expect(asPlace("Paris")).toBeNull();
  expect(asPlace({ name: "x", lat: "1", lon: 2 })).toBeNull();
});

it("reminders retype in place and an empty line deletes", () => {
  const t = "# Reminders\n- [x] Milk\n- [ ] Bread\n";
  expect(editReminder(t, 1, " Oat milk ")).toBe("# Reminders\n- [x] Oat milk\n- [ ] Bread\n");
  expect(editReminder(t, 2, "")).toBe("# Reminders\n- [x] Milk\n");
  expect(editReminder(t, 0, "x")).toBe(t);
});

it("reads and edits a reminders file with Windows line endings", () => {
  const file = "# List\r\n- [ ] Milk\r\n- [x] Bread\r\n";
  expect(parseReminders(file).map(r => r.text)).toEqual(["Milk", "Bread"]);
  expect(editReminder(file, 1, "Tea")).toBe("# List\r\n- [ ] Tea\r\n- [x] Bread\r\n");
  expect(editReminder(file, 1, "")).toBe("# List\r\n- [x] Bread\r\n");
});

it("lists_each_airpod_and_the_case", () => {
  const b = { name: "AirPods", pct: 50, charging: false, kind: "headphones" };
  expect(batteryState({ ...b, parts: [["Left", { pct: 50, charging: false }], ["Case", { pct: 80, charging: true }]] })).toBe("Left 50% · Case ⚡80%");
  expect(batteryState({ ...b, parts: [] })).toBe("");
});
