// The city search of the Weather widget: a list that ships with the app (scripts/cities.mjs), so nothing typed leaves the PC.
import type { Place } from "./data";

type City = Place & { keys: string[] };
const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ß", "ss").trim();

export function parseCities(text: string): City[] {
  const countries = new Intl.DisplayNames(["en"], { type: "region" });
  return text.split("\n").filter(Boolean).map(line => {
    const [name, admin1, code, lat, lon, tz, other] = line.split("\t");
    return { name, admin1: admin1 || undefined, country: countries.of(code), lat: +lat, lon: +lon, tz, keys: [name, ...other.split(",")].map(plain).filter(Boolean) };
  });
}

/** Up to eight cities whose name starts with `query`; the list is sorted by size. "Paris, Texas" narrows by region or country. */
export function findCities(all: City[], query: string): Place[] {
  const [name, ...where] = query.split(",").map(plain);
  if (name.length < 2) return [];
  const fits = (c: City) => where.filter(Boolean).every(w => [c.admin1, c.country].some(x => x && plain(x).startsWith(w)));
  // The very name first ("Bath" before "Bathinda"), then its other spellings, then what only starts like it.
  const rank = ({ keys }: City) => keys[0] === name ? 0 : keys.includes(name) ? 1 : keys[0].startsWith(name) ? 2 : keys.some(k => k.startsWith(name)) ? 3 : 4;
  return all.map(c => ({ c, r: rank(c) })).filter(x => x.r < 4 && fits(x.c)).sort((a, b) => a.r - b.r).slice(0, 8).map(({ c: { keys, ...place } }) => place);
}

let list: Promise<City[]> | undefined;
export const cities = () => list ??= fetch("/cities.txt").then(async r => {
  if (!r.ok) throw new Error(String(r.status));
  return parseCities(await r.text());
}).catch(e => { list = undefined; throw e; });
