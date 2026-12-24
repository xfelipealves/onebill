import "@fontsource-variable/mona-sans/wdth.css";
import "./style.css";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";

createRoot(document.getElementById("root")!).render(<App />);
