/** One day in the calendar panel's month grid; `month` is 0-based like Date's. */
export type Cell = { day: number; month: number; year: number; inMonth: boolean };

/** Six full weeks around `month`, from the locale's week start (0 Sunday .. 6 Saturday). */
export function monthGrid(year: number, month: number, weekStart: number): Cell[] {
  const lead = (new Date(year, month, 1).getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(year, month, 1 + i - lead);
    return { day: d.getDate(), month: d.getMonth(), year: d.getFullYear(), inMonth: d.getMonth() === month };
  });
}

/** Narrow weekday names, starting at `weekStart`. */
export function weekdays(locale: string, weekStart: number): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  // 2026-11-01 (local) is a Sunday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2026, 10, 1 + ((weekStart + i) % 7))));
}

/** The locale's first day of the week (0 Sunday); Monday when the runtime cannot tell. */
export function weekStartOf(locale: string): number {
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay;
    return first === undefined ? 1 : first % 7;
  } catch {
    return 1;
  }
}

export function shiftMonth(date: Date, by: number): Date {
  const last = new Date(date.getFullYear(), date.getMonth() + by + 1, 0);
  last.setDate(Math.min(last.getDate(), date.getDate()));
  return last;
}
