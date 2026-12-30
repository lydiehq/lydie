import { expect, test } from "bun:test";

import type { ToastOptions, Updater, UpdateState } from "@lydie/plugin-api";

import { runUpdateCommand } from "./update-command.ts";

// An updater whose check and download end in the given states, as the desktop's does.
function fakeUpdater(initial: UpdateState, found?: UpdateState, downloaded?: UpdateState) {
  let state = initial;
  const calls: string[] = [];
  const updater: Updater = {
    state: () => state,
    onStateChange: () => () => {},
    check: async () => {
      calls.push("check");
      if (found) state = found;
    },
    download: async () => {
      calls.push("download");
      if (state.status === "available" && !state.installable) {
        throw new Error("This build cannot install updates; download the release instead");
      }
      if (downloaded) state = downloaded;
    },
    restartToUpdate: () => void calls.push("restartToUpdate"),
  };
  const toasts: ToastOptions[] = [];
  const opened: string[] = [];
  const run = () =>
    runUpdateCommand({
      updater,
      notify: (toast) => void toasts.push(toast),
      openUrl: (url) => void opened.push(url),
    });
  return { run, calls, toasts, opened };
}

const RELEASE = "https://github.com/lydiehq/lydie/releases/tag/v2.0.0-alpha.4";
const VERSION = "2.0.0-alpha.4";

test("a new version is downloaded and offered as a restart, which nothing does unasked", async () => {
  const fake = fakeUpdater(
    { status: "idle" },
    { status: "available", version: VERSION, releaseUrl: RELEASE, installable: true },
    { status: "downloaded", version: VERSION },
  );
  await fake.run();
  expect(fake.calls).toEqual(["check", "download"]);

  const ready = fake.toasts.at(-1);
  expect(ready?.title).toBe("Lydie 2.0.0-alpha.4 is ready");
  ready?.action?.onPress();
  expect(fake.calls).toEqual(["check", "download", "restartToUpdate"]);
});

test("a build that cannot install updates is sent to the release instead of downloading", async () => {
  const fake = fakeUpdater(
    { status: "idle" },
    { status: "available", version: VERSION, releaseUrl: RELEASE, installable: false },
  );
  await fake.run();
  expect(fake.calls).toEqual(["check"]);
  expect(fake.toasts).toHaveLength(1);
  expect(fake.toasts[0]?.kind).toBe("info");

  fake.toasts[0]?.action?.onPress();
  expect(fake.opened).toEqual([RELEASE]);
});

test("a downloaded update restarts without checking again", async () => {
  const fake = fakeUpdater({ status: "downloaded", version: VERSION });
  await fake.run();
  expect(fake.calls).toEqual(["restartToUpdate"]);
  expect(fake.toasts).toEqual([]);
});

test("a check that fails says why", async () => {
  const fake = fakeUpdater({ status: "idle" }, { status: "error", message: "net::ERR_FAILED" });
  await fake.run();
  expect(fake.toasts).toEqual([
    { title: "Could not update Lydie", description: "net::ERR_FAILED", kind: "error" },
  ]);
});
