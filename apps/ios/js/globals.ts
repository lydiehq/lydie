// The web's globals that the core and its libraries use and a bare JavaScriptCore context does not have,
// each made from the host. A script of its own, evaluated before the core's: some libraries read them as
// they load, and a bundler decides for itself which module of a script comes first.
import { answers, host, shared } from "./host.ts";
import { hostOf, hrefOf, parseAddress, shown } from "./url.ts";
import type { Address } from "./url.ts";

const target = globalThis as unknown as Record<string, unknown>;
// Only where missing, and a list of what was, for the report.
function supply(name: string, value: unknown) {
  if (target[name] !== undefined) return;
  shared.supplied.push(name);
  target[name] = value;
}

const bytesOf = (data: ArrayBuffer | ArrayBufferView): ArrayBuffer => {
  if (data instanceof ArrayBuffer) return data;
  const { buffer, byteOffset, byteLength } = data;
  return byteOffset === 0 && byteLength === buffer.byteLength
    ? (buffer as ArrayBuffer)
    : (buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer);
};

// Timers

const timers = new Map<number, { run: () => void; repeats: boolean }>();
let lastTimer = 0;
const start =
  (repeats: boolean) =>
  (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const id = ++lastTimer;
    timers.set(id, { run: () => run(...args), repeats });
    host.setTimer(id, Math.max(0, Number(ms) || 0), repeats);
    return id;
  };
const clear = (id: unknown) => {
  if (timers.delete(id as number)) host.clearTimer(id as number);
};
answers.timer = (id) => {
  const timer = timers.get(id);
  if (!timer) return;
  if (!timer.repeats) timers.delete(id);
  timer.run();
};
supply("setTimeout", start(false));
supply("setInterval", start(true));
supply("clearTimeout", clear);
supply("clearInterval", clear);
supply("queueMicrotask", (run: () => void) => void Promise.resolve().then(run));
supply("performance", { now: () => host.now() });

const print =
  (level: string) =>
  (...args: unknown[]) =>
    host.log(
      level,
      args
        .map((arg) =>
          arg instanceof Error
            ? `${arg.name}: ${arg.message}\n${arg.stack ?? ""}`
            : typeof arg === "string"
              ? arg
              : (JSON.stringify(arg) ?? String(arg)),
        )
        .join(" "),
    );
supply("console", {
  log: print("info"),
  info: print("info"),
  debug: print("debug"),
  warn: print("warn"),
  error: print("error"),
});

// Text and bytes

