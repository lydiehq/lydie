import { afterEach, expect, test } from "bun:test";

import type { Updater, UpdateState } from "@lydie/plugin-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { UpdatesRow } from "./UpdatesRow.tsx";

afterEach(cleanup);

// An updater that finds `found` on a check and is downloaded at once.
function fakeUpdater(found: UpdateState) {
  let state: UpdateState = { status: "idle" };
  const listeners = new Set<(state: UpdateState) => void>();
  const calls: string[] = [];
  const set = (next: UpdateState) => {
    state = next;
    for (const listener of [...listeners]) listener(next);
  };
  const updater: Updater = {
    state: () => state,
    onStateChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async check() {
      calls.push("check");
      set(found);
    },
    async download() {
      calls.push("download");
      if (state.status === "available") set({ status: "downloaded", version: state.version });
    },
    restartToUpdate: () => void calls.push("restartToUpdate"),
  };
  return { updater, calls, set };
}

test("checking finds a version, downloads it and offers a restart", async () => {
  const fake = fakeUpdater({
    status: "available",
    version: "2.0.0-alpha.4",
    releaseUrl: null,
    installable: true,
  });
  render(<UpdatesRow updater={fake.updater} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  });
  expect(fake.calls).toEqual(["check", "download"]);
  expect(screen.getByText(/Lydie 2\.0\.0-alpha\.4 is ready/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
  expect(fake.calls).toEqual(["check", "download", "restartToUpdate"]);
});

test("a build that cannot install links to the release instead of downloading", async () => {
  const releaseUrl = "https://github.com/lydiehq/lydie/releases/tag/v2.0.0-alpha.4";
  const fake = fakeUpdater({
    status: "available",
    version: "2.0.0-alpha.4",
    releaseUrl,
    installable: false,
  });
  render(<UpdatesRow updater={fake.updater} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  });
  expect(fake.calls).toEqual(["check"]);
  expect(screen.getByText(/cannot install updates by itself/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(releaseUrl);
});

test("a failed check says why only after the person asked", async () => {
  const fake = fakeUpdater({ status: "error", message: "net::ERR_INTERNET_DISCONNECTED" });
  render(<UpdatesRow updater={fake.updater} />);
  act(() => fake.set({ status: "error", message: "background check failed" }));
  expect(screen.queryByText(/background check failed/)).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });
  expect(screen.getByText(/ERR_INTERNET_DISCONNECTED/)).toBeTruthy();
});
