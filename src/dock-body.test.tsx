import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DockBody } from "./dock-body";
import type { IconBox } from "./icon";

const html = (kind?: IconBox["kind"]) => renderToStaticMarkup(
  <DockBody src="icon.png" box={kind && { kind, size: .8, left: .1, top: .1, hue: 210 }} />
);

it("uses the original picture once with its measured placement", () => {
  const out = html("tinted");
  expect(out).toContain("tinted");
  expect(out).toContain("--icon-hue:210");
  expect(out).toContain("width:80%");
  expect(out.match(/<img /g)).toHaveLength(1);
});

it("keeps the existing tile and bare bin free of extra plates", () => {
  for (const kind of ["own", "bare"] as const) {
    expect(html(kind)).toContain('class="body ' + kind + '"');
    expect(html(kind)).not.toContain("plate");
  }
});

it("shows the bare picture until the icon is classified", () => {
  expect(html()).toContain('src="icon.png"');
});
