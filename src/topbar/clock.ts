/** The menu bar clock's two parts in `locale`: "Sun 13 Dec" and "20:32" (en-GB). `hour12`: the Time format setting (unset: the locale's). */
export function clockText(now: Date, locale?: string, hour12?: boolean): { date: string; time: string } {
  // As macOS: "8:59 PM" on a 12-hour clock, "09:05" on a 24-hour one.
  const twelve = hour12 ?? /^h1[12]$/.test(new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle ?? "");
  return {
    date: now.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" }).replace(/,/g, ""),
    time: now.toLocaleTimeString(locale, { hour: twelve ? "numeric" : "2-digit", minute: "2-digit", hour12: twelve }),
  };
}

/** Milliseconds until the next whole minute (a full minute when `now` sits on one). */
export function msToNextMinute(now: Date): number {
  return 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds());
}
