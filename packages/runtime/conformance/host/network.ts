import { after, hex, same, thrown } from "./case.ts";
import type { HostCase, Scope } from "./case.ts";

// "localhost:<port>", where nobody answers.
const nobody = async ({ fetch }: Scope, server: string) => (await fetch(`${server}/nobody`)).text();
const RETRY_MS = 5_000;

const requests: HostCase[] = [
  {
    global: "fetch",
    name: "sends the method, the headers and a text",
    async run({ fetch }, server) {
      const answer = await fetch(`${server}/echo?a=1`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Lydie": "Yes" },
        body: '{"title":"Ø"}',
      });
      return same(await answer.json(), {
        method: "PATCH",
        query: "?a=1",
        type: "application/json",
        lydie: "Yes",
        bytes: hex(new TextEncoder().encode('{"title":"Ø"}')),
      });
    },
  },
  {
    global: "fetch",
    name: "sends bytes, those of a view and no others",
    async run({ fetch }, server) {
      const body = Uint8Array.from([9, 0, 255, 128, 9]).subarray(1, 4);
      const answer = await fetch(`${server}/echo`, { method: "PUT", body });
      return same(((await answer.json()) as { bytes: string }).bytes, "00ff80");
    },
  },
  {
    global: "fetch",
    name: "answers bytes as they are, and names of headers in any case",
    async run({ fetch }, server) {
      const answer = await fetch(`${server}/bytes`);
      return same(
        [
          answer.ok,
          answer.status,
          answer.headers.get("x-MIXED-case"),
          hex(await answer.arrayBuffer()),
        ],
        [true, 200, "Value", "00ff80feff"],
      );
    },
  },
  {
    global: "fetch",
    name: "resolves for a refusal, with its body, and for an answer that has none",
    async run({ fetch }, server) {
      const refused = await fetch(`${server}/refused`);
      const empty = await fetch(`${server}/empty`, { method: "DELETE" });
      return same(
        [
          refused.ok,
          refused.status,
          await refused.json(),
          empty.ok,
          empty.status,
          await empty.text(),
        ],
        [false, 422, { error: { code: "no" } }, true, 204, ""],
      );
    },
  },
  {
    global: "fetch",
    name: "gives a body in pieces as they come, long before it ends",
    async run({ fetch, TextDecoder }, server) {
      // The server goes on once it hears that the first piece was read.
      const id = `${Math.random()}`;
      const answer = await fetch(`${server}/stream?id=${id}`);
      const reader = answer.body!.getReader();
      const decoder = new TextDecoder();
      const first = decoder.decode((await reader.read()).value, { stream: true });
      await fetch(`${server}/go-on?id=${id}`);
      let rest = "";
      for (let next = await reader.read(); !next.done; next = await reader.read())
        rest += decoder.decode(next.value, { stream: true });
      return same([first, rest], ["first\n", "second €\nthird\n"]);
    },
  },
  {
    global: "fetch",
    name: "aborted while its body comes, fails the reading with the reason and lets the server go",
    async run(scope, server) {
      const { fetch, AbortController } = scope;
      const id = `${Math.random()}`;
      const controller = new AbortController();
      const answer = await fetch(`${server}/stream?id=${id}`, { signal: controller.signal });
      const reader = answer.body!.getReader();
      await reader.read();
      const reading = thrown(() => reader.read());
      controller.abort();
      const name = await reading;
      const isLeft = await comes(scope, async () => {
        const told = await fetch(`${server}/left?id=${id}`);
        return (await told.text()) === "yes";
      });
      return same([name, isLeft], ["AbortError", true]);
    },
  },
  {
    global: "fetch",
    name: "a body that is let go of ends at the server too",
    async run(scope, server) {
      const id = `${Math.random()}`;
      const reader = (await scope.fetch(`${server}/stream?id=${id}`)).body!.getReader();
      await reader.read();
      await reader.cancel();
      const isLeft = await comes(scope, async () => {
        const told = await scope.fetch(`${server}/left?id=${id}`);
        return (await told.text()) === "yes";
      });
      return same(isLeft, true);
    },
  },
  {
    global: "fetch",
    name: "aborted before or while it waits, fails; after its end, nothing does",
    async run(scope, server) {
      const { fetch, AbortController, AbortSignal } = scope;
      const gone = new AbortController();
      gone.abort();
      const before = await thrown(() => fetch(`${server}/bytes`, { signal: gone.signal }));
      const late = await thrown(() =>
        fetch(`${server}/never`, { signal: AbortSignal.timeout(50) }),
      );
      const done = new AbortController();
      const answer = await fetch(`${server}/bytes`, { signal: done.signal });
      const bytes = await answer.arrayBuffer();
      done.abort();
      await after(scope, 10);
      // Safari says AbortError for a timeout too, and the core asks the signal.
      return same([before, late !== null, bytes.byteLength], ["AbortError", true, 5]);
    },
  },
  {
    global: "fetch",
    name: "fails with an Error that says something when nobody answers",
    async run(scope, server) {
      const address = await nobody(scope, server);
      try {
        await scope.fetch(`http://${address}/`);
        return "it did not fail";
      } catch (error) {
        const { name, message } = error as Error;
        return name !== "AbortError" && typeof message === "string" && message !== ""
          ? null
          : `${name}: ${message}`;
      }
    },
  },
  {
    global: "fetch",
    name: "fails when the connection is cut in the middle of a body",
    async run({ fetch }, server) {
      const answer = await fetch(await (await fetch(`${server}/cut`)).text());
      return (await thrown(() => answer.arrayBuffer())) === null ? "it did not fail" : null;
    },
  },
  {
    global: "fetch",
    name: 'redirect "error": fails, and the token goes nowhere',
    async run({ fetch }, server) {
      const id = `${Math.random()}`;
      const headers = { authorization: "Bearer secret" };
      const name = await thrown(() =>
        fetch(`${server}/elsewhere?id=${id}`, { headers, redirect: "error" }),
      );
      const seen = await (await fetch(`${server}/seen?id=${id}`)).text();
      return same([name !== null, seen], [true, "no"]);
    },
  },
  {
    global: "fetch",
    name: 'credentials "omit": sends no cookie that the server set',
    async run({ fetch }, server) {
      const init = { credentials: "omit" } as const;
      await (await fetch(`${server}/cookie`, init)).text();
      return same(await (await fetch(`${server}/cookie`, init)).text(), "none");
    },
  },
];

