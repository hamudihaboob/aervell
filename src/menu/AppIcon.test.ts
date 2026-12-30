import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { preloadIcons } from "./AppIcon";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => new ArrayBuffer(8)) }));
vi.mock("../icon", () => ({ iconUrl: async () => "thumbnail" }));

it("shares one shell lookup across sizes and forgets removed apps", async () => {
  vi.stubGlobal("devicePixelRatio", 1);
  await preloadIcons(["one"], [44, 28]);
  await preloadIcons(["one"], [44, 28]);
  expect(invoke).toHaveBeenCalledTimes(1);
  await preloadIcons([], [44, 28]);
  await preloadIcons(["one"], [44, 28]);
  expect(invoke).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});
