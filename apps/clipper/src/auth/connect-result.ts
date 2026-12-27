// Telling the person how signing in ended. The popup that asked is gone by then (the sign-in window
// took its focus), so a failure is kept until the popup or the settings page shows it.
import type { Store } from "../connections.ts";
import type { ConnectReply } from "./messages.ts";

export type ConnectFrom = "popup" | "settings";

const key = (from: ConnectFrom) => `connectFailure:${from}`;

// The failure to show, once.
export async function takeConnectFailure(from: ConnectFrom, store: Store): Promise<string | null> {
  const message = await store.get(key(from));
  if (typeof message !== "string") return null;
  await store.remove(key(from));
  return message;
}

export type Toolbar = {
  popupIsOpen(): Promise<boolean>;
  openPopup(): Promise<void>;
  badge(text: string): Promise<void>;
};

export async function presentConnectResult(
  reply: ConnectReply,
  from: ConnectFrom,
  toolbar: Toolbar,
  store: Store,
): Promise<void> {
  if (!reply.ok && reply.reason === "cancelled") return;
  // A popup that is still there gets the reply itself.
  if (from === "popup" && (await toolbar.popupIsOpen())) return;
  if (reply.ok) await store.remove(key(from));
  else await store.set(key(from), reply.message);
  if (from === "settings") return;
  // Refused without a focused browser window.
  await toolbar.openPopup().catch(() => toolbar.badge(reply.ok ? "✓" : "!"));
}
