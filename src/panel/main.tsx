import { createRoot } from "react-dom/client";
import { followSettings, applyDesign } from "../design";
import Panel from "./Panel";
import { initUi } from "../ui/init";
import "../ui/tokens.css";
import "../type.css";
import "../motion.css";
import "./panel.css";
import "../ui/control-motion.css";

import { enableGel } from "../ui/gel";
initUi("glass", "panel");
enableGel();
followSettings(s => applyDesign(s));

createRoot(document.getElementById("root")!).render(<Panel />);
