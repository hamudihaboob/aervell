import { expect, it } from "vitest";
import { currentLine, ownLyrics, parseLrc, positionAt } from "./lyrics";

it("reads time tags, several per line, in order, without credits", () => {
  expect(parseLrc("[00:12.50]Second\n[00:01.00][01:02]Chorus\nno tag\n[00:00.10]Composer: Someone\n[00:20.00]")).toEqual([
    { t: 1, text: "Chorus" }, { t: 12.5, text: "Second" }, { t: 20, text: "" }, { t: 62, text: "Chorus" }]);
});

it("runs the clock on while playing and stays inside the track", () => {
  const m = { playing: true, position: 10, length: 100, at: 1000 };
  expect(positionAt(m, 3000)).toBe(12);
  expect(positionAt({ ...m, playing: false }, 3000)).toBe(10);
  expect(positionAt(m, 1e9)).toBe(100);
  expect(positionAt({ ...m, length: 0 }, 3000)).toBe(0);
});

it("lights a line a hair early and none before the first", () => {
  const lines = [{ t: 5, text: "a" }, { t: 8, text: "b" }];
  expect([4, 4.8, 7, 8, 99].map(p => currentLine(lines, p))).toEqual([-1, 0, 0, 1, 1]);
});

it("moves all lines by the file's own offset", () => {
  expect(parseLrc("[offset:+500]\n[00:10.00]A")).toEqual([{ t: 9.5, text: "A" }]);
});

it("tracks playback speed, pause and seeking from the latest reported position", () => {
  const m = { playing: true, position: 10, length: 60, at: 1000, rate: 1.5 };
  expect(positionAt(m, 3000)).toBe(13);
  expect(positionAt({ ...m, playing: false }, 3000)).toBe(10);
  expect(positionAt({ ...m, position: 3, at: 2500, rate: 0.5 }, 3000)).toBe(3.25);
});

it("own files bring lyrics with or without times", () => {
  expect(ownLyrics("[00:02.00]Two\n[00:01.00]One")).toEqual({ status: "synced", lines: [{ t: 1, text: "One" }, { t: 2, text: "Two" }] });
  expect(ownLyrics("One\r\nTwo")).toEqual({ status: "plain", lines: [{ t: -1, text: "One" }, { t: -1, text: "Two" }] });
});
