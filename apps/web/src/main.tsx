// The entry: as small as possible, so what can start before the app's code has loaded starts
// first (`early.ts`: the browser's database). The app is its own chunks, which index.html
// preloads (see vite-startup.ts).
import { databaseStarted, SEED, startEarly } from "./early.ts";
import { routeOf } from "./routes.ts";
import { rewriteStoredIds } from "./stored-ids.ts";
import { registerServiceWorker } from "./sw-register.ts";

import "./index.css";

rewriteStoredIds();
// End-to-end builds: `?legacy` writes a workspace from before folders, then opens the app.
const legacy =
  import.meta.env.VITE_LYDIE_E2E === "1" &&
  new URLSearchParams(window.location.search).has("legacy")
    ? import("./e2e-legacy.ts").then(({ writeLegacyWorkspace }) => writeLegacyWorkspace())
    : null;
if (legacy) void legacy.then(() => window.location.replace(window.location.pathname));
else if (routeOf(window.location.pathname) === "workspace") {
  startEarly({ benchmark: SEED === "large" });
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

if (!legacy) {
  void databaseStarted()
    .then(() => import("./mount.tsx"))
    .then(({ mount }) => mount(root));
}
registerServiceWorker();
