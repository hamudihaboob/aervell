// Writes public/cities.txt, the city search of the Weather widget, from GeoNames (geonames.org, CC BY 4.0):
//   node scripts/cities.mjs <cities15000.txt> <admin1CodesASCII.txt>
// One city a line without the districts of large ones, the largest first: name, region, country code, latitude, longitude, time zone, other names.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const rows = (file) => readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split("\t"));
const regions = new Map(rows(process.argv[3]).map((r) => [r[0], r[1]]));
const out = rows(process.argv[2]).filter((c) => c[7] !== "PPLX").sort((a, b) => b[14] - a[14]).map((c) => {
  // Other spellings only for larger cities and only in Latin letters: München for Munich, without a megabyte of the rest.
  const other = c[14] < 100000 ? [] : c[3].split(",").filter((n) => n !== c[1] && /^[\p{Script=Latin}\s'.-]{3,}$/u.test(n));
  return [c[1], regions.get(`${c[8]}.${c[10]}`) ?? "", c[8], (+c[4]).toFixed(3), (+c[5]).toFixed(3), c[17], other.join(",")].join("\t");
});
if (out.length < 20000 || out.some((l) => l.split("\t").length !== 7)) throw new Error("not the expected GeoNames file");
mkdirSync("public", { recursive: true });
writeFileSync("public/cities.txt", out.join("\n"));
console.log(out.length, "cities");
