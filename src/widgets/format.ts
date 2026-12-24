// Short numbers for the dock: one decimal under 10, whole numbers above.

const short = (n: number) => (n < 10 && n % 1 !== 0 ? n.toFixed(1).replace(/\.0$/, "") : String(Math.round(n)));

/** Decimal transfer rates. Promote at the rounding boundary to avoid 1000 KB/s. */
export function rate(bps: number): string {
  const scale = bps >= 999_500_000 ? 1e9 : bps >= 999_500 ? 1e6 : 1e3;
  const unit = scale === 1e9 ? "GB/s" : scale === 1e6 ? "MB/s" : "KB/s";
  return short(bps / scale) + " " + unit;
}

/** "3.3 MB/s" as ["3.3", "MB/s"], so a chip can set the unit lighter; other text stays whole. */
export const parts = (s: string): [string, string] => {
  const m = /^([\d.,]+)\s(.+)$/.exec(s);
  return m ? [m[1], m[2]] : [s, ""];
};
