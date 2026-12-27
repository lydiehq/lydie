import { expect, test } from "bun:test";

import type { UpdateState } from "@lydie/platform";

import { nextUpdateState } from "./update-state.ts";
import type { UpdateEvent } from "./update-state.ts";

const available = {
  type: "available",
  version: "2.1.0",
  releaseUrl: null,
  installable: true,
} as const;
const progress = {
  type: "progress",
  percent: 40,
  transferred: 4,
  total: 10,
  bytesPerSecond: 1,
} as const;

function run(events: UpdateEvent[], from: UpdateState = { status: "idle" }): UpdateState {
  return events.reduce(nextUpdateState, from);
}

test("check, download, install", () => {
  expect(run([{ type: "check" }, available, { type: "download" }, progress])).toMatchObject({
    status: "downloading",
    percent: 40,
  });
  expect(
    run([{ type: "check" }, available, { type: "download" }, { type: "downloaded", version: "2" }]),
  ).toEqual({ status: "downloaded", version: "2" });
});

test("a check during a download, or once downloaded, changes nothing", () => {
  const downloading = run([{ type: "check" }, available, { type: "download" }, progress]);
  expect(nextUpdateState(downloading, { type: "check" })).toBe(downloading);
  expect(nextUpdateState(downloading, { type: "download" })).toBe(downloading);
  const downloaded: UpdateState = { status: "downloaded", version: "2" };
  expect(nextUpdateState(downloaded, { type: "check" })).toBe(downloaded);
  expect(nextUpdateState(downloaded, available)).toBe(downloaded);
  expect(nextUpdateState(downloaded, { type: "error", message: "late" })).toBe(downloaded);
});

test("checking twice in a row is one check", () => {
  const checking = run([{ type: "check" }]);
  expect(nextUpdateState(checking, { type: "check" })).toBe(checking);
});

test("a download starts only from an installable update", () => {
  const idle: UpdateState = { status: "idle" };
  expect(nextUpdateState(idle, { type: "download" })).toBe(idle);
  const notInstallable = run([{ type: "check" }, { ...available, installable: false }]);
  expect(nextUpdateState(notInstallable, { type: "download" })).toBe(notInstallable);
});

test("events without a check are ignored; a failed check can be retried", () => {
  const idle: UpdateState = { status: "idle" };
  expect(nextUpdateState(idle, available)).toBe(idle);
  expect(nextUpdateState(idle, progress)).toBe(idle);
  const failed = run([{ type: "check" }, { type: "error", message: "offline" }]);
  expect(failed).toEqual({ status: "error", message: "offline" });
  expect(nextUpdateState(failed, { type: "check" })).toEqual({ status: "checking" });
});

test("disabled stays disabled", () => {
  const disabled: UpdateState = { status: "disabled", reason: "development" };
  for (const event of [{ type: "check" }, available, { type: "download" }] as UpdateEvent[]) {
    expect(nextUpdateState(disabled, event)).toBe(disabled);
  }
});
