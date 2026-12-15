// The updater's state and the only ways it changes. Electron-free.
import type { UpdateState } from "@lydie/platform";

export type UpdateEvent =
  | { type: "check" }
  | { type: "available"; version: string; releaseUrl: string | null; installable: boolean }
  | { type: "not-available" }
  | { type: "download" }
  | {
      type: "progress";
      percent: number;
      transferred: number;
      total: number;
      bytesPerSecond: number;
    }
  | { type: "downloaded"; version: string }
  | { type: "error"; message: string };

// The next state, or `state` itself when the event does not apply to it (a check while one runs
// or a download is under way, a second download, a late event of an earlier check).
export function nextUpdateState(state: UpdateState, event: UpdateEvent): UpdateState {
  const s = state.status;
  switch (event.type) {
    case "check":
      return s === "idle" || s === "not-available" || s === "available" || s === "error"
        ? { status: "checking" }
        : state;
    case "available":
      return s === "checking"
        ? {
            status: "available",
            version: event.version,
            releaseUrl: event.releaseUrl,
            installable: event.installable,
          }
        : state;
    case "not-available":
      return s === "checking" ? { status: "not-available" } : state;
    case "download":
      return s === "available" && state.installable
        ? { status: "downloading", percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 }
        : state;
    case "progress":
      return s === "downloading"
        ? {
            status: "downloading",
            percent: event.percent,
            transferred: event.transferred,
            total: event.total,
            bytesPerSecond: event.bytesPerSecond,
          }
        : state;
    case "downloaded":
      return s === "downloading" ? { status: "downloaded", version: event.version } : state;
    case "error":
      return s === "checking" || s === "downloading" || s === "available"
        ? { status: "error", message: event.message }
        : state;
  }
}
