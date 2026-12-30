// Development and end-to-end builds only (`?relay=` in boot.ts): page bodies over `@lydie/relay`
// instead of the collab service.
import type { CollabApi } from "@lydie/plugin-api/hosted";
import { createRelayCollab, stayConnected, SyncClient, webSocket } from "@lydie/relay";
import { indexedDbStorage } from "@lydie/relay/browser";
import { colourFor } from "@lydie/sync";

import { collabApi } from "./hosted.ts";

// `url` is the relay's WebSocket, with who connects as `?user=`.
export async function relayCollab(url: string): Promise<CollabApi> {
  const name = new URL(url).searchParams.get("user") ?? "Someone";
  const user = { name, color: colourFor(name) };
  const client = await SyncClient.open(indexedDbStorage(url));
  const collab = createRelayCollab({ client, user });
  const connection = stayConnected(client, webSocket(url));
  window.addEventListener("online", () => connection.wake());
  window.addEventListener("pagehide", () => {
    collab.leave();
    void client.save().catch(() => {});
  });
  return collabApi(collab, user);
}
