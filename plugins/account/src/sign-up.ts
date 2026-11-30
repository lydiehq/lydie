import type { AccountApi } from "@lydie/plugin-api/hosted";

// What putting this window's workspace in Lydie Cloud is called: a move where the local workspace
// goes away once it is there (this browser's), a copy where it stays (a folder).
export function toCloud(api: Pick<AccountApi, "handoff"> | null | undefined) {
  return api?.handoff?.discard ? "Move to cloud" : "Copy to cloud";
}
