// Every window boots the kit the same way: declare its surface (colour roles in tokens.css) and its name.
export type Surface = "glass" | "solid" | "bar";
export type UiWindow = "dock" | "panel" | "menu" | "settings" | "topbar" | "desk" | "lock" | "island" | "snap";

export function initUi(surface: Surface, window: UiWindow, root: HTMLElement = document.documentElement): void {
  root.dataset.surface = surface;
  root.dataset.window = window;
}
