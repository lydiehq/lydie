// How the popup and settings page ask the background to connect (`background.ts`).
import type { ConnectFailure } from "./oauth.ts";

export type ConnectMessage = {
  type: "lydie-clipper/connect";
  // The server's API; the settings' server (Lydie Cloud unless changed) when left out.
  apiUrl?: string;
  chooseWorkspace?: boolean;
  // Open the popup again once connected (the popup closed when the sign-in window opened).
  reopenPopup?: boolean;
};

export type ConnectReply =
  | { ok: true; workspace: string }
  | { ok: false; reason: ConnectFailure; message: string };

export function isConnectMessage(value: unknown): value is ConnectMessage {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "lydie-clipper/connect"
  );
}

export function requestConnect(message: Omit<ConnectMessage, "type">): Promise<ConnectReply> {
  return chrome.runtime.sendMessage<ConnectMessage, ConnectReply>({
    type: "lydie-clipper/connect",
    ...message,
  });
}
