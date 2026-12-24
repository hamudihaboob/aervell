// The next appointments in an iCalendar text (RFC 5545), the format every calendar's private link gives.

export type Appointment = { id: string; title: string; start: number; end: number };

const DAY = 86_400_000, DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** A date and time on a wall clock, kept in a UTC timestamp so that days can be counted without summer time. */
type Wall = number;
type When = { wall: Wall; zone: string | null; whole: boolean };
type Prop = { params: string; value: string };

const clocks = new Map<string, Intl.DateTimeFormat | null>();
/** Null: this PC's own zone. */
function clock(zone: string) {
  if (!clocks.has(zone)) {
    try {
      clocks.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
      // shortcut: Outlook's own zone names ("W. Europe Standard Time") count as this PC's zone, read VTIMEZONE when someone's calendar has other ones.
    } catch { clocks.set(zone, null); }
  }
  return clocks.get(zone)!;
}

export function instant(wall: Wall, zone: string | null): number {
  const c = zone === null ? null : clock(zone);
  if (!c) { const d = new Date(wall); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime(); }
  const shown = (t: number) => {
    const p = Object.fromEntries(c.formatToParts(t).map(p => [p.type, Number(p.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  // Twice: the first guess can be on the other side of a summer time change.
  let t = wall - (shown(wall) - wall);
  t -= shown(t) - wall;
  return t;
}

function when({ params, value }: Prop): When | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return { wall, zone: m[7] ? "UTC" : /TZID="?([^";:]+)/i.exec(params)?.[1] ?? null, whole: m[4] === undefined };
}

function length(value: string) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  return m ? ((+(m[1] ?? 0) * 7 + +(m[2] ?? 0)) * 24 * 60 + +(m[3] ?? 0) * 60 + +(m[4] ?? 0)) * 60_000 + +(m[5] ?? 0) * 1000 : 0;
}

/** Whether a repeating event that began on `first` falls on `day` (both midnights). Null for a rule not known here. */
function falls(rule: Record<string, string>, first: number, day: number): boolean {
  const every = Math.max(1, Number(rule.INTERVAL) || 1), d = new Date(day), f = new Date(first);
  const weekday = d.getUTCDay(), date = d.getUTCDate(), month = d.getUTCMonth();
  const days = rule.BYDAY?.split(",").map(s => ({ n: parseInt(s, 10) || 0, day: DAYS.indexOf(s.slice(-2)) }));
  const months = rule.BYMONTH?.split(",").map(n => Number(n) - 1), dates = rule.BYMONTHDAY?.split(",").map(Number);
  if (months && !months.includes(month)) return false;
  const last = new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate();
  const onDate = (date: number) => !dates || dates.some(n => n === date || n === date - last - 1);
  // "2MO" is the second Monday, "-1FR" the last Friday. Without a number every one counts.
  const onDay = (date: number, weekday: number) => !days || days.some(x => x.day === weekday
    && (!x.n || x.n === Math.ceil(date / 7) || x.n === -Math.ceil((last - date + 1) / 7)));
  const inMonth = () => {
    if (!days && !dates) return date === f.getUTCDate();
    const fits = (date: number) => onDate(date) && onDay(date, new Date(Date.UTC(d.getUTCFullYear(), month, date)).getUTCDay());
    if (!fits(date)) return false;
    if (!rule.BYSETPOS) return true;
    const all = Array.from({ length: last }, (_, i) => i + 1).filter(fits), at = all.indexOf(date);
    return rule.BYSETPOS.split(",").map(Number).some(n => n === at + 1 || n === at - all.length);
  };
  switch (rule.FREQ) {
    case "DAILY": return (day - first) / DAY % every === 0 && onDate(date) && (!days || days.some(x => x.day === weekday));
    case "WEEKLY": {
      const begins = Math.max(0, DAYS.indexOf(rule.WKST ?? "MO")), week = (t: number) => t - (new Date(t).getUTCDay() - begins + 7) % 7 * DAY;
      return (week(day) - week(first)) / (7 * DAY) % every === 0 && (days ? days.some(x => x.day === weekday) : weekday === f.getUTCDay());
    }
    case "MONTHLY": return ((d.getUTCFullYear() - f.getUTCFullYear()) * 12 + month - f.getUTCMonth()) % every === 0 && inMonth();
    case "YEARLY": return (d.getUTCFullYear() - f.getUTCFullYear()) % every === 0 && (!!months || month === f.getUTCMonth()) && inMonth();
    default: return false;
  }
}

/** Appointments with a time that are not over at `now` and begin within `ahead` ms, the next one first. */
export function appointments(text: string, now: number, ahead = 7 * DAY): Appointment[] {
  const out: Appointment[] = [], until = now + ahead;
  const events = [...text.replace(/\r?\n[ \t]/g, "").matchAll(/^BEGIN:VEVENT\s*$([\s\S]*?)^END:VEVENT\s*$/gmi)].map(([, body]) => {
    const props = new Map<string, Prop[]>();
    for (const line of body.replace(/^BEGIN:VALARM[\s\S]*?^END:VALARM\s*$/gmi, "").split(/\r?\n/)) {
      const m = /^([A-Z-]+)((?:;[^=:;]+=(?:"[^"]*"|[^;:"]*)+)*):(.*)$/i.exec(line);
      if (m) props.set(m[1].toUpperCase(), [...props.get(m[1].toUpperCase()) ?? [], { params: m[2], value: m[3] }]);
    }
    return (name: string) => props.get(name) ?? [];
  });
  // One changed date of a series is an event of its own that takes the date's place.
  const moved = new Set(events.flatMap(get => {
    const w = get("RECURRENCE-ID")[0] && when(get("RECURRENCE-ID")[0]);
    return w ? [get("UID")[0]?.value + "/" + instant(w.wall, w.zone)] : [];
  }));
  for (const get of events) {
    const from = get("DTSTART")[0] && when(get("DTSTART")[0]);
    if (!from || from.whole || get("STATUS")[0]?.value.trim() === "CANCELLED") continue;
    const to = get("DTEND")[0] && when(get("DTEND")[0]), start = instant(from.wall, from.zone);
    const lasts = Math.max(0, to ? instant(to.wall, to.zone) - start : length(get("DURATION")[0]?.value ?? ""));
    const uid = get("UID")[0]?.value ?? "", title = (get("SUMMARY")[0]?.value ?? "").replace(/\\n/gi, " ").replace(/\\(.)/g, "$1").trim() || "Appointment";
    const add = (at: number) => { if (at < until && Math.max(at + lasts, at + 1) > now) out.push({ id: uid + "/" + at, title, start: at, end: at + lasts }); };
    const text = get("RRULE")[0]?.value;
    if (!text || get("RECURRENCE-ID").length) { add(start); continue; }
    const rule = Object.fromEntries(text.trim().toUpperCase().split(";").map(s => s.split("=")));
    const without = new Set(get("EXDATE").flatMap(p => p.value.split(",").map(value => when({ params: p.params, value }))).map(w => w && instant(w.wall, w.zone)));
    const stop = rule.UNTIL && when({ params: "", value: rule.UNTIL });
    const end = Math.min(until, stop ? stop.whole ? instant(stop.wall + DAY - 1000, from.zone) : instant(stop.wall, stop.zone ?? from.zone) : Infinity);
    const first = Math.floor(from.wall / DAY) * DAY, time = from.wall - first, count = Number(rule.COUNT) || Infinity;
    // Only a limited number of times has to be counted from the start.
    let day = count < Infinity ? first : Math.max(first, Math.floor((now - lasts) / DAY - 2) * DAY);
    for (let n = 0; n < count && day <= end + 2 * DAY; day += DAY) {
      // The first one always happens, even when the rule does not name it.
      if (day !== first && !falls(rule, first, day)) continue;
      n++;
      const at = instant(day + time, from.zone);
      if (at <= end && !without.has(at) && !moved.has(uid + "/" + at)) add(at);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** "in 12 min" for the pill, "in 12 minutes" written out. */
export function untilLabel(ms: number, full = false) {
  const n = Math.ceil(ms / 60_000), one = (n: number, short: string, long: string) => `in ${n} ${full ? long + (n === 1 ? "" : "s") : short}`;
  return n <= 0 ? "now" : n < 60 ? one(n, "min", "minute") : one(Math.round(n / 60), "h", "hour");
}
