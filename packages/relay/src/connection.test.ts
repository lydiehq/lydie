import { afterEach, expect, test } from "bun:test";

import { append, noise, PAGE, statesSeen, until } from "../test/devices.ts";
import { TestRelay } from "../test/test-relay.ts";
import { SyncClient } from "./client.ts";
import { createRelayCollab } from "./collab.ts";
import { stayConnected } from "./connection.ts";
import type { ConnectionOptions } from "./connection.ts";
import { CLOSE, encode } from "./protocol.ts";
import type { RelayMessage } from "./protocol.ts";
import { webSocket } from "./transport.ts";
import type { Transport } from "./transport.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

function keep(transport: Transport, options: ConnectionOptions = {}) {
  const client = new SyncClient();
  const collab = createRelayCollab({ client });
  const connection = stayConnected(client, transport, { minMs: 1, maxMs: 5, ...options });
  cleanup.push(() => connection.stop());
  return { client, collab, connection };
}

test("a token is asked for on every connection and is the first message, as text", async () => {
  const got: unknown[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (request, bun) => (bun.upgrade(request) ? undefined : new Response("no")),
    websocket: {
      message(ws, message) {
        got.push(typeof message === "string" ? message : "binary");
        if (typeof message !== "string") ws.close(CLOSE.restart);
      },
    },
  });
  cleanup.push(() => void server.stop(true));
  let asked = 0;
  const token = async () => {
    if (++asked === 2) throw new Error("the network is down");
    return `token-${asked}`;
  };
  keep(webSocket(`ws://localhost:${server.port}`, { token }));
  await until(() => got.length >= 4, "two connections");
  expect(got.slice(0, 4)).toEqual(["token-1", "binary", "token-3", "binary"]);
});

for (const [code, state, shown] of [
  [CLOSE.signedOut, "signed-out", "auth-expired"],
  [CLOSE.noAccess, "no-access", "no-access"],
] as const) {
  test(`after close code ${code} it is ${state}, does not try again by itself, and keeps what was typed`, async () => {
    const relay = new TestRelay();
    const wire = relay.serve();
    cleanup.push(() => void wire.stop());
    let opened = 0;
    const socket = webSocket(`${wire.url}/?user=ada`);
    const { client, collab, connection } = keep((handlers) => {
      opened++;
      return socket(handlers);
    });
    const page = collab.open(PAGE);
    append(page.ydoc, "Before.");
    await page.whenSynced();
    const states = statesSeen(client);
    relay.cut("ada", code);
    await until(() => client.state === state, "the end");
    append(page.ydoc, "Typed after.");
    // Long enough for several tries.
    await Bun.sleep(50);
    expect(opened).toBe(1);
    expect(states).toEqual(["online", state]);
    expect(collab.status.get().connection).toBe(shown);
    const isOut = state === "no-access";
    expect(page.state.get()).toMatchObject({
      status: isOut ? "unavailable" : "auth-expired",
      readOnly: isOut,
      keptUnsent: isOut,
      unsent: true,
    });

    relay.restore("ada");
    connection.wake();
    await page.whenSynced();
    expect(page.state.get()).toMatchObject({ status: "synced", readOnly: false, unsent: false });
  });
}

test("what is typed while the socket closes goes over the next one, without an error", async () => {
  const relay = new TestRelay();
  const wire = relay.serve();
  cleanup.push(() => void wire.stop());
  const sockets: WebSocket[] = [];
  const Native = globalThis.WebSocket;
  globalThis.WebSocket = class extends Native {
    constructor(url: string | URL) {
      super(url);
      sockets.push(this);
    }
    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (this.readyState !== Native.OPEN) throw new Error("sent on a closing socket");
      super.send(data);
    }
  };
  cleanup.push(() => void (globalThis.WebSocket = Native));
  const { client } = keep(webSocket(`${wire.url}/?user=ada`));
  await client.whenIdle();
  sockets[0]!.close();
  client.presence(PAGE, new Uint8Array([1]));
  append(client.doc(PAGE), "Typed as it closed.");
  await until(() => sockets.length > 1 && client.idle, "the next connection");
  expect(relay.head).toBe(1);
});

test("nobody signed in is signed out without a connection", async () => {
  const { client } = keep(webSocket("ws://localhost:1", { token: async () => null }));
  await until(() => client.state === "signed-out", "it");
});

