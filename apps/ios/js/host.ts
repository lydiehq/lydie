// What Swift gives the core, all of it. Nothing here blocks but the last group: an answer comes later, by
// one of the functions in `Answers`, which Swift calls on the core's own thread.
export type SqlValue = string | number | null | ArrayBuffer | Uint8Array;

export type Host = {
  log(level: string, message: string): void;
  setTimer(id: number, ms: number, repeats: boolean): void;
  clearTimer(id: number): void;

  // A connection has a queue of its own; calls on it run in order. The answer is `settle(call, …)`.
  sqlOpen(call: number, path: string, readOnly: boolean): void;
  sqlRun(call: number, connection: number, sql: string, parameters: SqlValue[]): void;
  // One statement with many sets of parameters, in the transaction that is open.
  sqlBatch(call: number, connection: number, sql: string, sets: SqlValue[][]): void;
  sqlClose(call: number, connection: number): void;

  // Answers `response`, then `chunk`s, then `end`, or `fail`.
  fetch(
    request: number,
    method: string,
    url: string,
    headers: string[],
    body: string | ArrayBuffer | null,
    // Whether it may be sent on to another address.
    follows: boolean,
  ): void;
  cancelFetch(request: number): void;

  socketOpen(socket: number, url: string): void;
  socketSend(socket: number, data: string | ArrayBuffer): void;
  socketClose(socket: number, code: number, reason: string): void;

  // Anything else the app does for the core, by name, with JSON both ways (js/phone/native.ts).
  native(call: number, name: string, json: string): void;
  // Null where there is no file.
  fileRead(call: number, path: string): void;
  // Moved into place whole.
  fileWrite(call: number, path: string, data: ArrayBuffer): void;

  secret(call: number, action: "get" | "set" | "delete", key: string, value: string | null): void;

  // At once, because the web's own functions are.
  randomBytes(count: number): ArrayBuffer;
  sha256(data: ArrayBuffer): ArrayBuffer;
  encodeUtf8(text: string): ArrayBuffer;
  decodeUtf8(data: ArrayBuffer): string;
  // Null when the bytes are no UTF-8.
  decodeUtf8Strictly(data: ArrayBuffer): string | null;
  base64Encode(latin1: string): string;
  base64Decode(text: string): string | null;
  now(): number;

  // What the core tells the app.
  emit(channel: string, json: string): void;
};

export type SqlAnswer = { rows: Record<string, unknown>[]; changes: number; lastId: number };

export type Answers = {
  settle(call: number, error: string | null, value: unknown): void;
  timer(id: number): void;
  response(request: number, status: number, statusText: string, headers: string[]): void;
  chunk(request: number, data: ArrayBuffer): void;
  end(request: number): void;
  fail(request: number, message: string): void;
  socketEvent(
    socket: number,
    kind: "open" | "message" | "close" | "error",
    data: string | ArrayBuffer | null,
    code: number,
  ): void;
};

type Pending = { resolve(value: unknown): void; reject(error: Error): void };
// Two scripts have this module, the globals' and the core's, and share what it keeps.
const scope = globalThis as unknown as {
  __host: Host;
  __answers?: Answers;
  __asked?: { pending: Map<number, Pending>; calls: number; supplied: string[] };
};
export const host = scope.__host;
export const shared: NonNullable<typeof scope.__asked> = (scope.__asked ??= {
  pending: new Map(),
  calls: 0,
  supplied: [],
});
const { pending } = shared;

export function ask<T>(send: (call: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const call = ++shared.calls;
    pending.set(call, { resolve: resolve as Pending["resolve"], reject });
    send(call);
  });
}

export const answers: Answers = (scope.__answers ??= {
  settle(call, error, value) {
    const waiting = pending.get(call);
    if (!waiting) return;
    pending.delete(call);
    if (error === null) waiting.resolve(value);
    else waiting.reject(new Error(error));
  },
  timer() {},
  response() {},
  chunk() {},
  end() {},
  fail() {},
  socketEvent() {},
});
