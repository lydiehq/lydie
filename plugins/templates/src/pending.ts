// A template someone asked for that this window has not added yet. Signing in, or picking
// another workspace, reloads the window, often at another URL: the request waits here (the
// plugin's storage, on this device) and the window that opens next picks it up.
import type { PluginStorage } from "@lydie/plugin-api";

export const PENDING_KEY = "pending";
// Long enough to sign up and confirm an email address; short enough that a request left behind
// does not come back days later.
export const PENDING_MS = 30 * 60_000;

export type Pending = {
  slug: string;
  at: number;
  // Add it as soon as a window shows this workspace (the person chose it and the window moved).
  // Absent: show the dialog again.
  target?: string;
};

export function readPending(storage: PluginStorage, now = Date.now()): Pending | null {
  const value = storage.get<Pending>(PENDING_KEY);
  if (!value || typeof value.slug !== "string" || typeof value.at !== "number") return null;
  if (now - value.at > PENDING_MS || value.at > now + 60_000) {
    storage.set(PENDING_KEY, null);
    return null;
  }
  return value;
}

export function writePending(
  storage: PluginStorage,
  pending: Omit<Pending, "at">,
  now = Date.now(),
) {
  storage.set(PENDING_KEY, { ...pending, at: now });
}

export function clearPending(storage: PluginStorage) {
  storage.set(PENDING_KEY, null);
}
