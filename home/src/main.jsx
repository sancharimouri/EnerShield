import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";

// Every load, a refresh included, starts at the very top with the opening sequence: the browser never restores the last
// scroll position (it is turned off, and the page is scrolled to the top as it unloads, so there is nothing to restore).
history.scrollRestoration = "manual";
addEventListener("beforeunload", () => scrollTo(0, 0));

createRoot(document.getElementById("root")).render(<App />);
