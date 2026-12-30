// When the dock is on screen ("Show dock" in Desktop & Dock).

/** `reveal`: the mouse touched the screen edge or is over the dock; `desktop`: no window is in front. */
export function shown(mode: unknown, s: { reveal: boolean; desktop: boolean; overlap?: boolean }): boolean {
  if (mode === "Smart hide") return !s.overlap || s.reveal;
  if (mode === "Peek") return s.reveal;
  if (mode === "Only on desktop") return s.desktop || s.reveal;
  return true;
}
