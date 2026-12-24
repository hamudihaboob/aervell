import { createRoot } from "react-dom/client";
import TopBar from "./TopBar";
import { initUi } from "../ui/init";
import "../ui/tokens.css";
import "../type.css";
import "./topbar.css";

initUi("bar", "topbar");

createRoot(document.getElementById("root")!).render(<TopBar />);
