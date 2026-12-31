import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react(), {
    name: "studio-token-values",
    resolveId(id) { if (id === "virtual:studio-tokens") return "\0" + id; },
    load(id) {
      if (id !== "\0virtual:studio-tokens") return;
      const path = fileURLToPath(new URL("./src/ui/tokens.css", import.meta.url));
      this.addWatchFile(path);
      const css = readFileSync(path, "utf8");
      const values = Array.from(css.matchAll(/--([dis]-[\w-]+):\s*([\d.]+)(?:px|ms)?;/g), m => [m[1], Number(m[2])]);
      return "export default " + JSON.stringify(values);
    },
  }],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { rollupOptions: { input: { main: "index.html", settings: "settings.html", menu: "menu.html", panel: "panel.html", topbar: "topbar.html", desk: "desk.html", lock: "lock.html", snap: "snap.html", island: "island.html" } } },
});
