import { DockTile } from "./DockTile";
import { renderToStaticMarkup as render } from "react-dom/server";
import { expect, it } from "vitest";
import { BarTrigger } from "./BarTrigger";
import { SplitTile, Tile } from "./Controls";
import { dockScale, popupExit } from "./shellMotion";
import { timing } from "./tokens";

it("shares the native anchor and expanded state across both menu groups", () => {
  for (const kind of ["app","quick","calendar","tray"] as const) {
    const html = render(<BarTrigger kind={kind} active="quick" mode="Click" show={() => {}}>{kind}</BarTrigger>);
    expect(html).toContain('data-panel="' + kind + '"');
    expect(html).toContain('aria-expanded="' + (kind === "quick") + '"');
    expect(html).toContain('class="item');
  }
});

it("keeps the glyph and round control on one face, with text outside the transform", () => {
  const split = render(<SplitTile label="Wi-Fi" icon="wifi" on sub="Connected" onToggle={() => {}} more={() => {}} />);
  const wide = render(<Tile label="Focus" icon="moon" on wide onClick={() => {}} />);
  for (const html of [split,wide]) {
    expect(html).toContain('class="control-face"');
    expect(html).toContain('aria-pressed="true"');
    expect(html.indexOf("row-text")).toBeGreaterThan(html.indexOf("</svg>"));
  }
  expect(split.match(/<button/g)).toHaveLength(2);
  expect(render(<SplitTile label="Ethernet" icon="ethernet" sub="Connected" more={() => {}} />)).not.toContain('aria-pressed');
});

it("uses elapsed time for dock hover and snaps when motion is disabled", () => {
  const step = (x:number) => dockScale(x, 1.6, 8, false, 1);
  expect(step(step(1))).toBeCloseTo(dockScale(1,1.6,16,false,1), 8);
  expect(dockScale(1,1.6,16,false,0)).toBe(1.6);
  expect(dockScale(1.0001,1,16,true,1)).toBe(1);
});

it("matches close timers to the animation on each sheet", () => {
  expect(popupExit("controls", 2)).toBe(timing.close * 2);
  expect(popupExit("menu", 1)).toBe(timing.exit);
  expect(popupExit("controls", 0)).toBe(0);
});

it("keeps running dots outside the bouncing dock artwork", () => {
  const html = render(<DockTile running><span>Logo</span></DockTile>);
  expect(html).toContain('class="lift"><div class="body bare"><div class="art">');
  expect(html).toMatch(/<\/div><em><\/em>$/);
  expect(render(<DockTile running count={3} />)).toMatch(/<\/div><em><\/em><em><\/em>$/);
  expect(render(<DockTile count={0} />)).not.toContain("<em");
  expect(render(<DockTile layer="bin-art" />)).toContain('class="lift bin-art" aria-hidden="true"');
});

it("puts inline and compact icons inside the face sampled by the glass renderer", () => {
  for (const inline of [false, true]) {
    const html = render(<Tile inline={inline} label="Battery" icon="battery" onClick={() => {}} />);
    expect(html).toContain('<span class="control-face"><span class="round"><svg');
    expect(html).toContain('</svg></span></span><span class="tile-label">');
  }
});

it("uses the glass artwork for every Control Center footer action", () => {
  for (const icon of ["accessibility", "widgets", "settings"]) {
    const html = render(<Tile inline icon={icon} label={icon} onClick={() => {}} />);
    expect(html).toContain(`data-disc="${icon}"`);
    expect(html).toContain(SYMBOLS["cc-" + icon]);
    expect(decodeURIComponent(discSheet())).toContain(SYMBOLS["cc-" + icon]);
  }
});

it("paints round button backgrounds and symbols in one SVG coordinate frame", () => {
  const tile = render(<Tile label="Cast" icon="cast" onClick={() => {}} />);
  const row = render(<SplitTile label="Wi-Fi" icon="wifi" on sub="On" more={() => {}} />);
  expect(tile).toContain('data-disc="cast"');
  expect(row).toContain(SYMBOLS["mb-wifi"]);
  for (const icon of ["cast", "monitor", "leaf", "sunset"]) {
    const art = SYMBOLS["cc-" + icon];
    expect(art).toBeTruthy();
    expect(decodeURIComponent(discSheet())).toContain(art);
    expect(render(<Tile label={icon} icon={icon} onClick={() => {}} />)).toContain(art);
  }
  expect(render(<Tile label="Battery" icon="battery" onClick={() => {}} />)).not.toContain("data-disc=");
  for (const html of [tile,row]) {
    expect(html).toMatch(/<svg[^>]+><circle[^>]+><\/circle><g/);
    expect(html.match(/<svg/g)).toHaveLength(1);
  }
});

it("shows no hover name tooltip on Control Center tiles", () => {
  for (const props of [{}, { wide: true }, { inline: true }])
    expect(render(<Tile {...props} label="Cast" icon="cast" onClick={() => {}} />)).not.toContain("title=");
  expect(render(<SplitTile label="Wi-Fi" icon="wifi" sub="On" onToggle={() => {}} more={() => {}} />)).not.toContain("title=");
});
import { discSheet } from "./discs";
import { SYMBOLS } from "../symbols";
