import { isSchemeMessage, toolbarIcon } from "./toolbar-icon.ts";

async function watchScheme(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.MATCH_MEDIA],
    justification: "The toolbar icon follows the light or dark colour scheme.",
  });
}

chrome.runtime.onMessage.addListener((message: unknown) => {
  if (isSchemeMessage(message)) void chrome.action.setIcon({ path: toolbarIcon(message.dark) });
});

// On every start of the worker: an icon set here lasts only until the browser closes. Two starts
// at once both try to open the page, and the second is refused.
void watchScheme().catch(() => {});
