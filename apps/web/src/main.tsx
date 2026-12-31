// The entry: as small as possible, so what can start before the app's code has loaded starts
// first (`early.ts`: the browser's database). The app is its own chunks, which index.html
// preloads (see vite-startup.ts).
import { databaseStarted, SEED, startEarly } from "./early.ts";
import { routeOf } from "./routes.ts";
import { registerServiceWorker } from "./sw-register.ts";

import "./index.css";

// End-to-end builds: `?legacy` writes a workspace from before folders, `?older=<n>` leaves the
// database as version n did, then the app opens.
function prepared(): Promise<void> | null {
  if (import.meta.env.VITE_LYDIE_E2E !== "1") return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("legacy"))
    return import("./e2e-legacy.ts").then(({ writeLegacyWorkspace }) => writeLegacyWorkspace());
  if (params.has("older"))
    return import("./e2e-older.ts").then((older) =>
      older.leaveDatabaseAt(Number(params.get("older"))),
    );
  return null;
}
const legacy = prepared();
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
