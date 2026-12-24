import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NetworkChip, networkZoom, readingSize } from "./Network";
import { allFeatures } from "../settings/features";

it("defaults to download with both directions on hover and no click", () => {
  const html = renderToStaticMarkup(<NetworkChip reading={{Rate:[3800000,460000]}} both={false} />);
  expect(html).not.toContain('title=');
  expect(html).toMatch(/class="network-reading"><div class="network-art"><div class="chip".*chip-glyph.*3.8<small>MB/);
  expect(html).toContain('role="tooltip"');
  expect(html).toContain('>Download<');
  expect(html).toContain('>Upload<');
  expect(html).toMatch(/network-detail.*Download<.*3.8<em>MB.*network-detail.*Upload<.*460<em>KB/);
  expect(html).toContain('aria-label="Download');
  expect(html.split('role="tooltip"')[0]).not.toContain(">460<");
  expect(html).not.toContain("tap");
  // The side widgets are hidden in the current dock layout.
  expect(allFeatures().some(f => f.id === "widgets.networkDisplay")).toBe(false);
});

it("shows stacked rates and distinguishes idle, offline and failed reads", () => {
  const html = renderToStaticMarkup(<NetworkChip reading={{Rate:[0,460000]}} both />);
  expect(html).toContain('class="network-reading network-both"');
  expect(html.split('role="tooltip"')[0]).toContain(">460<");
  expect(html).toContain("Download 0 KB/s");
  for (const reading of ["Waiting","Offline","Unavailable"] as const) {
    const markup = renderToStaticMarkup(<NetworkChip reading={reading} both />);
    expect(markup).not.toContain("0 KB/s");
    expect(markup).toContain("—");
  }
});

it("follows the middle icon distance curve and zoom setting", () => {
  expect(networkZoom(0, .3)).toBeCloseTo(.3);
  expect(networkZoom(38, .3)).toBeCloseTo(.3 * Math.exp(-.5));
  expect(networkZoom(-38, .3)).toBe(networkZoom(38, .3));
  expect(networkZoom(90, .3)).toBeLessThan(.02);
  expect(networkZoom(0, 0)).toBe(0);
});

it("sizes the artwork and type together without exceeding the chip space", () => {
  expect(readingSize(0)).toBe(1);
  expect(readingSize(.102)).toBeCloseTo(1.102);
  expect(readingSize(.6)).toBe(1.24);
});

it("animates the reading at layout resolution without bitmap transforms", () => {
  const networkCss = readFileSync(new URL("./network.css", import.meta.url), "utf8");
  expect(networkCss).not.toMatch(/transform:\s*scale\(/);
  expect(networkCss).toContain("zoom: var(--net-size)");
  // 165 ms, written once in src/ui/tokens.css.
  expect(networkCss).toContain("transition: --net-size calc(var(--d-zoom)");
  expect(readFileSync(new URL("../ui/tokens.css", import.meta.url), "utf8")).toContain("--d-zoom: 165ms;");
});
