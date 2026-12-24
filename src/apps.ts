/** The list on screen unless `next` differs. Any window any app opens or closes asks for the list again, and a new but
 *  equal one drew both docks at the full refresh rate for a moment each time. */
export const kept = <T,>(previous: T[], next: T[]) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next;

// Which apps a dock shows on a multi-screen setup ("Apps on dock", Widgets page).

/** `monitor`: the screen of the app's window (0 when not running); `bar`: this dock's screen (0 = not known yet). */
export function appsFor<T extends { monitor: number; running: boolean; pinned?: boolean }>(bar: number, apps: T[], mode: unknown): T[] {
  if (mode !== "Window's screen" || !bar) return apps;
  return apps.filter((a) => !a.running || a.pinned || a.monitor === bar);
}
