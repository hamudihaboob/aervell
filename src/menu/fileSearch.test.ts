import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileSearch } from "./fileSearch";
import type { FileHit } from "./logic";

const hit = (name: string): FileHit => ({ name, path: name, folder: "", dir: false });

describe("file search", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("debounces", async () => {
    const run = vi.fn(async (q: string, seq: number) => [seq, [hit(q)]] as [number, FileHit[]]);
    const s = createFileSearch(run, () => {});
    s.query("b");
    await vi.advanceTimersByTimeAsync(100);
    s.query("bl");
    await vi.advanceTimersByTimeAsync(150);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("bl", 2);
  });

  it("drops_stale_answers", async () => {
    const resolvers: ((v: [number, FileHit[]]) => void)[] = [];
    const run = (_q: string, _seq: number) => new Promise<[number, FileHit[]]>((r) => resolvers.push(r));
    const got: (string | null)[] = [];
    const s = createFileSearch(run, (_q, hits) => got.push(hits ? hits[0].name : null));
    s.query("a");
    await vi.advanceTimersByTimeAsync(150);
    s.query("ab");
    await vi.advanceTimersByTimeAsync(150);
    resolvers[1]([2, [hit("new")]]);
    await vi.advanceTimersByTimeAsync(0);
    resolvers[0]([1, [hit("old")]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual(["new"]);
  });

  it("failure_hides_files", async () => {
    const got: unknown[] = [];
    const s = createFileSearch(() => Promise.reject(new Error("index off")), (q, hits) => got.push([q, hits]));
    s.query("x");
    await vi.advanceTimersByTimeAsync(150);
    expect(got).toEqual([["x", null]]);
  });

  it("empty_query_clears_without_running", async () => {
    const run = vi.fn();
    const got: unknown[] = [];
    const s = createFileSearch(run, (q, hits) => got.push([q, hits]));
    s.query("  ");
    await vi.advanceTimersByTimeAsync(200);
    expect(run).not.toHaveBeenCalled();
    expect(got).toEqual([["", null]]);
  });
});
