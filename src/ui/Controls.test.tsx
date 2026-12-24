import { expect, it } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import { Button, IconButton, Tile, Row, Segmented, Slider, Toggle } from "./Controls";

it("keeps settings button variants, switch state and radio labels", () => {
  const html = render(<Row>
    <Button variant="destructive" size="sm">Delete</Button>
    <Toggle checked disabled aria-label="Enabled" />
    <Segmented options={["Glass", "Solid"]} defaultValue="Solid" />
  </Row>);
  expect(html).toContain("btn btn-outline btn-danger btn-sm");
  expect(html).toContain('role="switch"');
  expect(html).toContain('aria-checked="true"');
  expect(html).toContain('role="radiogroup"');
});

it("disables the slider and announces a nonnumeric state", () => {
  const html = render(<Slider disabled valueText="Still" value={1} onChange={() => {}} />);
  expect(html).toContain('aria-disabled="true"');
  expect(html).toContain('aria-valuetext="Still"');
  expect(html).not.toContain('tabindex="0"');
});

it("keeps the panel fill and mute action separate from the slider", () => {
  const html = render(<Slider value={37} onChange={() => {}} icon="volume" label="Volume" onIcon={() => {}} />);
  expect(html).toContain("--p:0.37");
  expect(html).toContain('aria-label="Mute"');
  expect(render(<IconButton aria-label="Back" />)).toContain('type="button"');
});

import { Divider, Label, Module, Surface } from "./Surfaces";

it("keeps host tags, label and tile state on a glass surface", () => {
  const html = render(<Surface as="main" material="glass"><Module>
    <Tile label="Wi-Fi" icon="wifi" on onClick={() => {}} /><Divider /><Label>Settings</Label>
  </Module></Surface>);
  expect(html).toContain('<main data-surface="glass"><section class="module">');
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain('<hr class="msep"/>');
  expect(html).toContain('<div class="tip">Settings</div>');
});

import { Badge, PictureChoice } from "./Controls";

it("draws a pane badge as a tinted square around its symbol", () => {
  const html = render(<Badge icon="settings" tint="gray" />);
  expect(html).toContain('class="badge"');
  expect(html).toContain('data-tint="gray"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain("<svg");
});

it("offers picture choices as one radio group with a labelled picture per option", () => {
  const html = render(<PictureChoice options={["Glass", "Solid"]} value="Solid" aria-label="Appearance" />);
  expect(html).toContain('role="radiogroup"');
  expect(html.match(/role="radio"/g)).toHaveLength(2);
  expect(html).toContain('data-pick="glass"');
  expect(html).toContain('data-pick="solid"');
  expect(html).toMatch(/aria-checked="true"[^>]*value="Solid"|value="Solid"[^>]*aria-checked="true"/);
  expect(html).toContain(">Glass</span>");
});

it("lets a wide tile say what its switch does", () => {
  const tile = (sub?: string) => render(<Tile icon="moon" label="Focus" wide on={false} sub={sub} onClick={() => {}} />);
  expect(tile("Alerts on")).toContain("<small>Alerts on</small>");
  expect(tile()).toContain("<small>Off</small>");
});

import { IconChoice } from "./Controls";
import { discSlot } from "./discs";

it("names every symbol choice and locks the ones that cannot be picked now", () => {
  const html = render(<IconChoice aria-label="Noise control" value="3" options={[
    { value: "2", label: "Noise Cancellation", icon: "noise-cancel", disabled: true }, { value: "3", label: "Transparency", icon: "noise-transparent" }]} />);
  expect(html).toContain('role="radiogroup"');
  expect(html).toContain('aria-label="Transparency"');
  expect(html.match(/<button[^>]*disabled=""[^>]*>/g)).toHaveLength(1);
  expect(html).toMatch(/aria-checked="true"[^>]*value="3"/);
  expect(html).toMatch(/icon-choice-thumb" style="--at:1;--of:2"/);
  // The glass draws the symbols itself while it moves over them.
  for (const icon of ["noise-off", "noise-transparent", "noise-adaptive", "noise-cancel"]) expect(discSlot(icon)).toBeGreaterThan(0);
  // Not known yet: nothing is picked.
  expect(render(<IconChoice value="0" options={[{ value: "2", label: "Noise Cancellation", icon: "noise-cancel" }]} />)).not.toContain("icon-choice-thumb");
});
