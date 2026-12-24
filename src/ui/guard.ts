// Raw design value guard: counts colours, durations, curves, radii and font sizes written outside src/ui/tokens.css.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Kind = "colour" | "duration" | "curve" | "radius" | "fontSize";

const PATTERNS: Record<Kind, RegExp> = {
  colour: /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|oklch)\(/gi,
  duration: /(?<![\w.])(\d*\.?\d+)m?s\b/g,
  curve: /cubic-bezier\(/g,
  radius: /[\w-]*(?:radius|corner)[\w-]*\s*:[^;{}]*?\d*\.?\d+px/gi,
  fontSize: /font-size\s*:[^;{}]*?\d*\.?\d+px/gi,
};

// TS/TSX: keep only the contents of string and template literals, joined by newlines.
function literals(src: string): string {
  const out: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") i = src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i);
    else if (c === "/" && src[i + 1] === "*") i = src.indexOf("*/", i + 2) < 0 ? src.length : src.indexOf("*/", i + 2) + 1;
    else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== "`" && src[j] === "\n")) j += src[j] === "\\" ? 2 : 1;
      out.push(src.slice(i + 1, j));
      i = j;
    }
  }
  return out.join("\n");
}

export function countRaw(source: string, ext: "css" | "ts" | "tsx"): Record<Kind, number> {
  const text = ext === "css" ? source.replace(/\/\*[\s\S]*?\*\//g, "") : literals(source);
  const counts = {} as Record<Kind, number>;
  for (const [kind, re] of Object.entries(PATTERNS) as [Kind, RegExp][]) {
    const hits = [...text.matchAll(re)];
    counts[kind] = kind === "duration" ? hits.filter((m) => parseFloat(m[1]) !== 0).length : hits.length;
  }
  if (ext !== "css") {
    // React drops the property name when we extract just the string literals.
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    for (const [, key, value] of code.matchAll(/\b(fontSize|border(?:TopLeft|TopRight|BottomLeft|BottomRight)?Radius)\s*:\s*["']?(\d*\.?\d+)(?:px\b|(?=\s*[,}]))/g)) {
      if (+value) counts[key === "fontSize" ? "fontSize" : "radius"]++;
    }
  }
  return counts;
}

const SKIP = /^(ui\/(?:tokens\.css|guard\.ts)$|fonts\/|glass\.ts$)|\.test\./;

export function scan(root: string): Record<string, Record<Kind, number>> {
  const result: Record<string, Record<Kind, number>> = {};
  for (const entry of readdirSync(root, { recursive: true }) as string[]) {
    const path = entry.replace(/\\/g, "/");
    const ext = path.match(/\.(css|tsx?)$/)?.[1] as "css" | "ts" | "tsx" | undefined;
    if (!ext || SKIP.test(path)) continue;
    const counts = countRaw(readFileSync(join(root, entry), "utf8"), ext);
    const hits = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)) as Record<Kind, number>;
    if (Object.keys(hits).length) result[path] = hits;
  }
  return result;
}
