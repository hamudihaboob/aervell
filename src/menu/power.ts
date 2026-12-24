/** How long the first click on Restart, Shut down or Sign out stays armed. */
export const CONFIRM_MS = 4000;
/** A second click sooner than this is a double-click, not a confirmation. */
export const DOUBLE_CLICK_MS = 500;

/** Whether a power button acts now: Restart, Shut down and Sign out (closes every app) only on a second
 *  click within CONFIRM_MS. */
export function confirmPower(what: string, now: number, last: number | null): boolean {
  if (what !== "restart" && what !== "shutdown" && what !== "signout") return true;
  return last !== null && now - last >= DOUBLE_CLICK_MS && now - last < CONFIRM_MS;
}
