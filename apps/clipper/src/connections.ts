// The connection, in the extension's local storage (never synced to other browsers: it holds the
// token). Reaching the API needs the browser's permission for its origin, asked for when the
// connection is saved (a click, which the permission prompt requires).
import type { Connection } from "./connection.ts";
import { normaliseApiUrl, validConnection } from "./connection.ts";

const KEY = "connection";

export async function loadConnection(): Promise<Connection | null> {
  const stored = (await chrome.storage.local.get(KEY))[KEY] as Connection | undefined;
  return stored && validConnection(stored) ? stored : null;
}

export function originPattern(apiUrl: string): string {
  return `${new URL(normaliseApiUrl(apiUrl)).origin}/*`;
}

// Saves the connection once the browser lets the extension reach its API. False when refused.
export async function saveConnection(connection: Connection): Promise<boolean> {
  const value = { ...connection, apiUrl: normaliseApiUrl(connection.apiUrl) };
  const granted = await chrome.permissions.request({ origins: [originPattern(value.apiUrl)] });
  if (!granted) return false;
  await chrome.storage.local.set({ [KEY]: value });
  return true;
}

export async function clearConnection(): Promise<void> {
  const stored = await loadConnection();
  await chrome.storage.local.remove(KEY);
  if (stored) await chrome.permissions.remove({ origins: [originPattern(stored.apiUrl)] });
}
