import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("gives glass widgets a card on the solid desktop", () => {
  const css = readFileSync("src/desk/faces.css", "utf8");
  // Inside the :where(.desk, .gallery) block ".desk.solid" would mean a desk in a desk and match nothing.
  expect(css).toMatch(/^&\.solid \.widget\.glass \{ background: /m);
  expect(css).not.toMatch(/^\.desk\.solid/m);
});
