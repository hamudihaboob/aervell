import "../ui/tokens.css";
import "../type.css";
import "./snap.css";
import { createRoot } from "react-dom/client";
import { useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { initUi } from "../ui/init";
import { Surface } from "../ui/Surfaces";
import { pop } from "../ui/motion";

initUi("glass", "snap");
type Zone = { key: string; x: number; y: number; w: number; h: number };
type Layout = [Zone[], string | null, number, number];

function Selector({ layout: [zones, active, width, height] }: { layout: Layout }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => pop(box.current!, { from: "controls", opening: true, sync: () => {} }), []);
  return <Surface material="glass" className="root">
    <div ref={box} className="layouts">
      {zones.map(z => <div key={z.key} data-active={active === z.key} style={{
        left: z.x / width * 100 + "%", top: z.y / height * 100 + "%",
        width: z.w / width * 100 + "%", height: z.h / height * 100 + "%",
      }} />)}
    </div>
  </Surface>;
}

const root = createRoot(document.getElementById("root")!);
void Promise.all([
  listen<Layout>("snap:zones", ({ payload }) => root.render(<Selector layout={payload} />)),
  listen("snap:hide", () => root.render(null)),
]).then(() => invoke("snap_ready"));
