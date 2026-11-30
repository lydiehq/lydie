import type { Updater, UpdateState } from "@lydie/plugin-api";

// What the sidebar footer offers about a new version, if anything.
// - restart: it is downloaded; restarting installs it.
// - download: this build cannot install it in place (an unsigned macOS build): the release page,
//   to install it by hand.
// An update this build can install shows nothing until it is downloaded, as in Linear.
export type UpdateOffer =
  | { readonly kind: "restart"; readonly version: string }
  | { readonly kind: "download"; readonly version: string; readonly releaseUrl: string };

// The offer for `state`, given the one shown before it. The background check runs every few hours,
// so an offer stays while a check runs or fails (offline): it would blink out and back otherwise.
export function nextOffer(state: UpdateState, previous: UpdateOffer | null): UpdateOffer | null {
  switch (state.status) {
    case "downloaded":
      return previous?.kind === "restart" && previous.version === state.version
        ? previous
        : { kind: "restart", version: state.version };
    case "available":
      if (state.installable || !state.releaseUrl) return previous;
      return previous?.kind === "download" &&
        previous.version === state.version &&
        previous.releaseUrl === state.releaseUrl
        ? previous
        : { kind: "download", version: state.version, releaseUrl: state.releaseUrl };
    case "checking":
    case "downloading":
    case "error":
      return previous;
    case "not-available":
    case "idle":
    case "disabled":
      return null;
  }
}

export type OfferStore = {
  get: () => UpdateOffer | null;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
};

// The offer, kept up to date from the updater for `useSyncExternalStore`.
export function createOfferStore(updater: Updater): OfferStore {
  let offer = nextOffer(updater.state(), null);
  const listeners = new Set<() => void>();
  const stop = updater.onStateChange((state) => {
    const next = nextOffer(state, offer);
    if (next === offer) return;
    offer = next;
    for (const listener of [...listeners]) listener();
  });
  return {
    get: () => offer,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => {
      stop();
      listeners.clear();
    },
  };
}
