import { expect, it } from "vitest";
import { appointments, instant, untilLabel } from "./calendar";

const cal = (...events: string[]) => "BEGIN:VCALENDAR\r\n" + events.map(e => `BEGIN:VEVENT\r\n${e.trim().replace(/\n\s*/g, "\r\n")}\r\nEND:VEVENT\r\n`).join("") + "END:VCALENDAR\r\n";
const at = (s: string) => Date.parse(s), starts = (text: string, now: string, days = 7) => appointments(text, at(now), days * 86_400_000).map(e => new Date(e.start).toISOString().slice(0, 16));

it("reads times in UTC and in a named zone, across summer time", () => {
  expect(starts(cal("UID:a\nDTSTART:20261224T143000Z\nDTEND:20261224T150000Z\nSUMMARY:Dentist"), "2026-12-24T14:00Z")).toEqual(["2026-12-24T14:30"]);
  expect(instant(Date.UTC(2026, 11, 24, 14, 30), "Europe/Berlin")).toBe(at("2026-12-24T13:30Z"));
  expect(instant(Date.UTC(2026, 6, 24, 14, 30), "Europe/Berlin")).toBe(at("2026-07-24T12:30Z"));
  expect(instant(Date.UTC(2026, 9, 25, 4), "Europe/Berlin")).toBe(at("2026-10-25T03:00Z"));
  // A zone name Windows made up is this PC's own.
  expect(instant(Date.UTC(2026, 0, 2, 9), "W. Europe Standard Time")).toBe(new Date(2026, 0, 2, 9).getTime());
});

it("takes folded lines, escapes and a length, and leaves out all-day, cancelled and past ones", () => {
  const text = cal("UID:a\nDTSTART;TZID=\"Europe/London\":20261224T170000\nDURATION:PT30M\nSUMMARY;LANGUAGE=en:Call with Sam\\, then",
    "UID:b\nDTSTART;VALUE=DATE:20261225\nSUMMARY:Christmas", "UID:c\nSTATUS:CANCELLED\nDTSTART:20261224T180000Z\nSUMMARY:No",
    "UID:d\nDTSTART:20261224T080000Z\nDTEND:20261224T090000Z\nSUMMARY:Over\nBEGIN:VALARM\nTRIGGER:-PT5M\nEND:VALARM").replace("then", "th\r\n en");
  expect(appointments(text, at("2026-12-24T12:00Z"))).toEqual([{ id: "a/" + at("2026-12-24T17:00Z"), title: "Call with Sam, then", start: at("2026-12-24T17:00Z"), end: at("2026-12-24T17:30Z") }]);
});

it("repeats by the rule", () => {
  const series = (start: string, rule: string, more = "") => cal(`UID:r\nDTSTART:${start}\nDURATION:PT1H\nRRULE:${rule}\nSUMMARY:R${more}`);
  const days = (text: string, now: string, n?: number) => starts(text, now, n).map(s => s.slice(5, 10));
  expect(days(series("20200106T090000Z", "FREQ=WEEKLY;BYDAY=MO,WE"), "2026-12-21T00:00Z")).toEqual(["12-21", "12-23"]);
  expect(days(series("20261207T090000Z", "FREQ=WEEKLY;INTERVAL=2"), "2026-12-08T00:00Z", 20)).toEqual(["12-21"]);
  expect(days(series("20261220T090000Z", "FREQ=DAILY;COUNT=4"), "2026-12-22T00:00Z")).toEqual(["12-22", "12-23"]);
  expect(days(series("20261220T090000Z", "FREQ=DAILY;UNTIL=20261223T090000Z"), "2026-12-22T00:00Z")).toEqual(["12-22", "12-23"]);
  expect(days(series("20260101T090000Z", "FREQ=MONTHLY;BYDAY=-1TH"), "2026-12-21T00:00Z", 14)).toEqual(["12-31"]);
  expect(days(series("20260113T090000Z", "FREQ=MONTHLY;BYDAY=2TU"), "2026-12-01T00:00Z", 30)).toEqual(["12-08"]);
  expect(days(series("20260130T090000Z", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"), "2026-12-21T00:00Z", 14)).toEqual(["12-31"]);
  expect(days(series("20200131T090000Z", "FREQ=MONTHLY"), "2026-12-01T00:00Z", 60)).toEqual(["12-31"]);
  expect(days(series("20001224T090000Z", "FREQ=YEARLY"), "2026-12-21T00:00Z")).toEqual(["12-24"]);
  // Without one date, and with another moved to the evening.
  const text = series("20261220T090000Z", "FREQ=DAILY", "\nEXDATE:20261222T090000Z,20261223T090000Z") + cal("UID:r\nRECURRENCE-ID:20261224T090000Z\nDTSTART:20261224T200000Z\nSUMMARY:Later");
  expect(starts(text, "2026-12-22T00:00Z", 4)).toEqual(["2026-12-24T20:00", "2026-12-25T09:00"]);
});

it("keeps a series at its wall clock time over a summer time change", () => {
  const text = cal("UID:z\nDTSTART;TZID=Europe/Berlin:20261020T090000\nDURATION:PT1H\nRRULE:FREQ=DAILY\nSUMMARY:Z");
  expect(starts(text, "2026-10-24T00:00Z", 2)).toEqual(["2026-10-24T07:00", "2026-10-25T08:00"]);
});

it("says how long until it starts", () => {
  expect([untilLabel(11.2 * 60_000), untilLabel(12 * 60_000, true), untilLabel(60_000, true), untilLabel(0), untilLabel(120 * 60_000)])
    .toEqual(["in 12 min", "in 12 minutes", "in 1 minute", "now", "in 2 h"]);
});
