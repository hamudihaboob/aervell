import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { refresh, subscribe } from "./poll";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shares reads, pauses while hidden, and stops after the last widget leaves", async () => {
  const load = vi.fn(async () => "ok");
  const receive = vi.fn();
  const a = subscribe("shared", load, 100, receive);
  const b = subscribe("shared", load, 100, vi.fn());
  await vi.advanceTimersByTimeAsync(100);
  expect(load).toHaveBeenCalledTimes(2);
  expect(receive).toHaveBeenCalledTimes(2);
  a();
  Object.assign(document, { hidden: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(2);
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(load).toHaveBeenCalledTimes(3);
  b();
  await vi.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(3);
});

it("coalesces refreshes and discards a stale read after an edit", async () => {
  let finish!: (value: string) => void;
  const load = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const receive = vi.fn();
  const stop = subscribe("slow", load, 100, receive);
  refresh("slow");
  refresh("slow");
  await vi.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(1);
  finish("old");
  await vi.advanceTimersByTimeAsync(1);
  expect(load).toHaveBeenCalledTimes(2);
  expect(receive).not.toHaveBeenCalled();
  finish("new");
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).toHaveBeenCalledWith("new");
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("tries again soon after a failure, then goes back to its own pace", async () => {
  let online = false;
  const load = vi.fn(async () => { if (!online) throw new Error("offline"); return "ok"; });
  const receive = vi.fn();
  const stop = subscribe("offline", load, 600000, receive);
  await vi.advanceTimersByTimeAsync(5000);
  expect(load).toHaveBeenCalledTimes(2);
  online = true;
  await vi.advanceTimersByTimeAsync(10000);
  expect(receive).toHaveBeenCalledWith("ok");
  await vi.advanceTimersByTimeAsync(599999);
  expect(load).toHaveBeenCalledTimes(3);
  stop();
});
