import type { Platform } from "@lydie/platform";
import type { BackendInfo } from "@lydie/plugin-api";

// Where this window's notes are kept, for the workspace button's tooltip; null where the window says
// so itself (the site's try-out, a browser that keeps nothing).
export function workspacePlace(
  info: Pick<BackendInfo, "mode" | "persistent" | "ephemeral">,
  platform: Pick<Platform, "capabilities" | "scope">,
): string | null {
  if (info.ephemeral || !info.persistent) return null;
  if (info.mode === "synced") return "Lydie Cloud";
  if (platform.scope.kind !== "local") return "In this browser";
  return platform.capabilities.os === "macos" ? "On this Mac" : "On this computer";
}
