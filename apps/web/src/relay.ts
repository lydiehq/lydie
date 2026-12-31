// Development and end-to-end builds only (`?relay=` in boot.ts): page bodies over `@lydie/relay`
// instead of the collab service.
import type { CollabApi } from "@lydie/plugin-api/hosted";
import { createRelayCollab, stayConnected, SyncClient, webSocket } from "@lydie/relay";
import { indexedDbStorage } from "@lydie/relay/browser";
import { colourFor, textIn, wordsOf } from "@lydie/sync";

import { collabApi } from "./hosted.ts";

// `url` is the relay's WebSocket, with who connects as `?user=`. `tokenUrl` answers with the token to
// sign in with, as text, or with 401 when nobody is signed in.
export async function relayCollab(url: string, tokenUrl: string | null): Promise<CollabApi> {
  const name = new URL(url).searchParams.get("user") ?? "Someone";
  const user = { name, color: colourFor(name) };
  const client = await SyncClient.open(indexedDbStorage(url));
  client.onRefused = (refusals) => console.warn("relay: changes were refused", refusals);
  const person = (id: string) => ({ name: id, color: colourFor(id) });
  const collab = createRelayCollab({ client, user, person });
  const token = async (from: string) => {
    const response = await fetch(from);
    if (response.status === 401) return null;
    if (!response.ok) throw new Error(`the token: ${response.status}`);
    return response.text();
  };
  const signIn = tokenUrl ? { token: () => token(tokenUrl) } : {};
  const connection = stayConnected(client, webSocket(url, signIn));
  window.addEventListener("online", () => connection.wake());
  window.addEventListener("pagehide", () => {
    collab.leave();
    void client.save().catch(() => {});
  });
  const open = (id: string) => {
    const page = collab.open(id);
    return Object.assign(page, { hasText: textIn(page.ydoc), text: () => wordsOf(page.ydoc) });
  };
  return collabApi({ ...collab, open }, user);
}
