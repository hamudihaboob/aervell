import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
const { default: Gallery } = await import("./Gallery");
const { KINDS } = await import("./kinds");

it("lists every page but mounts only the active preview and its controls", () => {
  const html = renderToStaticMarkup(<Gallery twelve city="" fahrenheit={false} symbols={["EUR/USD"]} overflow={0} onAdd={() => true} />);
  for (const k of KINDS) expect(html, k.name).toContain(`aria-label="${k.name}"`);
  expect(html).toContain('aria-label="Add Clock, Small"');
  expect(html.match(/class="add-widget gel"/g)).toHaveLength(1);
  expect(html.match(/class="widget glass"/g)).toHaveLength(1);
  expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s);
});
