import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { effects, Samples, type Page } from "./GallerySamples";

for (const glass of [false, true]) {
  const material = glass ? "glass" : "solid";
  const sample = (page: Page) => renderToStaticMarkup(<Samples page={page} glass={glass} />);
  it("shows interactive and disabled controls on " + material, () => {
    const html = sample("Controls");
    expect(html).toContain('data-surface="' + material + '"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Mute"');
    expect(html).toContain('disabled');
  });
  it("includes menu, label and popup examples on " + material, () => {
    const menu = sample("Menus");
    expect(menu).toContain('aria-haspopup="menu"');
    expect(menu).toContain('role="menuitemcheckbox"');
    expect(menu).toContain('Dock labels');
    const motion = sample("Motion");
    for (const effect of effects) expect(motion).toContain(">" + effect + "</button>");
  });
}
