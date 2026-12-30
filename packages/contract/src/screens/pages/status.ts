// As much of a hosted workspace's sync status as Home speaks of.
export type SyncState = {
  state: "signed-out" | "auth-expired" | "offline" | "connecting" | "syncing" | "synced" | "error";
  pendingOperations: number;
  rejected: number;
  outdated: boolean;
  // Why, as `SyncStatus` of @lydie/sync has it.
  reason?:
    | "outdated"
    | "stalled"
    | "storage-full"
    | "token-refused"
    | "upload"
    | "download"
    | "checkpoint"
    | null;
  // The first download is not done: a workspace without pages may only not have arrived.
  awaitingFirstSync: boolean;
};

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

export function syncLine(status: SyncState): string {
  if (status.rejected > 0) return `${plural(status.rejected, "change")} could not be saved`;
  switch (status.state) {
    case "signed-out":
    case "auth-expired":
      return "Sign in again to sync";
    case "offline":
      return status.pendingOperations > 0
        ? `Offline, ${plural(status.pendingOperations, "change")} waiting`
        : "Offline";
    case "error":
      if (status.outdated) return "Update Lydie to sync";
      if (status.reason === "storage-full") return "Free up space to sync";
      if (status.reason === "stalled") return "Close other Lydie tabs to sync";
      return "Could not sync";
    case "connecting":
    case "syncing":
      return "Syncing";
    case "synced":
      return "Synced";
  }
}

// Only what the person may want to know or do something about.
export function homeNotice(status: SyncState): string | null {
  const well =
    status.state === "synced" || status.state === "syncing" || status.state === "connecting";
  return well && status.rejected === 0 ? null : syncLine(status);
}
