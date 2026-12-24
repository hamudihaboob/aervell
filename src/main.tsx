import { createRoot } from "react-dom/client";
import App from "./App";
import { initUi } from "./ui/init";
import "./ui/tokens.css";
import "./type.css";
import "./motion.css";
import "./styles.css";

initUi("glass", "dock");

createRoot(document.getElementById("root")!).render(<App />);
