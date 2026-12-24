import { expect, it } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import { BluetoothPicker, Cast, Networks, Project, networkMatch } from "./Pickers";

it("offers wireless display, projection and sound inside Cast before launching anything", () => {
  const unexpected = () => { throw Error("opened a picker without a click"); };
  const html = render(<Cast wireless={unexpected} project={unexpected} output={unexpected} />);
  expect(html).toContain("Wireless display");
  expect(html).toContain("Projection mode");
  expect(html).toContain("Sound output");
});

it("keeps all four projection choices in the panel until confirmed", () => {
  const html = render(<Project close={() => {}} />);
  for (const mode of ["PC screen only", "Duplicate", "Extend", "Second screen only"]) expect(html).toContain(mode);
  expect(html).not.toContain("Apply");
});

it("starts discovery only on mounting the picker", () => {
  expect(render(<BluetoothPicker />)).toContain("Looking for devices");
  expect(render(<Networks go={() => {}} />)).toContain("Looking for networks");
});

it("checks the connected adapter and SSID even after Windows creates a profile", () => {
  const target = { adapter: "A", ssid: "123", security: 7 };
  expect(networkMatch(target, { ...target, connected: true })).toBe(true);
  expect(networkMatch(target, { ...target, connected: false })).toBe(false);
  expect(networkMatch(target, { ...target, adapter: "B", connected: true })).toBe(false);
  expect(networkMatch(target, { ...target, security: 1, connected: true })).toBe(false);
});
