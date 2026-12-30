import type { SyncClient } from "./client.ts";
import type { Transport } from "./transport.ts";

export type KeptConnection = {
  // Tries again now instead of sitting out the wait.
  wake(): void;
  // Disconnects and stays so.
  stop(): void;
};

// Connects a client, and again whenever the connection is lost, waiting longer each time.
export function stayConnected(
  client: SyncClient,
  transport: Transport,
  { minMs = 500, maxMs = 30_000 }: { minMs?: number; maxMs?: number } = {},
): KeptConnection {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const connect = () => {
    cancel();
    client.connect(transport);
  };
  const off = client.subscribe((event) => {
    if (event.type !== "state") return;
    cancel();
    if (event.state === "online") attempt = 0;
    if (event.state !== "offline") return;
    const wait = Math.min(maxMs, minMs * 2 ** attempt++);
    timer = setTimeout(connect, wait * (0.5 + Math.random() / 2));
  });
  connect();
  return {
    wake: connect,
    stop() {
      off();
      cancel();
      client.disconnect();
    },
  };
}