test("a connection that goes silent is given up, and what was typed goes over the next", async () => {
  const relay = new TestRelay();
  let opened = 0;
  let isSilent = false;
  // The first one neither delivers nor closes any more once it is silent, as a dead network.
  const { client } = keep(
    (handlers) => {
      const isFirst = ++opened === 1;
      const inner = relay.transport("ada")({
        message: (bytes) => void (isFirst && isSilent ? null : handlers.message(bytes)),
        close: (code) => void (isFirst ? null : handlers.close(code)),
      });
      return {
        send: (bytes) => void (isFirst && isSilent ? null : inner.send(bytes)),
        close: () => {},
      };
    },
    { heartbeatMs: 20 },
  );
  await client.whenIdle();
  // Quiet, not dead: the relay answers.
  await Bun.sleep(100);
  expect(opened).toBe(1);

  isSilent = true;
  const since = performance.now();
  append(client.doc(PAGE), "Typed into the void.");
  await client.whenIdle();
  expect(opened).toBe(2);
  expect(performance.now() - since).toBeLessThan(2_000);
  expect(relay.head).toBe(1);
});

test("a first copy that takes far longer than the heartbeat waits comes over one connection", async () => {
  const relay = new TestRelay();
  const writer = new SyncClient();
  cleanup.push(() => writer.disconnect());
  writer.connect(relay.transport("ada"));
  for (let i = 0; i < 24; i++) append(writer.doc(`p${i}`), noise(400));
  await writer.whenIdle();
  let opened = 0;
  let messages = 0;
  const slow: Transport = (handlers) => {
    opened++;
    // A line that takes 15 ms for each kilobyte, one message after another.
    let line = Promise.resolve();
    return relay.transport("bob")({
      ...handlers,
      message(bytes) {
        messages++;
        const ms = (bytes.byteLength / 1024) * 15;
        line = line.then(() => Bun.sleep(ms)).then(() => handlers.message(bytes));
      },
    });
  };
  relay.partBytes = 2048;
  const { client } = keep(slow, { heartbeatMs: 100 });
  await client.whenIdle();
  expect(client.ids()).toHaveLength(24);
  expect(messages).toBeGreaterThan(8);
  expect(opened).toBe(1);
  relay.partBytes = Infinity;
  opened = 0;
  const { client: other } = keep(slow, { heartbeatMs: 100 });
  await until(() => opened > 1 || other.idle, "it to be given up");
  expect(opened).toBeGreaterThan(1);
});

test("a first message that takes longer than the heartbeat still arrives in the end", async () => {
  const relay = new TestRelay();
  let opened = 0;
  const { client } = keep(
    (handlers) => {
      opened++;
      return relay.transport("ada")({
        ...handlers,
        message: (bytes) => void setTimeout(() => handlers.message(bytes), 150),
      });
    },
    { heartbeatMs: 20 },
  );
  await client.whenIdle();
  expect(opened).toBeGreaterThan(1);
});

// A connection that ends at once, or first greets the client when `greets` says so.
function failing(greets: () => boolean = () => false) {
  const opened: number[] = [];
  const transport: Transport = (handlers) => {
    opened.push(performance.now());
    const isUp = greets();
    queueMicrotask(() => {
      if (isUp) handlers.message(encode(GREETING));
      handlers.close();
    });
    return { send() {}, close() {} };
  };
  return { opened, transport };
}
const GREETING = {
  type: "sync",
  user: "ada",
  history: "h",
  from: 0,
  head: 0,
  items: [],
  records: [],
  gone: [],
  level: "none",
  levels: [],
  upTo: "",
  isLast: true,
} as const satisfies RelayMessage;

test("the wait grows with every attempt that fails, and starts over after one that got through", async () => {
  let isUp = false;
  const { opened, transport } = failing(() => isUp);
  const waits = () => opened.slice(1).map((at, i) => at - opened[i]!);
  keep(transport, { minMs: 4, maxMs: 1_000, heartbeatMs: 0 });
  await until(() => opened.length === 6, "five attempts");
  expect(waits().at(-1)!).toBeGreaterThan(4 * 8 * 0.5);
  isUp = true;
  await until(() => opened.length === 7, "one that gets through");
  await until(() => opened.length === 8, "the next");
  // The seventh in a row would have been 128 ms at the least.
  expect(waits().at(-1)!).toBeLessThan(100);
});

test("a connection that was stopped while it waited is not opened again", async () => {
  const { opened, transport } = failing();
  const { client, connection } = keep(transport, { minMs: 20, maxMs: 20, heartbeatMs: 0 });
  await until(() => client.state === "offline", "the first to end");
  connection.stop();
  // Longer than the wait it was in.
  await Bun.sleep(60);
  connection.wake();
  expect(opened).toHaveLength(1);
});
