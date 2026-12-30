// The service worker: signs in ("Connect to Lydie") and saves clips for the popup, which closes as
// soon as it loses focus, and sets the toolbar icon for the colour scheme the offscreen page
// reports (`toolbar-icon.ts`).
import type { Toolbar } from "./auth/connect-result.ts";
import { presentConnectResult } from "./auth/connect-result.ts";
import { connect } from "./auth/connect.ts";
import type { ConnectMessage, ConnectReply } from "./auth/messages.ts";
import { isConnectMessage } from "./auth/messages.ts";
import { ConnectError } from "./auth/oauth.ts";
import { fromOwnPage } from "./auth/sender.ts";
import {
  connectionLabel,
  defaultDeps,
  serverSetting,
  sessionStore,
  setServerSetting,
} from "./connections.ts";
import { nativeClient } from "./native/client.ts";
import { isTakersMessage, refreshTakers } from "./takers.ts";
import { isSchemeMessage, toolbarIcon } from "./toolbar-icon.ts";
import {
  createSaver,
  isSaveMessage,
  isSaveStateMessage,
  runSave,
  saveFailure,
} from "./ui/save-job.ts";
import type { SaveMessage, SaveRecord } from "./ui/save-job.ts";

// Chrome stops an idle service worker after 30 s, even with a sign-in window open; a call to an
// extension API resets that timer.
const KEEP_ALIVE_MS = 20_000;

async function keepAlive<T>(run: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEP_ALIVE_MS);
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

const signInWindow = {
  get redirectUri() {
    return chrome.identity.getRedirectURL();
  },
  async open(url: string) {
    const redirected = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    if (!redirected) throw new Error("It gave no answer.");
    return redirected;
  },
};

const toolbar: Toolbar = {
  async popupIsOpen() {
    const contextTypes = [chrome.runtime.ContextType.POPUP];
    return (await chrome.runtime.getContexts({ contextTypes })).length > 0;
  },
  openPopup: () => chrome.action.openPopup(),
  badge: (text) => chrome.action.setBadgeText({ text }),
};

async function signIn(message: ConnectMessage): Promise<ConnectReply> {
  try {
    const apiUrl = message.apiUrl ?? (await serverSetting());
    const connection = await connect(
      { apiUrl, ...(message.chooseWorkspace ? { chooseWorkspace: true } : {}) },
      signInWindow,
      defaultDeps(),
    );
    if (message.apiUrl) await setServerSetting(message.apiUrl);
    return { ok: true, workspace: connectionLabel(connection) };
  } catch (error) {
    if (error instanceof ConnectError) {
      return { ok: false, reason: error.reason, message: error.message };
    }
    return { ok: false, reason: "failed", message: String(error) };
  }
}

async function handleConnect(message: ConnectMessage): Promise<ConnectReply> {
  const reply = await signIn(message);
  const from = message.reopenPopup ? "popup" : "settings";
  await presentConnectResult(reply, from, toolbar, sessionStore).catch(() => undefined);
  return reply;
}

const saver = createSaver({
  store: { ...sessionStore, all: () => chrome.storage.session.get(null) },
  run: runSave,
  failure: saveFailure,
  async onFailed() {
    if (!(await toolbar.popupIsOpen())) await toolbar.badge("!");
  },
});

let saves = 0;

async function handleSave(message: SaveMessage, reply: (record: SaveRecord) => void) {
  saves += 1;
  try {
    await keepAlive(async () => {
      const { accepted, finished } = saver.start(message);
      reply(await accepted);
      await finished;
    });
  } finally {
    saves -= 1;
    // An open port keeps the app's relay, and this worker, running.
    if (saves === 0) nativeClient().close();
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

chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
  if (!fromOwnPage(sender, { id: chrome.runtime.id, origin: chrome.runtime.getURL("") })) {
    return false;
  }
  if (isSchemeMessage(message)) {
    void chrome.action.setIcon({ path: toolbarIcon(message.dark) });
    return false;
  }
  if (isConnectMessage(message)) {
    void keepAlive(() => handleConnect(message)).then(reply);
    return true;
  }
  if (isTakersMessage(message)) {
    void keepAlive(() => refreshTakers(message.connectionId)).then(reply, () => reply(null));
    return true;
  }
  if (isSaveMessage(message)) {
    void handleSave(message, reply);
    return true;
  }
  if (isSaveStateMessage(message)) {
    void saver.state(message.tabId, message.url).then(reply, () => reply(null));
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (String(reason) !== "install") return;
  void chrome.tabs.create({ url: chrome.runtime.getURL("options.html?welcome") });
});

// Scripts in web pages, the reader among them, may not reach the tokens.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

// On every start of the worker: an icon set here lasts only until the browser closes. Two starts
// at once both try to open the page, and the second is refused.
void watchScheme().catch(() => {});
