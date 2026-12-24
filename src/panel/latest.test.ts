import { describe, expect, it } from "vitest";
import { latest } from "./latest";

describe("latest", () => {
  it("sends one value at a time and only the newest one waiting", async () => {
    const sent: number[] = [];
    let release!: () => void;
    const send = (v: number) => { sent.push(v); return new Promise<void>((r) => { release = r; }); };
    const run = latest(send);
    run(1); run(2); run(3);
    expect(sent).toEqual([1]);
    release(); await Promise.resolve(); await Promise.resolve();
    expect(sent).toEqual([1, 3]);
    release(); await Promise.resolve(); await Promise.resolve();
    expect(sent).toEqual([1, 3]);
  });
});