async function comes(scope: Scope, is: () => Promise<boolean>): Promise<boolean> {
  const until = scope.performance.now() + RETRY_MS;
  while (scope.performance.now() < until) {
    if (await is()) return true;
    await after(scope, 50);
  }
  return false;
}

type Heard = { type: string; data?: unknown; code?: number; reason?: string };

// A socket, and what it said, each thing once it was asked for.
function listen({ WebSocket }: Scope, address: string) {
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";
  const heard: Heard[] = [];
  const waiting: ((next: Heard) => void)[] = [];
  const hear = (next: Heard) => {
    const wants = waiting.shift();
    if (wants) wants(next);
    else heard.push(next);
  };
  socket.addEventListener("open", () => hear({ type: "open" }));
  socket.addEventListener("message", ({ data }) => hear({ type: "message", data }));
  socket.addEventListener("close", ({ code, reason }) => hear({ type: "close", code, reason }));
  const next = () =>
    new Promise<Heard>((resolve) => {
      const first = heard.shift();
      if (first) resolve(first);
      else waiting.push(resolve);
    });
  return { socket, next, heard };
}

const sockets: HostCase[] = [
  {
    global: "WebSocket",
    name: "sends and gets bytes and text, each as what it was, in order",
    async run(scope, server) {
      const { socket, next } = listen(scope, `${server.replace("http", "ws")}/socket`);
      const states = [socket.readyState];
      const opened = (await next()).type;
      states.push(socket.readyState);
      const big = new Uint8Array(300_000).fill(7);
      socket.send(Uint8Array.from([9, 1, 2, 9]).subarray(1, 3));
      socket.send("tekst ø");
      socket.send(big);
      const [bytes, text, all] = [await next(), await next(), await next()];
      for (let i = 0; i < 50; i++) socket.send(`${i}`);
      const order: unknown[] = [];
      for (let i = 0; i < 50; i++) order.push(Number((await next()).data));
      socket.close();
      const isOrdered = order.every((value, i) => value === i);
      return same(
        [
          states,
          opened,
          hex(bytes.data as ArrayBuffer),
          text.data,
          (all.data as ArrayBuffer).byteLength,
          isOrdered,
        ],
        [[0, 1], "open", "0102", "tekst ø", big.length, true],
      );
    },
  },
  {
    global: "WebSocket",
    name: "says with what code and reason the server closed it",
    async run(scope, server) {
      const { socket, next } = listen(scope, `${server.replace("http", "ws")}/socket`);
      await next();
      socket.send("close me");
      return same(
        [await next(), socket.readyState],
        [{ type: "close", code: 4403, reason: "forbidden" }, 3],
      );
    },
  },
  {
    global: "WebSocket",
    name: "closed here, says so once, and nothing after",
    async run(scope, server) {
      const { socket, next, heard } = listen(scope, `${server.replace("http", "ws")}/socket`);
      await next();
      socket.close(4001, "enough");
      socket.close(4002, "again");
      // What was on its way may still come before the end.
      let last = await next();
      while (last.type === "message") last = await next();
      await after(scope, 50);
      return same([last.type, last.code, heard, socket.readyState], ["close", 4001, [], 3]);
    },
  },
  {
    global: "WebSocket",
    name: "a connection that ends without a word closes with 1006",
    async run(scope, server) {
      const { socket, next } = listen(scope, `${server.replace("http", "ws")}/socket`);
      await next();
      socket.send("vanish");
      const { type, code } = await next();
      return same([type, code], ["close", 1006]);
    },
  },
  {
    global: "WebSocket",
    name: "closes when nobody answers, and never opens",
    async run(scope, server) {
      const { next, heard } = listen(scope, `ws://${await nobody(scope, server)}/`);
      const { type, code } = await next();
      return same([type, code, heard], ["close", 1006, []]);
    },
  },
];

export const network: HostCase[] = [...requests, ...sockets].map((each) => ({
  ...each,
  needsServer: true,
}));
