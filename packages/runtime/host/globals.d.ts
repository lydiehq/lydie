// What the core may assume of the JavaScript it runs in, besides the language (ES2022): each global, with
// the members the core uses and no more. A host supplies these; `../conformance/host` tests how they must
// behave. Every package of the core is type-checked against this file alone (its tsconfig.portable.json).

type HostTimer = number | object;
// Called with nothing. `never` lets a promise's `resolve` be given as it is.
type HostRun = (...nothing: never[]) => void;
declare function setTimeout(run: HostRun, ms?: number): HostTimer;
declare function clearTimeout(timer: HostTimer | undefined): void;
declare function setInterval(run: HostRun, ms?: number): HostTimer;
declare function clearInterval(timer: HostTimer | undefined): void;
declare function queueMicrotask(run: () => void): void;

// Milliseconds that only go up. The time of day is the language's `Date`.
declare var performance: { now(): number };

declare var console: { warn(...said: unknown[]): void; error(...said: unknown[]): void };

declare var crypto: {
  getRandomValues<T extends Uint8Array>(bytes: T): T;
  subtle: {
    digest(algorithm: "SHA-256", data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>;
  };
};

// Plain data only: objects, arrays, Map, Set, Date and bytes.
declare function structuredClone<T>(value: T): T;

// Latin-1 only, as on the web: text goes through TextEncoder first.
declare function btoa(binary: string): string;
declare function atob(base64: string): string;

interface TextEncoder {
  encode(text: string): Uint8Array<ArrayBuffer>;
}
declare var TextEncoder: { new (): TextEncoder };

interface TextDecoder {
  decode(bytes?: ArrayBuffer | Uint8Array, options?: { stream?: boolean }): string;
}
declare var TextDecoder: {
  new (label?: "utf-8", options?: { fatal?: boolean; ignoreBOM?: boolean }): TextDecoder;
};

interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  throwIfAborted(): void;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}
declare var AbortSignal: {
  any(signals: AbortSignal[]): AbortSignal;
  timeout(ms: number): AbortSignal;
};
interface AbortController {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}
declare var AbortController: { new (): AbortController };

interface URLSearchParams {
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): void;
  toString(): string;
}
declare var URLSearchParams: { new (from?: Record<string, string>): URLSearchParams };

// Absolute addresses. One that is none throws.
interface URL {
  readonly searchParams: URLSearchParams;
  readonly href: string;
  readonly protocol: string;
  readonly host: string;
  readonly hostname: string;
  readonly pathname: string;
  toString(): string;
}
declare var URL: { new (address: string | URL): URL };

type HeadersInit = Headers | Record<string, string>;
interface Headers {
  get(name: string): string | null;
  has(name: string): boolean;
  set(name: string, value: string): void;
}
declare var Headers: { new (from?: HeadersInit): Headers };

interface RequestInit {
  method?: string;
  headers?: HeadersInit;
  body?: string | Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
  // "error": an answer that sends the request elsewhere fails it, so that a token does not go along.
  redirect?: "error";
  // No cookie is sent or kept.
  credentials?: "omit";
}
interface Response {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: Headers;
  // PowerSync's: the download, as it comes.
  readonly body: ReadableStream<Uint8Array<ArrayBuffer>> | null;
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}
declare var Response: {
  new (body: string, init?: { status?: number; headers?: Record<string, string> }): Response;
};
declare function fetch(address: string, init?: RequestInit): Promise<Response>;

interface ReadableStream<T> {
  getReader(): { read(): Promise<{ done: boolean; value?: T }>; cancel(): Promise<void> };
}
declare var ReadableStream: {
  new <T>(source: {
    start?(controller: ReadableStreamDefaultController<T>): void;
    pull?(): Promise<void>;
    cancel?(reason: unknown): Promise<void>;
  }): ReadableStream<T>;
};
interface ReadableStreamDefaultController<T> {
  enqueue(chunk: T): void;
  close(): void;
  error(error: unknown): void;
}

// Hocuspocus's, which has the editor's connection: the core itself opens no socket.
interface WebSocketEvent {
  readonly data?: string | ArrayBuffer;
  readonly code?: number;
  readonly reason?: string;
}
interface WebSocket {
  binaryType: "arraybuffer";
  readonly readyState: number;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: WebSocketEvent) => void,
  ): void;
  removeEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: WebSocketEvent) => void,
  ): void;
}
declare var WebSocket: { new (address: string): WebSocket };
