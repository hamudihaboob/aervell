import { invoke } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import Settings from "./Settings";
import { loadSettings } from "./actions";
import { initUi } from "../ui/init";
import "../ui/tokens.css";
import "../type.css";
import "./settings.css";
import "../ui/control-motion.css";

import { enableGel } from "../ui/gel";
initUi("solid", "settings");
enableGel();

// Saved values first, so every control opens at its stored value.
if ("__TAURI_INTERNALS__" in window) void invoke("cancel_look_preview");
loadSettings().finally(() => createRoot(document.getElementById("root")!).render(<Settings />));
