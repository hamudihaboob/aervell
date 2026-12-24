// When the dock is on screen ("Visibility" on the General page).

/** `reveal`: the mouse touched the screen edge or is over the dock; `desktop`: no window is in front. */
export function shown(mode: unknown, s: { reveal: boolean; desktop: boolean }): boolean {
  if (mode === "Peek") return s.reveal;
  if (mode === "Only on desktop") return s.desktop || s.reveal;
  return true;
}
