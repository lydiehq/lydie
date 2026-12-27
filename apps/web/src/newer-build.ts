// A database newer than this page's build means a later build has already run in this browser,
// and this page came from the service worker's cache of an earlier one (a tab reloaded by
// worker-build.ts before the new worker installed, or a load after a hard reload skipped it). The
// newer build is on the server: install the new service worker, then reload.

const KEY = "lydie:newer-database-reload";
// A reload asked for longer ago than this was another occasion, not the one that just failed.
const RETRY_WINDOW_MS = 60_000;
const INSTALL_TIMEOUT_MS = 15_000;

// By name: `instanceof` would import the database driver for its class.
export function isNewerDatabaseError(error: unknown): boolean {
  return error instanceof Error && error.name === "StoreVersionError";
}

export type NewerBuildOptions = {
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now?: () => number;
  update?: () => Promise<void>;
  reload?: () => void;
};

// Reloads unless the last load was already this reload (a server or cache still sending the older
// build must not reload forever). Resolves false when it will not reload.
export async function reloadForNewerBuild(
  options: NewerBuildOptions & { force?: boolean } = {},
): Promise<boolean> {
  const storage = options.storage ?? sessionStorage;
  const now = (options.now ?? Date.now)();
  const asked = Number(storage.getItem(KEY));
  storage.removeItem(KEY);
  if (!options.force && asked && now - asked < RETRY_WINDOW_MS) return false;
  await (options.update ?? updateServiceWorker)().catch(() => {});
  storage.setItem(KEY, String(now));
  (options.reload ?? (() => window.location.reload()))();
  return true;
}

async function updateServiceWorker(): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration) return;
  await registration.update();
  const incoming = registration.installing ?? registration.waiting;
  if (!incoming) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, INSTALL_TIMEOUT_MS);
    const settled = () => {
      if (incoming.state !== "activated" && incoming.state !== "redundant") return;
      clearTimeout(timer);
      resolve();
    };
    incoming.addEventListener("statechange", settled);
    settled();
  });
}
