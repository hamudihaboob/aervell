import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Lock from "./Lock";

vi.mock("../widgets/NowPlaying", () => ({
  useArt: () => "blob:cover",
  useMedia: (on: boolean) => on ? { title: "Track", artist: "Artist", playing: true, length: 180, position: 0 } : null,
}));
vi.mock("./useLockGlass", () => ({ useLockGlass: () => ({ on: false }) }));

function render(main: boolean, cover = "big") {
  vi.stubGlobal("localStorage", { getItem: () => cover });
  try {
    return renderToStaticMarkup(<Lock main={main} />);
  } finally {
    vi.unstubAllGlobals();
  }
}

it("renders the player on the primary display before lyrics are opened", () => {
  const html = render(true);
  expect(html).toContain("lock-player");
  expect(html).toContain('data-active="true"');
  expect(html).toContain("Track");
  expect(html).toContain("lock-account");
});

it("shares the expanded cover background without duplicating the controls", () => {
  const html = render(false);
  expect(html).toContain("lock-backdrop");
  expect(html).toContain('data-active="true"');
  expect(html).not.toMatch(/lock-player|lock-account|lock-clock|lock-lyrics/);
  for (const main of [true, false]) expect(render(main, "small")).not.toContain('data-active="true"');
});
