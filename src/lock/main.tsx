import { createRoot } from "react-dom/client";
import Lock from "./Lock";
import { initUi } from "../ui/init";
import "../ui/tokens.css";
import "../type.css";
import "../desk/faces.css";
import "../ui/control-motion.css";
import "./lock.css";
import { enableGel } from "../ui/gel";

initUi("glass", "lock");
enableGel();

createRoot(document.getElementById("root")!).render(<Lock main={location.hash === "#main"} />);
