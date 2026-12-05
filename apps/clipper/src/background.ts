// The service worker: runs "Connect to Lydie" for the popup and the settings page, since the
// popup closes as soon as the sign-in window takes focus, and sets the toolbar icon for the
// colour scheme the offscreen page reports (`toolbar-icon.ts`).
import { connect } from "./auth/connect.ts";
import type { ConnectMessage, ConnectReply } from "./auth/messages.ts";
import { isConnectMessage } from "./auth/messages.ts";
import { ConnectError } from "./auth/oauth.ts";
import { connectionLabel, defaultDeps, serverSetting } from "./connections.ts";
import { isSchemeMessage, toolbarIcon } from "./toolbar-icon.ts";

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

async function watchScheme(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.MATCH_MEDIA],
    justification: "The toolbar icon follows the light or dark colour scheme.",
  });
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, reply) => {
  if (isSchemeMessage(message)) {
    void chrome.action.setIcon({ path: toolbarIcon(message.dark) });
    return false;
  }
  if (!isConnectMessage(message)) return false;
  void handle(message).then(reply);
  return true;
});

// On every start of the worker: an icon set here lasts only until the browser closes. Two starts
// at once both try to open the page, and the second is refused.
void watchScheme().catch(() => {});
