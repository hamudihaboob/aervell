import { createRoot } from "react-dom/client";
import Desk from "./Desk";
import { initUi } from "../ui/init";
import "../ui/tokens.css";
import "../type.css";
import "../ui/control-motion.css";
import "./desk.css";
import { enableGel } from "../ui/gel";

initUi("glass", "desk");
enableGel();

createRoot(document.getElementById("root")!).render(<Desk />);
