import { createRoot } from "react-dom/client";
import Island from "./Island";
import { initUi } from "../ui/init";
import "../ui/tokens.css";
import "../type.css";
import "../desk/faces.css";
import "../ui/control-motion.css";
import "./island.css";
import { enableGel } from "../ui/gel";

initUi("glass", "island");
enableGel();

createRoot(document.getElementById("root")!).render(<Island />);
