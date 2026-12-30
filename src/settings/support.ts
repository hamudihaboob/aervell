import { version } from "../../package.json";

export { version };

export function newer(tag: string, installed: string) {
  const parts = (s: string) => {
    if (!/^v?\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(s)) throw new Error("Invalid release");
    return s.replace(/^v/, "").split(".").map(Number);
  };
  const latest = parts(tag), current = parts(installed);
  const i = latest.findIndex((n, k) => n !== current[k]);
  return i >= 0 && latest[i] > current[i];
}

export async function checkRelease(request = fetch): Promise<string | null> {
  const response = await request("https://api.github.com/repos/hamudihaboob/aervell/releases/latest", {
    credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Release unavailable");
  const { tag_name } = await response.json();
  return newer(tag_name, version) ? tag_name.replace(/^v/, "") : null;
}

type Display = { size: { width: number; height: number }; scaleFactor: number };
export function diagnostics(displays: Display[]) {
  return [`Aervell ${version}`, ...displays.map(({ size, scaleFactor }, i) =>
    `Display ${i + 1} — ${size.width}×${size.height} at ${Math.round(scaleFactor * 100)}%`)].join("\n");
}
