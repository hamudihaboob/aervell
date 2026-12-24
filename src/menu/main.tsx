import { createRoot } from "react-dom/client";
import Menu from "./Menu";
import { initUi } from "../ui/init";
import { loadSettings } from "../settings/actions";
import "../ui/tokens.css";
import "../type.css";
import "../motion.css";
import "../settings/settings.css";
import "../ui/control-motion.css";
import { enableGel } from "../ui/gel";
import "./menu.css";

initUi("solid", "menu");
enableGel();

// Saved values first, so every toggle opens at its stored value.
loadSettings().finally(() => createRoot(document.getElementById("root")!).render(<Menu />));
