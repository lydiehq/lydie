// The service worker: runs "Connect to Lydie" for the popup and the settings page, since the
// popup closes as soon as the sign-in window takes focus.
import { connect } from "./auth/connect.ts";
import type { ConnectMessage, ConnectReply } from "./auth/messages.ts";
import { isConnectMessage } from "./auth/messages.ts";
import { ConnectError } from "./auth/oauth.ts";
import { connectionLabel, defaultDeps, serverSetting } from "./connections.ts";

// Chrome stops an idle service worker after 30 s, even with a sign-in window open; a call to an
// extension API resets that timer.
const KEEP_ALIVE_MS = 20_000;

const signInWindow = {
  get redirectUri() {
    return chrome.identity.getRedirectURL();
  },
  async open(url: string) {
    const redirected = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    if (!redirected) throw new Error("closed");
    return redirected;
  },
};

async function handle(message: ConnectMessage): Promise<ConnectReply> {
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEP_ALIVE_MS);
  try {
    const apiUrl = message.apiUrl ?? (await serverSetting());
    const connection = await connect(
      { apiUrl, ...(message.chooseWorkspace ? { chooseWorkspace: true } : {}) },
      signInWindow,
      defaultDeps(),
    );
    // Needs Chrome 127 and a focused window; otherwise the person opens it themselves.
    if (message.reopenPopup) await chrome.action.openPopup().catch(() => undefined);
    return { ok: true, workspace: connectionLabel(connection) };
  } catch (error) {
    if (error instanceof ConnectError) {
      return { ok: false, reason: error.reason, message: error.message };
    }
    return { ok: false, reason: "failed", message: String(error) };
  } finally {
    clearInterval(keepAlive);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, reply) => {
  if (!isConnectMessage(message)) return false;
  void handle(message).then(reply);
  return true;
});
