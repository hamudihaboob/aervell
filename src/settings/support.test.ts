import { expect, it, vi } from "vitest";
import { checkRelease, diagnostics, newer, version } from "./support";

it("offers only newer stable releases and rejects malformed tags", () => {
  expect(newer("v0.0.10", "0.0.9")).toBe(true);
  expect(newer("1.0.0", "0.9.9")).toBe(true);
  expect(newer("v0.0.3", "0.0.3")).toBe(false);
  expect(newer("v0.0.2", "0.0.3")).toBe(false);
  for (const tag of ["v0.0.4-beta", "bad", "1.2", "1.2.3/evil"]) expect(() => newer(tag, "0.0.3")).toThrow();
});

it("requests only public release metadata and handles unavailable GitHub", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ tag_name: "v9.0.0" }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect(await checkRelease(request)).toBe("9.0.0");
  expect(request).toHaveBeenCalledWith("https://api.github.com/repos/hamudihaboob/aervell/releases/latest",
    expect.objectContaining({ credentials: "omit", referrerPolicy: "no-referrer" }));
  await expect(checkRelease(request)).rejects.toThrow();
});

it("copies only version, pixel sizes and scaling, even when monitor names are available", () => {
  const screen = { name: "private", size: { width: 1920, height: 1080 }, scaleFactor: 1.25 };
  expect(diagnostics([screen])).toBe(`Aervell ${version}\nDisplay 1 — 1920×1080 at 125%`);
});
