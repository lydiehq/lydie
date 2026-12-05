import { expect, test } from "bun:test";

import type { Platform } from "@lydie/platform";

import { workspacePlace } from "./workspace-place.ts";

const local = { mode: "local", persistent: true } as const;

function platform(os: "macos" | "windows", folder: boolean) {
  return {
    capabilities: { os },
    files: folder ? { folder: { id: "f", name: "Notes" } } : null,
  } as unknown as Pick<Platform, "capabilities" | "files">;
}

test("a cloud workspace is in Lydie Cloud, whatever the device", () => {
  expect(workspacePlace({ mode: "synced", persistent: true }, platform("macos", false))).toBe(
    "Lydie Cloud",
  );
});

test("a folder is on this Mac or this computer", () => {
  expect(workspacePlace(local, platform("macos", true))).toBe("On this Mac");
  expect(workspacePlace(local, platform("windows", true))).toBe("On this computer");
});

test("a local workspace without a folder is in this browser", () => {
  expect(workspacePlace(local, platform("macos", false))).toBe("In this browser");
});

test("a window that keeps nothing has no place", () => {
  expect(workspacePlace({ mode: "local", persistent: false }, platform("macos", false))).toBeNull();
  expect(
    workspacePlace({ mode: "local", persistent: true, ephemeral: true }, platform("macos", false)),
  ).toBeNull();
});
