import type { Host } from "@lydie/app";

import type { NoWorkspaceError } from "./desktop.ts";

export type Boot =
  | { state: "loading"; label: string; slow: boolean }
  // A newer build opened the database: reloading to get it.
  | { state: "updating" }
  | { state: "other-tab" }
  | { state: "lost" }
  // `shown`: the first screen has what it reads (`Host.firstScreen`); until then the app renders
  // out of sight, over the boot frame.
  | { state: "ready"; host: Host; shown: boolean }
  | { state: "error"; error: unknown }
  | { state: "start"; start: NoWorkspaceError };

export type BootEvent =
  | { type: "progress"; label: string }
  | { type: "slow" }
  | { type: "ready"; host: Host }
  | { type: "shown" }
  | { type: "failed"; error: unknown }
  | { type: "other-tab" }
  | { type: "start"; start: NoWorkspaceError }
  | { type: "updating" }
  | { type: "lost" };

// Everything but `lost` and `shown` happens only while loading; `lost` wins from anywhere and is
// final.
export function bootReducer(boot: Boot, event: BootEvent): Boot {
  if (boot.state === "lost") return boot;
  if (event.type === "lost") return { state: "lost" };
  if (boot.state === "updating") {
    return event.type === "failed" ? { state: "error", error: event.error } : boot;
  }
  if (boot.state === "ready") return event.type === "shown" ? { ...boot, shown: true } : boot;
  if (boot.state !== "loading") return boot;
  switch (event.type) {
    case "progress":
      return { ...boot, label: event.label };
    case "slow":
      return { ...boot, slow: true };
    case "updating":
      return { state: "updating" };
    case "ready":
      return { state: "ready", host: event.host, shown: false };
    case "shown":
      return boot;
    case "failed":
      return { state: "error", error: event.error };
    case "other-tab":
      return { state: "other-tab" };
    case "start":
      return { state: "start", start: event.start };
  }
}
