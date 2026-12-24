import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Menu, MenuRow, nextRow } from "./Menu";

it("wraps, jumps, and searches from the next row", () => {
  const names = ["Open", "Quit", "Open folder"];
  expect(nextRow(names, -1, "ArrowUp")).toBe(2);
  expect(nextRow(names, 2, "ArrowDown")).toBe(0);
  expect(nextRow(names, 1, "End")).toBe(2);
  expect(nextRow(names, 2, "Home")).toBe(0);
  expect(nextRow(names, 0, "o")).toBe(2);
  expect(nextRow(names, 2, "qu")).toBe(1);
  expect(nextRow([], -1, "ArrowDown")).toBe(-1);
});
it("renders menu semantics without wrapper elements", () => {
  const html = renderToStaticMarkup(<Menu items={["Open", "Quit"]} renderItem={name =>
    <MenuRow key={name} disabled={name === "Quit"}>{name}</MenuRow>} />);
  expect(html).toContain('role="menu"');
  expect(html.match(/role="menuitem"/g)).toHaveLength(2);
  expect(html).toContain("disabled");
});
