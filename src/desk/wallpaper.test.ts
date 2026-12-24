import { expect, it } from "vitest";
import { fillHoles, fitRect, parse } from "./wallpaper";

it("places the picture the way Windows does", () => {
  // 4:3 picture on a 16:9 screen.
  expect(fitRect("fill", 1600, 1200, 1920, 1080)).toEqual({ x: 0, y: -180, w: 1920, h: 1440 });
  expect(fitRect("fit", 1600, 1200, 1920, 1080)).toEqual({ x: 240, y: 0, w: 1440, h: 1080 });
  expect(fitRect("stretch", 1600, 1200, 1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  expect(fitRect("center", 1600, 1200, 1920, 1080)).toEqual({ x: 160, y: -60, w: 1600, h: 1200 });
});

it("gives each screen its own part of a picture across all of them", () => {
  // 3840x1080 over two 1920x1080 screens: the left one starts at the picture's left edge, the right one halfway.
  expect(fitRect("span", 3840, 1080, 1920, 1080, [0, 0, 2, 1])).toEqual({ x: 0, y: 0, w: 3840, h: 1080 });
  expect(fitRect("span", 3840, 1080, 1920, 1080, [1, 0, 2, 1])).toEqual({ x: -1920, y: 0, w: 3840, h: 1080 });
  const name = new TextEncoder().encode("span 1 0 2 1");
  expect(parse(new Uint8Array([name.length, ...name, 7]).buffer)).toMatchObject({ fit: "span", part: [1, 0, 2, 1], image: new Uint8Array([7]) });
});

it("reads the fit and the picture bytes", () => {
  const bytes = new Uint8Array([3, 102, 105, 116, 9, 8]).buffer;
  const { fit, image } = parse(bytes);
  expect(fit).toBe("fit");
  expect(Array.from(image)).toEqual([9, 8]);
});


it("fills what app windows hid with the wallpaper, and only that", () => {
  const frame = () => new Uint8Array([1, 2, 3, 255, 0, 0, 0, 0]);
  const px = frame();
  expect(fillHoles(px, new Uint8Array([9, 9, 9, 255, 7, 8, 9, 255]))).toBe(false);
  expect(Array.from(px)).toEqual([1, 2, 3, 255, 7, 8, 9, 255]);
  expect(fillHoles(frame())).toBe(true);
  expect(fillHoles(frame(), new Uint8Array(4))).toBe(true);
  expect(fillHoles(px)).toBe(false);
});
