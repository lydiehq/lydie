import type { SyncClient } from "./client.ts";
import { heartbeat } from "./transport.ts";
import type { Transport } from "./transport.ts";

export type KeptConnection = {
  // Tries again now instead of sitting out the wait; also after signing in again.
  wake(): void;
  // Disconnects and stays so.
  stop(): void;
};

export type ConnectionOptions = {
  minMs?: number;
  maxMs?: number;
  // How long the relay may be silent before it is asked whether it is there, and how long it then
  // has to answer. 0: never ask.
  heartbeatMs?: number;
};

// Connects a client, and again whenever the connection is lost, waiting longer each time. Not after
// the relay refused who this is (`signed-out`, `no-access`): that ends with `wake`.
export function stayConnected(
  client: SyncClient,
  transport: Transport,
  { minMs = 500, maxMs = 30_000, heartbeatMs = 20_000 }: ConnectionOptions = {},
): KeptConnection {
  const watched = heartbeatMs ? heartbeat(transport, { everyMs: heartbeatMs }) : transport;
  let isStopped = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const connect = () => {
    if (isStopped) return;
    cancel();
    client.connect(watched);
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
      isStopped = true;
      off();
      cancel();
      client.disconnect();
    },
  };
}
