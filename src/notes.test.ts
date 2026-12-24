import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ago, dismiss, readNotes, recentNotes } from "./notes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("shares an in-flight notification read and expires the snapshot after one poll", async () => {
  vi.useFakeTimers();
  try {
    const list = { access: "allowed", items: [{ id: 1 }, { id: 2 }] };
    vi.mocked(invoke).mockResolvedValueOnce(list);
    await Promise.all([readNotes(), readNotes()]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(recentNotes()).toEqual(list);
    vi.advanceTimersByTime(2001);
    expect(recentNotes()).toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it("does not restore dismissed notifications from an older read", async () => {
  let resolve!: (value: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValueOnce(undefined);
  const pending = readNotes();
  await dismiss();
  resolve({ access: "allowed", items: [{ id: 1 }] });
  await pending;
  expect(recentNotes()?.items).toEqual([]);
});

describe("ago", () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime();
  it("says now under a minute", () => {
    expect(ago(now - 59_000, now, "en-US")).toBe("now");
    expect(ago(now + 5_000, now, "en-US")).toBe("now");
  });
  it("counts minutes, then hours", () => {
    expect(ago(now - 2 * 60_000, now, "en-US")).toBe("2m");
    expect(ago(now - 59 * 60_000, now, "en-US")).toBe("59m");
    expect(ago(now - 3 * 3_600_000, now, "en-US")).toBe("3h");
  });
  it("shows the date past a day", () => {
    expect(ago(new Date(2026, 11, 6, 9, 0).getTime(), now, "en-US")).toBe("Dec 6");
  });
});