supply("btoa", (text: string) => {
  if (/[^\0-\xff]/.test(text)) throw new Error("btoa: a character that is no byte");
  return host.base64Encode(text);
});
supply("atob", (text: string) => {
  const decoded = host.base64Decode(text);
  if (decoded === null) throw new Error("atob: not base64");
  return decoded;
});
supply(
  "TextEncoder",
  class {
    readonly encoding = "utf-8";
    encode(text = "") {
      return new Uint8Array(host.encodeUtf8(text));
    }
  },
);
supply(
  "TextDecoder",
  class {
    readonly encoding = "utf-8";
    // The bytes of a character cut in two by the end of a chunk.
    private rest = new Uint8Array(0);
    private atStart = true;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    constructor(label = "utf-8", options: { fatal?: boolean; ignoreBOM?: boolean } = {}) {
      if (!/^utf-?8$/i.test(label)) throw new RangeError(`TextDecoder: ${label} is not supported`);
      this.fatal = options.fatal ?? false;
      this.ignoreBOM = options.ignoreBOM ?? false;
    }
    decode(data?: ArrayBuffer | ArrayBufferView, options?: { stream?: boolean }) {
      let bytes = data ? new Uint8Array(bytesOf(data)) : new Uint8Array(0);
      if (this.rest.length > 0) {
        const joined = new Uint8Array(this.rest.length + bytes.length);
        joined.set(this.rest);
        joined.set(bytes, this.rest.length);
        bytes = joined;
        this.rest = new Uint8Array(0);
      }
      if (options?.stream) {
        const whole = wholeCharacters(bytes);
        this.rest = bytes.slice(whole);
        bytes = bytes.subarray(0, whole);
      }
      let text: string | null = "";
      if (bytes.length > 0)
        text = this.fatal
          ? host.decodeUtf8Strictly(bytesOf(bytes))
          : host.decodeUtf8(bytesOf(bytes));
      if (text === null) {
        this.atStart = true;
        throw new TypeError("TextDecoder: the bytes are not UTF-8");
      }
      if (this.atStart && text !== "") {
        this.atStart = false;
        if (!this.ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      }
      if (!options?.stream) this.atStart = true;
      return text;
    }
  },
);
function wholeCharacters(bytes: Uint8Array): number {
  let at = bytes.length - 1;
  const first = Math.max(0, bytes.length - 4);
  while (at >= first && (bytes[at]! & 0xc0) === 0x80) at--;
  if (at < first) return bytes.length;
  const lead = bytes[at]!;
  const size = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return at + size > bytes.length ? at : bytes.length;
}

supply("crypto", {
  getRandomValues<T extends ArrayBufferView>(array: T): T {
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(
      new Uint8Array(host.randomBytes(array.byteLength)),
    );
    return array;
  },
  randomUUID() {
    const bytes = new Uint8Array(host.randomBytes(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  },
  subtle: {
    async digest(algorithm: string | { name: string }, data: ArrayBuffer | ArrayBufferView) {
      const name = typeof algorithm === "string" ? algorithm : algorithm.name;
      if (name.toUpperCase() !== "SHA-256") throw new Error(`digest: ${name} is not supported`);
      return host.sha256(bytesOf(data));
    },
  },
});

// The core copies only plain data with it.
supply("structuredClone", <T>(value: T): T => {
  const copy = (from: unknown): unknown => {
    if (from === null || typeof from !== "object") return from;
    if (Array.isArray(from)) return from.map(copy);
    if (from instanceof Map) return new Map([...from].map(([k, v]) => [copy(k), copy(v)]));
    if (from instanceof Set) return new Set([...from].map(copy));
    if (from instanceof Date) return new Date(from);
    if (from instanceof ArrayBuffer) return from.slice(0);
    if (ArrayBuffer.isView(from)) return (from as Uint8Array).slice();
    return Object.fromEntries(Object.entries(from).map(([key, inner]) => [key, copy(inner)]));
  };
  return copy(value) as T;
});

// Streams: what an export writes and whoever saves it reads, one reader at a time. Nothing is asked of the
// source until someone reads.

type Source<T> = {
  start?(controller: Controller<T>): unknown;
  pull?(controller: Controller<T>): unknown;
  cancel?(reason: unknown): unknown;
};
type Controller<T> = { enqueue(chunk: T): void; close(): void; error(error: unknown): void };
class Stream<T> {
  locked = false;
  private readonly chunks: T[] = [];
  private ending: { error: unknown } | "closed" | null = null;
  private readonly started: Promise<unknown>;
  private readonly controller: Controller<T>;
  constructor(private readonly source: Source<T> = {}) {
    this.controller = {
      enqueue: (chunk) => {
        if (this.ending) throw new TypeError("The stream has ended");
        this.chunks.push(chunk);
      },
      close: () => (this.ending ??= "closed"),
      error: (error) => {
        this.ending ??= { error };
        this.chunks.length = 0;
      },
    };
    this.started = Promise.resolve(source.start?.(this.controller));
    this.started.catch(this.controller.error);
  }
  private async next(): Promise<{ done: boolean; value?: T }> {
    await this.started;
    while (this.chunks.length === 0) {
      if (this.ending === "closed") return { done: true };
      if (this.ending) throw this.ending.error;
      // With nothing to pull, `enqueue` comes by itself later, which nothing here does.
      if (!this.source.pull) throw new TypeError("A stream without `pull` is not supported");
      try {
        await this.source.pull(this.controller);
      } catch (error) {
        this.controller.error(error);
      }
    }
    return { done: false, value: this.chunks.shift()! };
  }
  async cancel(reason?: unknown) {
    if (this.ending) return;
    this.ending = "closed";
    this.chunks.length = 0;
    await this.source.cancel?.(reason);
  }
  getReader() {
    if (this.locked) throw new TypeError("The stream has a reader");
    this.locked = true;
    let last: Promise<unknown> = Promise.resolve();
    return {
      read: () => {
        const read = last.then(() => this.next());
        last = read.catch(() => {});
        return read;
      },
      cancel: (reason?: unknown) => this.cancel(reason),
      releaseLock: () => void (this.locked = false),
    };
  }
  async *[Symbol.asyncIterator]() {
    const reader = this.getReader();
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read())
        yield next.value!;
    } finally {
      reader.releaseLock();
      await this.cancel();
    }
  }
}
supply("ReadableStream", Stream);

// Events and cancelling

type Listener = ((event: { type: string }) => void) | { handleEvent(event: object): void };
class Emitter {
  private readonly listeners = new Map<string, Map<Listener, boolean>>();
  addEventListener(type: string, listener: Listener, options?: { once?: boolean } | boolean) {
    const all = this.listeners.get(type) ?? new Map<Listener, boolean>();
    all.set(listener, typeof options === "object" && options.once === true);
    this.listeners.set(type, all);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  protected tell(event: { type: string }) {
    const handler = (this as unknown as Record<string, unknown>)[`on${event.type}`];
    if (typeof handler === "function") handler.call(this, event);
    for (const [listener, once] of [...(this.listeners.get(event.type) ?? [])]) {
      if (once) this.removeEventListener(event.type, listener);
      if (typeof listener === "function") listener.call(this as never, event);
      else listener.handleEvent(event);
    }
  }
}

const named = (name: string, message: string) => Object.assign(new Error(message), { name });
class Signal extends Emitter {
  aborted = false;
  reason: unknown = undefined;
  abort(reason: unknown) {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason ?? named("AbortError", "The operation was aborted");
    this.tell({ type: "abort" });
  }
  throwIfAborted() {
    if (this.aborted) throw this.reason;
  }
  static abort(reason?: unknown) {
    const signal = new Signal();
    signal.abort(reason);
    return signal;
  }
  static timeout(ms: number) {
    const signal = new Signal();
    setTimeout(() => signal.abort(named("TimeoutError", "The operation timed out")), ms);
    return signal;
  }
  static any(signals: Signal[]) {
    const any = new Signal();
    for (const signal of signals) {
      if (signal.aborted) {
        any.abort(signal.reason);
        break;
      }
      signal.addEventListener("abort", () => any.abort(signal.reason), { once: true });
    }
    return any;
  }
}
supply("AbortSignal", Signal);
supply(
  "AbortController",
  class {
    readonly signal = new Signal();
    abort(reason?: unknown) {
      this.signal.abort(reason);
    }
  },
);

// Addresses: what the core takes apart are absolute http, ws and app addresses.

const formEncode = (text: string) =>
  encodeURIComponent(text)
    .replace(/%20/g, "+")
    .replace(/[!'()~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
// A stray "%" stands for itself.
const formDecode = (text: string) =>
  text.replace(/\+/g, " ").replace(/(?:%[0-9a-f]{2})+/gi, (coded) => {
    try {
      return decodeURIComponent(coded);
    } catch {
      const bytes = coded.slice(1).split("%");
      return host.decodeUtf8(new Uint8Array(bytes.map((hex) => parseInt(hex, 16))).buffer);
    }
  });
class SearchParams {
  private pairs: [string, string][] = [];
  constructor(
    from: string | Record<string, string> = "",
    private readonly changed = () => {},
  ) {
    if (typeof from === "string") {
      for (const pair of from.replace(/^\?/, "").split("&").filter(Boolean)) {
        const at = pair.indexOf("=");
        this.pairs.push(
          at < 0
            ? [formDecode(pair), ""]
            : [formDecode(pair.slice(0, at)), formDecode(pair.slice(at + 1))],
        );
      }
    } else this.pairs = Object.entries(from).map(([key, value]) => [key, String(value)]);
  }
  get = (key: string) => this.pairs.find(([name]) => name === key)?.[1] ?? null;
  has = (key: string) => this.pairs.some(([name]) => name === key);
  set(key: string, value: string) {
    const at = this.pairs.findIndex(([name]) => name === key);
    this.pairs = this.pairs.filter(([name], index) => name !== key || index === at);
    if (at < 0) this.pairs.push([key, String(value)]);
    else this.pairs[at] = [key, String(value)];
    this.changed();
  }
  append(key: string, value: string) {
    this.pairs.push([key, String(value)]);
    this.changed();
  }
  delete(key: string) {
    this.pairs = this.pairs.filter(([name]) => name !== key);
    this.changed();
  }
  toString = () => this.pairs.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join("&");
  [Symbol.iterator] = () => this.pairs[Symbol.iterator]();
}
supply("URLSearchParams", SearchParams);
class WebAddress {
  private at: Address;
  readonly searchParams: SearchParams;
  constructor(address: string | { href: string }, base?: string | { href: string }) {
    this.at = parseAddress(
      String(address),
      base === undefined ? undefined : parseAddress(String(base)),
    );
    this.searchParams = new SearchParams(this.search, () => {
      const query = this.searchParams.toString();
      this.at = { ...this.at, search: query ? `?${query}` : "" };
    });
  }
  get protocol() {
    return this.at.protocol;
  }
  get host() {
    return hostOf(this.at);
  }
  get hostname() {
    return this.at.hostname ?? "";
  }
  get port() {
    return this.at.port;
  }
  get pathname() {
    return this.at.pathname;
  }
  get search() {
    return shown(this.at.search);
  }
  get hash() {
    return shown(this.at.hash);
  }
  get origin() {
    return /^(https?|wss?|ftp):$/.test(this.protocol) ? `${this.protocol}//${this.host}` : "null";
  }
  get href() {
    return hrefOf(this.at);
  }
  toString() {
    return this.href;
  }
  toJSON() {
    return this.href;
  }
}
supply("URL", WebAddress);

// The network

class HeaderList {
  private readonly values = new Map<string, string>();
  constructor(from?: Record<string, string> | [string, string][] | HeaderList) {
    const entries = from ? (Symbol.iterator in from ? [...from] : Object.entries(from)) : [];
    for (const [name, value] of entries as [string, string][]) this.set(name, value);
  }
  get = (name: string) => this.values.get(name.toLowerCase()) ?? null;
  has = (name: string) => this.values.has(name.toLowerCase());
  set(name: string, value: string) {
    this.values.set(name.toLowerCase(), String(value));
  }
  forEach(run: (value: string, name: string) => void) {
    this.values.forEach(run);
  }
  [Symbol.iterator]() {
    return this.values[Symbol.iterator]();
  }
}
supply("Headers", HeaderList);

type Read = { done: boolean; value?: Uint8Array };
class Body {
  private readonly chunks: Uint8Array[] = [];
  private waiting: { resolve(read: Read): void; reject(error: unknown): void } | null = null;
  private isDone = false;
  private error: unknown = null;
  constructor(private readonly cancelled: () => void) {}
  push(chunk: Uint8Array) {
    if (this.waiting) {
      this.waiting.resolve({ done: false, value: chunk });
      this.waiting = null;
    } else this.chunks.push(chunk);
  }
  finish(error: unknown = null) {
    this.isDone = true;
    this.error = error;
    if (error) this.waiting?.reject(error);
    else this.waiting?.resolve({ done: true });
    this.waiting = null;
  }
  read = (): Promise<Read> => {
    const value = this.chunks.shift();
    if (value) return Promise.resolve({ done: false, value });
    if (this.error) return Promise.reject(this.error);
    if (this.isDone) return Promise.resolve({ done: true });
    return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
  };
  getReader() {
    return {
      read: this.read,
      cancel: async () => {
        this.cancelled();
        this.finish();
      },
      releaseLock() {},
    };
  }
  async bytes(): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for (let next = await this.read(); !next.done; next = await this.read())
      parts.push(next.value!);
    if (parts.length === 1) return parts[0]!;
    const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }
}

class Answer {
  readonly ok: boolean;
  constructor(
    readonly status: number,
    readonly statusText: string,
    readonly headers: HeaderList,
    readonly body: Body,
  ) {
    this.ok = status >= 200 && status < 300;
  }
  arrayBuffer = async () => bytesOf(await this.body.bytes());
  text = async () => host.decodeUtf8(await this.arrayBuffer());
  json = async () => JSON.parse(await this.text()) as unknown;
}

// One made here, as an answer that is kept.
supply(
  "Response",
  class extends Answer {
    constructor(
      from: string | ReadableStream<Uint8Array> | null = null,
      init: { status?: number; statusText?: string; headers?: Record<string, string> } = {},
    ) {
      const body = new Body(() => {});
      if (typeof from === "string") body.push(new Uint8Array(host.encodeUtf8(from)));
      if (from && typeof from !== "string") body.read = from.getReader().read as typeof body.read;
      else body.finish();
      super(init.status ?? 200, init.statusText ?? "", new HeaderList(init.headers), body);
    }
  },
);

type Request = {
  resolve(answer: Answer): void;
  reject(error: unknown): void;
  body: Body;
  ended(): void;
};
const requests = new Map<number, Request>();
function forget(id: number): Request | undefined {
  const request = requests.get(id);
  requests.delete(id);
  request?.ended();
  return request;
}
let lastRequest = 0;
supply(
  "fetch",
  (
    address: string,
    init: {
      method?: string;
      headers?: ConstructorParameters<typeof HeaderList>[0];
      body?: string | ArrayBuffer | ArrayBufferView;
      signal?: Signal;
      // "error": the request fails where the server sends it on. It is followed otherwise, unless it signs in
      // (Network.swift).
      redirect?: string;
    } = {},
  ) =>
    new Promise<Answer>((resolve, reject) => {
      const { signal } = init;
      if (signal?.aborted) return reject(signal.reason);
      const id = ++lastRequest;
      const cancel = () => {
        if (forget(id)) host.cancelFetch(id);
      };
      const body = new Body(cancel);
      const abort = () => {
        cancel();
        reject(signal!.reason);
        body.finish(signal!.reason);
      };
      // A signal can outlive many requests.
      const ended = () => signal?.removeEventListener("abort", abort);
      requests.set(id, { resolve, reject, body, ended });
      signal?.addEventListener("abort", abort, { once: true });
      const headers: string[] = [];
      new HeaderList(init.headers).forEach((value, name) => headers.push(name, value));
      const sent = init.body;
      host.fetch(
        id,
        init.method ?? "GET",
        String(address),
        headers,
        sent === undefined || sent === null || typeof sent === "string"
          ? (sent ?? null)
          : bytesOf(sent),
        init.redirect !== "error",
      );
    }),
);
answers.response = (id, status, statusText, pairs) => {
  const request = requests.get(id);
  if (!request) return;
  const headers = new HeaderList();
  for (let i = 0; i < pairs.length; i += 2) headers.set(pairs[i]!, pairs[i + 1]!);
  request.resolve(new Answer(status, statusText, headers, request.body));
};
answers.chunk = (id, data) => requests.get(id)?.body.push(new Uint8Array(data));
answers.end = (id) => forget(id)?.body.finish();
answers.fail = (id, message) => {
  const request = forget(id);
  const error = new TypeError(message);
  request?.reject(error);
  request?.body.finish(error);
};

const sockets = new Map<number, Socket>();
let lastSocket = 0;
class Socket extends Emitter {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType = "arraybuffer";
  readyState = 0;
  readonly url: string;
  private readonly id = ++lastSocket;
  constructor(url: string | { href: string }) {
    super();
    this.url = typeof url === "string" ? url : url.href;
    sockets.set(this.id, this);
    host.socketOpen(this.id, this.url);
  }
  send(data: string | ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== 1) throw new Error("The socket is not open");
    host.socketSend(this.id, typeof data === "string" ? data : bytesOf(data));
  }
  close(code = 1000, reason = "") {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    host.socketClose(this.id, code, reason);
  }
  hear(kind: string, data: string | ArrayBuffer | null, code: number) {
    if (kind === "open") this.readyState = 1;
    if (kind === "close") {
      this.readyState = 3;
      sockets.delete(this.id);
    }
    const reason = kind === "close" ? (data ?? "") : undefined;
    this.tell({ type: kind, data, code, reason, wasClean: code === 1000, target: this } as never);
  }
}
supply("WebSocket", Socket);
answers.socketEvent = (id, kind, data, code) => sockets.get(id)?.hear(kind, data, code);
