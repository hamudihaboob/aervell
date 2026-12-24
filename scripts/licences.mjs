// Writes src-tauri/licences.txt, the notices the app shows under Settings, General, Open source licences.
// Run `node scripts/licences.mjs` after every change to Cargo.lock or package-lock.json. It stops when a package has no licence text.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (...p) => readFileSync(join(...p), "utf8").replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").trim();
const run = (cmd, args) => execFileSync(cmd, args, { cwd: join(root, "src-tauri"), encoding: "utf8", maxBuffer: 1 << 28 });

const shadcn = read(root, "src/settings/shadcn-LICENSE.md");
const mit = (who) => shadcn.replace(/^Copyright .*$/m, `Copyright (c) ${who}`);
/** Microsoft's own wording of BSD-3-Clause, from the Microsoft.Web.WebView2 package. */
const WEBVIEW2 = `Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/** Licence text -> what it covers. Packages with the same text share one entry. */
const texts = new Map();
const add = (what, text) => texts.set(text, [...(texts.get(text) ?? []), what]);

add("MacShell (github.com/0-ss/MacShell): parts of the widgets, glass, menu, lock screen and settings", mit("2026 Rickky"));
add("Liquid Glass UI (github.com/bilalgursen/liquid-glass): motion of the glass controls", mit("2026 Bilal Abdullah Gürşen"));
add("Lucent (github.com/Ayoub-Yone/Lucent): reference for the glass", mit("2026 Ayoub-Yone"));
add("shadcn/ui (github.com/shadcn-ui/ui): settings controls", shadcn);
add("Inter font", read(root, "src/fonts/Inter-LICENSE.txt"));
add("Open Runde font", read(root, "src/fonts/OpenRunde-LICENSE.txt"));
add("Microsoft Edge WebView2 Loader", WEBVIEW2);

/** With a choice of licences we take MIT; otherwise every licence and notice file counts. */
function files(dir, licence) {
  const all = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|copying|notice|unlicense|copyright)/i.test(f.name)).map((f) => f.name);
  const own = all.filter((f) => /mit/i.test(f));
  return / OR |\//.test(licence) && /\bMIT\b/.test(licence) && own.length ? own : all;
}
const meta = JSON.parse(run("cargo", ["metadata", "--locked", "--offline", "--format-version", "1", "--filter-platform", "x86_64-pc-windows-msvc"]));
/** Crates published without their licence file; the texts are from their repositories. */
const MISSING = {
  "webview2-com": mit("2021 Bill Avery"), "webview2-com-macros": mit("2021 Bill Avery"), "webview2-com-sys": mit("2021 Bill Avery"),
  "alloc-stdlib": read(dirname(meta.packages.find((p) => p.name === "alloc-no-stdlib").manifest_path), "LICENSE"),
};
function pack(name, version, licence, dir, source) {
  const what = `${name} ${version} (${licence})${/MPL/.test(licence) ? `, unchanged, source code: ${source}` : ""}`;
  const found = files(dir, licence);
  if (found.length) for (const f of found) add(what, read(dir, f));
  else if (MISSING[name]) add(what, MISSING[name]);
  else return what;
}

const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n])), used = new Set();
(function visit(id) {
  if (used.has(id)) return;
  used.add(id);
  for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
})(meta.resolve.root);
const bare = [];
for (const p of meta.packages) if (used.has(p.id) && p.id !== meta.resolve.root) {
  const left = pack(p.name, p.version, p.license ?? "see text", dirname(p.manifest_path), `https://crates.io/crates/${p.name}/${p.version}`);
  if (left) bare.push([p, left]);
}
const mpl = [...texts.keys()].find((t) => t.startsWith("Mozilla Public License Version 2.0"));
for (const [p, what] of bare.splice(0)) if (p.license === "MPL-2.0" && mpl) add(what, mpl); else bare.push([p, what]);

for (const [path, p] of Object.entries(JSON.parse(read(root, "package-lock.json")).packages)) {
  if (!path || p.dev || !existsSync(join(root, path))) continue;
  const left = pack(path.split("node_modules/").pop(), p.version, p.license, join(root, path), p.resolved);
  if (left) bare.push([p, left]);
}
if (bare.length) throw new Error(`No licence text: ${bare.map((b) => b[1]).join("; ")}`);

const line = "=".repeat(78);
const out = `Aervell
Copyright (C) 2026 hamudihaboob

Aervell is free software: you can redistribute it and/or modify it under the
terms of the GNU General Public License version 3, as published by the Free
Software Foundation. It comes WITHOUT ANY WARRANTY. The licence text is at the
end of this file. Source code: https://github.com/hamudihaboob/aervell

Aervell contains work by other people. Thank you to all of them.
Their names, what they made and their licences are below. The licences cover
their work, not Aervell itself.

Weather data by Open-Meteo.com (https://open-meteo.com), licensed under
CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

City list: GeoNames (https://www.geonames.org), licensed under CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/), shortened for Aervell.

Currency rates: European Central Bank (https://www.ecb.europa.eu), free of
charge on its website. Rates between two currencies other than the euro are
worked out by Aervell.

AirPods, Apple and Apple Music are trademarks of Apple Inc. Windows is a
trademark of the Microsoft group of companies. Aervell is not made, endorsed
or supported by Apple or Microsoft.

${[...texts].map(([text, what]) => `${line}\n${what.join("\n")}\n${line}\n\n${text}\n`).join("\n")}
${line}
Aervell: GNU General Public License version 3
${line}

${read(root, "LICENSE")}
`;
writeFileSync(join(root, "src-tauri/licences.txt"), "\uFEFF" + out.replaceAll("\n", "\r\n"));
console.log(`${[...texts.values()].flat().length} entries, ${texts.size} texts, ${out.length} characters`);
