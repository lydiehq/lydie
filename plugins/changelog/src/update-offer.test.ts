import { describe, expect, test } from "bun:test";

import type { Updater, UpdateState } from "@lydie/plugin-api";

import { createOfferStore, nextOffer } from "./update-offer.ts";
import type { UpdateOffer } from "./update-offer.ts";

function fakeUpdater(initial: UpdateState = { status: "idle" }) {
  let state = initial;
  const listeners = new Set<(state: UpdateState) => void>();
  const calls: string[] = [];
  const updater: Updater = {
    state: () => state,
    onStateChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check: async () => void calls.push("check"),
    download: async () => void calls.push("download"),
    restartToUpdate: () => void calls.push("restartToUpdate"),
  };
  const set = (next: UpdateState) => {
    state = next;
    for (const listener of [...listeners]) listener(next);
  };
  return { updater, set, calls };
}

const RELEASE = "https://github.com/lydiehq/lydie/releases/tag/v2.0.0-alpha.4";

const available = (installable: boolean, version = "2.0.0-alpha.4"): UpdateState => ({
  status: "available",
  version,
  releaseUrl: RELEASE,
  installable,
});

describe("nextOffer", () => {
  test("a downloaded update offers a restart", () => {
    expect(nextOffer({ status: "downloaded", version: "2.0.0-alpha.4" }, null)).toEqual({
      kind: "restart",
      version: "2.0.0-alpha.4",
    });
  });

  test("an update this build can install shows nothing until it is downloaded", () => {
    expect(nextOffer(available(true), null)).toBeNull();
    expect(
      nextOffer(
        { status: "downloading", percent: 40, transferred: 4, total: 10, bytesPerSecond: 1 },
        null,
      ),
    ).toBeNull();
  });

  test("an update this build cannot install offers the release page", () => {
    expect(nextOffer(available(false), null)).toEqual({
      kind: "download",
      version: "2.0.0-alpha.4",
      releaseUrl: RELEASE,
    });
    // Without a page there is nothing to offer.
    const noPage: UpdateState = {
      status: "available",
      version: "2.0.0-alpha.4",
      releaseUrl: null,
      installable: false,
    };
    expect(nextOffer(noPage, null)).toBeNull();
  });

  test("an offer stays while a later check runs or fails", () => {
    const offer = nextOffer(available(false), null);
    expect(nextOffer({ status: "checking" }, offer)).toBe(offer);
    expect(nextOffer({ status: "error", message: "offline" }, offer)).toBe(offer);
    expect(nextOffer(available(false), offer)).toBe(offer);
  });

  test("a check that finds nothing takes the offer away", () => {
    const offer: UpdateOffer = { kind: "download", version: "2.0.0-alpha.4", releaseUrl: RELEASE };
    expect(nextOffer({ status: "not-available" }, offer)).toBeNull();
  });

  test("a newer release replaces the offer", () => {
    const offer = nextOffer(available(false), null);
    expect(nextOffer(available(false, "2.0.0-alpha.5"), offer)).toEqual({
      kind: "download",
      version: "2.0.0-alpha.5",
      releaseUrl: RELEASE,
    });
  });
});

describe("createOfferStore", () => {
  test("follows the updater and tells its listeners only when the offer changes", () => {
    const fake = fakeUpdater();
    const store = createOfferStore(fake.updater);
    let calls = 0;
    store.subscribe(() => calls++);
    expect(store.get()).toBeNull();

    fake.set({ status: "checking" });
    fake.set(available(true));
    fake.set({
      status: "downloading",
      percent: 50,
      transferred: 5,
      total: 10,
      bytesPerSecond: 1,
    });
    expect(calls).toBe(0);

    fake.set({ status: "downloaded", version: "2.0.0-alpha.4" });
    expect(store.get()).toEqual({ kind: "restart", version: "2.0.0-alpha.4" });
    expect(calls).toBe(1);

    store.dispose();
    fake.set({ status: "not-available" });
    expect(calls).toBe(1);
  });
});
