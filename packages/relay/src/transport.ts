import { CLOSE, decodeRelay, encode } from "./protocol.ts";

export type Link = { send(bytes: Uint8Array): void; close(): void };
// `code`: why it ended, one of `CLOSE` when the relay said so.
export type Handlers = {
  message(bytes: Uint8Array): void;
  close(code?: number, reason?: string): void;
};
// Opens a connection to the relay; the client sends through the returned link.
export type Transport = (handlers: Handlers) => Link;

export type Meter = {
  up: number;
  down: number;
  messagesUp: number;
  messagesDown: number;
  // Every message as it crossed, when asked for.
  frames?: Uint8Array[];
};

export function meter(frames = false): Meter {
  return { up: 0, down: 0, messagesUp: 0, messagesDown: 0, frames: frames ? [] : undefined };
}

export type WebSocketOptions = {
  // The token to sign in with, asked for anew for every connection; null when nobody is signed in.
  // When it throws the connection ends and may be tried again.
  token?: () => Promise<string | null>;
  counts?: Meter;
};

// The token is the first message, as text: a URL ends up in logs. It is fetched before the socket
// opens, because the relay gives a connection only seconds to say who it is.
export function webSocket(url: string, { token, counts }: WebSocketOptions = {}): Transport {
  return (handlers) => {
    const queue: Uint8Array<ArrayBuffer>[] = [];
    let ws: WebSocket | null = null;
    let isOpen = false;
    let isClosed = false;
    const end = (code?: number, reason?: string) => {
      if (isClosed) return;
      isClosed = true;
      handlers.close(code, reason);
    };
    const open = (credential: string | null) => {
      if (isClosed) return;
      const socket = new WebSocket(url);
      ws = socket;
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (credential !== null) socket.send(credential);
        isOpen = true;
        for (const bytes of queue.splice(0)) socket.send(bytes);
      };
      socket.onmessage = (event) => {
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        if (counts) {
          counts.down += bytes.byteLength;
          counts.messagesDown++;
          counts.frames?.push(bytes);
        }
        handlers.message(bytes);
      };
      socket.onclose = (event) => end(event.code, event.reason);
    };
    if (token) {
      token().then(
        (credential) =>
          credential === null ? end(CLOSE.signedOut, "signed out") : open(credential),
        (error: unknown) => end(CLOSE.again, `no token: ${String(error)}`),
      );
    } else open(null);
    return {
      send(bytes) {
        const own = bytes.slice();
        if (counts) {
          counts.up += own.byteLength;
          counts.messagesUp++;
          counts.frames?.push(own);
        }
        // While it closes nothing gets through any more, and the client sends it again.
        if (!isOpen) queue.push(own);
        else if (ws!.readyState === WebSocket.OPEN) ws!.send(own);
      },
      close: () => (ws ? ws.close() : end()),
    };
  };
}

export type HeartbeatOptions = {
  // Ask whether the relay is there after this long without a message from it.
  everyMs: number;
  // Give the connection up when nothing has come this long after asking.
  answerMs?: number;
  // The longest that wait gets, see below.
  maxAnswerMs?: number;
};

// Ends a connection that has died without either end being told, as when a laptop changes networks.
// An answer waits behind whatever the relay is still sending, and a large first message can take
// longer than the wait: after a connection on which nothing arrived the next one waits twice as long.
export function heartbeat(
  transport: Transport,
  { everyMs, answerMs = everyMs, maxAnswerMs = 5 * 60_000 }: HeartbeatOptions,
): Transport {
  let patience = answerMs;
  return (handlers) => {
    let state: "listening" | "asked" | "closing" | "closed" = "listening";
    let timer: ReturnType<typeof setTimeout>;
    let hasHeard = false;
    const end = (code?: number, reason?: string) => {
      if (state === "closed") return;
      state = "closed";
      clearTimeout(timer);
      handlers.close(code, reason);
    };
    const listen = () => {
      state = "listening";
      clearTimeout(timer);
      timer = setTimeout(ask, everyMs);
    };
    const ask = () => {
      state = "asked";
      link.send(encode({ type: "ping" }));
      timer = setTimeout(() => {
        if (!hasHeard) patience = Math.min(maxAnswerMs, patience * 2);
        end(undefined, "silent");
        link.close();
      }, patience);
    };
    const link = transport({
      message(bytes) {
        if (state === "closing" || state === "closed") return;
        hasHeard = true;
        patience = answerMs;
        listen();
        if (isPong(bytes)) return;
        handlers.message(bytes);
      },
      close: end,
    });
    listen();
    return {
      send: (bytes) => link.send(bytes),
      close() {
        if (state === "closing" || state === "closed") return;
        state = "closing";
        clearTimeout(timer);
        link.close();
      },
    };
  };
}

// Only a message this short can be one, so a large one is not decoded twice.
const isPong = (bytes: Uint8Array) => bytes.byteLength === 1 && decodeRelay(bytes).type === "pong";
