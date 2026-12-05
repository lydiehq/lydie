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

test("where a workspace is kept, and none for a window that keeps nothing", () => {
  const cases: [
    Parameters<typeof workspacePlace>[0],
    ReturnType<typeof platform>,
    string | null,
  ][] = [
    [{ mode: "synced", persistent: true }, platform("macos", false), "Lydie Cloud"],
    [local, platform("macos", true), "On this Mac"],
    [local, platform("windows", true), "On this computer"],
    [local, platform("macos", false), "In this browser"],
    [{ mode: "local", persistent: false }, platform("macos", false), null],
    [{ mode: "local", persistent: true, ephemeral: true }, platform("macos", false), null],
  ];
  for (const [info, on, place] of cases) expect(workspacePlace(info, on)).toBe(place);
});
