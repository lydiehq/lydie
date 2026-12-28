import type { AccountApi, HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";

// Null: signed out, or not listed yet.
export type WorkspaceList = readonly HostedWorkspaceSummary[] | null;
type Listener = (list: WorkspaceList) => void;
type Watch = { add(listener: Listener): () => void };

const watches = new WeakMap<AccountApi, Watch>();

// Lists the account's cloud workspaces once for everything in the window that follows them: at the
// first watcher, on focus, when someone else signs in, and in a hosted window also every minute and
// when the server refuses a change. A failed request keeps the last list. Listeners are also called
// on each look before the answer, since what this device has may have changed too.
export function watchWorkspaces(api: AccountApi, listener: Listener): () => void {
  let watch = watches.get(api);
  if (!watch) {
    watch = createWatch(api, () => watches.delete(api));
    watches.set(api, watch);
  }
  return watch.add(listener);
}

function createWatch(api: AccountApi, onIdle: () => void): Watch {
  const listeners = new Set<Listener>();
  const signedInUser = () => {
    const state = api.state.get();
    return state.status === "signed-in" ? state.user.id : null;
  };
  const refusedChanges = () => api.sync?.details.get().rejected.length ?? 0;
  let user = signedInUser();
  let refused = refusedChanges();
  let list: WorkspaceList = null;
  let request = 0;

  const emit = () => listeners.forEach((listener) => listener(list));
  const refresh = () => {
    const mine = ++request;
    emit();
    if (!user) return;
    api.workspaces().then(
      (next) => {
        if (mine !== request) return;
        list = next;
        emit();
      },
      () => {},
    );
  };
  const start = () => {
    window.addEventListener("focus", refresh);
    const timer = api.scope.kind === "hosted" ? setInterval(refresh, 60_000) : undefined;
    const offState = api.state.subscribe(() => {
      const now = signedInUser();
      if (now === user) return;
      user = now;
      list = null;
      refresh();
    });
    const offSync = api.sync?.details.subscribe(() => {
      const before = refused;
      refused = refusedChanges();
      if (refused > before) refresh();
    });
    return () => {
      request++;
      window.removeEventListener("focus", refresh);
      clearInterval(timer);
      offState();
      offSync?.();
      onIdle();
    };
  };

  let stop: (() => void) | null = null;
  return {
    add(listener) {
      listeners.add(listener);
      if (stop) listener(list);
      else {
        stop = start();
        refresh();
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        stop?.();
        stop = null;
      };
    },
  };
}
