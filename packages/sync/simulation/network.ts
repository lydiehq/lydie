// The network between one device and the server. HTTP requests each take their own time, so they
// overtake one another; what goes through one socket or one download stays in order, which TCP
// promises. Everything else can go wrong, and a plan says when.
import type { Process, World } from "./world.ts";

export type HttpRequest = {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | Uint8Array | null;
};
export type HttpAnswer = { status: number; body?: unknown; headers?: Record<string, string> };
// An answer that goes on: lines, for as long as it is open.
export type StreamAnswer = { open(peer: LinePeer): void };
export type LinePeer = { line(text: string): void; end(): void; onClosed(run: () => void): void };
export type SocketPeer = {
  send(data: Uint8Array): void;
  close(code: number, reason: string): void;
  readyState: number;
};
export type SocketHandler = {
  message(data: Uint8Array): void;
  closed(code: number, reason: string): void;
};

export type Service = {
  http(request: HttpRequest): Promise<HttpAnswer | StreamAnswer>;
  socket(url: string, peer: SocketPeer): SocketHandler | null;
};

export type HttpFault =
  // It never reached the server; it did and the answer was lost; it was sent twice (a proxy).
  | { kind: "request lost" }
  | { kind: "answer lost" }
  | { kind: "sent twice" }
  | { kind: "status"; status: number };

// One message that takes longer than the rest, so that whatever goes another way overtakes it. What
// follows it in the same socket or download waits behind it.
export type Held = "request" | "answer" | "stream" | "socket up" | "socket down";

type Live = { owner: Process | null; cut(reason: "silent" | "closed"): void };

export class Link {
  online = true;
  // Round trips take between these, in milliseconds.
  latency: [number, number] = [5, 60];
  // For the requests to come, one each. `on`: only for one whose path has this in it.
  readonly faults: { fault: HttpFault; on: string | null }[] = [];
  readonly holds: { on: Held; ms: number }[] = [];
  requests = 0;
  bytesUp = 0;
  readonly byPath = new Map<string, number>();
  private readonly live = new Set<Live>();

  constructor(
    private readonly world: World,
    private readonly device: string,
    private readonly service: Service,
  ) {}

  private wait(): number {
    const [from, to] = this.latency;
    return this.world.random(`net ${this.device}`).between(from, to) / 2;
  }
  private waitOn(on: Held): number {
    const at = this.holds.findIndex((hold) => hold.on === on);
    return this.wait() + (at < 0 ? 0 : this.holds.splice(at, 1)[0]!.ms);
  }
  // Connections a process has open.
  openBy(process: Process): number {
    return [...this.live].filter(({ owner }) => owner === process).length;
  }

  setOnline(online: boolean): void {
    this.online = online;
    if (!online) this.cut("closed");
  }
  // Every connection there is now ends; `silent`: without either side being told.
  cut(reason: "silent" | "closed" = "closed"): void {
    for (const connection of [...this.live]) connection.cut(reason);
  }

  // `fetch`, for whichever process of the device calls it.
  fetch = (address: string, init: RequestInit = {}): Promise<Response> => {
    const { world, service } = this;
    const owner = world.owner;
    const url = new URL(address);
    const signal = init.signal as AbortSignal | undefined;
    const raw = init.body as string | Uint8Array | null | undefined;
    const request: HttpRequest = {
      method: init.method ?? "GET",
      url,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: raw ?? null,
    };
    this.requests++;
    world.did("request", url.pathname);
    this.bytesUp += raw?.length ?? 0;
    const path = url.pathname.replace(/[0-9a-f-]{36}/g, ":id").replace(/[0-9a-f]{64}/, ":hash");
    this.byPath.set(path, (this.byPath.get(path) ?? 0) + 1);
    const at = this.faults.findIndex(({ on }) => on === null || url.pathname.includes(on));
    const fault = at < 0 ? null : this.faults.splice(at, 1)[0]!.fault;

    return new Promise<Response>((resolve, reject) => {
      let isOver = false;
      const connection: Live = {
        owner,
        cut: () => fail(new TypeError("fetch failed: connection reset")),
      };
      const settle = (run: () => void) => {
        if (isOver) return;
        isOver = true;
        this.live.delete(connection);
        signal?.removeEventListener("abort", onAbort);
        run();
      };
      const fail = (error: unknown) => settle(() => reject(error as Error));
      const onAbort = () => fail(signal!.reason);
      if (signal?.aborted) return reject(signal.reason as Error);
      signal?.addEventListener("abort", onAbort);
      this.live.add(connection);
      const later = (run: () => void) => world.schedule(this.wait(), run, "io", owner);
      const say = (what: string) => world.note(`${this.device} ${request.method} ${path} ${what}`);

      if (!this.online || fault?.kind === "request lost") {
        later(() => fail(new TypeError("fetch failed: network down")));
        return;
      }
      if (fault?.kind === "status") {
        later(() => settle(() => resolve(answerOf({ status: fault.status, body: "Bad gateway" }))));
        return;
      }
      // The server's own process does the work: the device may be gone when it is done.
      world.schedule(this.waitOn("request"), () => void arrive(), "io", null);
      const arrive = async () => {
        if (isOver && !owner?.alive) return;
        if (fault?.kind === "sent twice") await service.http(request).catch(() => {});
        const answer = await service.http(request);
        if ("open" in answer) {
          say("opens");
          const stream = new Lines(world, owner, () => this.waitOn("stream"));
          later(() =>
            settle(() => {
              const open: Live = { owner, cut: (reason) => stream.cut(reason) };
              this.live.add(open);
              stream.onOver = () => this.live.delete(open);
              signal?.addEventListener("abort", () => stream.abort(signal.reason));
              answer.open(stream.peer);
              resolve(stream.response());
            }),
          );
          return;
        }
        say(String(answer.status));
        const answered = () =>
          fault?.kind === "answer lost"
            ? fail(new TypeError("fetch failed: connection reset"))
            : settle(() => resolve(answerOf(answer)));
        world.schedule(this.waitOn("answer"), answered, "io", owner);
      };
    });
  };

  // The `WebSocket` of this device.
  webSocket() {
    // oxlint-disable-next-line typescript/no-this-alias
    const link = this;
    const { world, service } = this;
    return class {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      binaryType = "arraybuffer";
      readyState = 0;
      private readonly listeners = new Map<string, Set<(event: object) => void>>();
      private readonly owner: Process | null = world.owner;
      private handler: SocketHandler | null = null;
      private readonly up = new Lane(world, null, () => link.waitOn("socket up"));
      private readonly down = new Lane(world, world.owner, () => link.waitOn("socket down"));
      private isSilent = false;
      private readonly connection: Live = {
        owner: world.owner,
        cut: (reason) => this.cut(reason),
      };
      private readonly peer: SocketPeer = {
        readyState: 1,
        send: (data) => {
          if (this.peer.readyState !== 1) return;
          const copy = data.slice();
          this.down.send(() => {
            if (this.isSilent || this.readyState !== 1) return;
            this.tell("message", { data: copy.buffer });
          });
        },
        close: (code, reason) => {
          if (this.peer.readyState !== 1) return;
          this.peer.readyState = 3;
          this.down.send(() => !this.isSilent && this.ended(code, reason));
          world.schedule(0, () => this.handler?.closed(code, reason), "io", null);
        },
      };

      constructor(readonly url: string) {
        world.did("socket", url);
        const failed = () => {
          this.tell("error", { message: "connection failed" });
          this.ended(1006, "");
        };
        if (!link.online) {
          world.schedule(link.wait(), failed, "io", this.owner);
          return;
        }
        link.live.add(this.connection);
        world.schedule(
          link.wait(),
          () => {
            if (this.readyState !== 0) return;
            this.handler = service.socket(url, this.peer);
            const isTaken = this.handler !== null;
            world.schedule(
              link.wait(),
              () => {
                if (this.readyState !== 0) return;
                if (!isTaken) return failed();
                this.readyState = 1;
                this.tell("open", {});
              },
              "io",
              this.owner,
            );
          },
          "io",
          null,
        );
      }
      addEventListener(type: string, listener: (event: object) => void) {
        const all = this.listeners.get(type) ?? new Set();
        this.listeners.set(type, all.add(listener));
      }
      removeEventListener(type: string, listener: (event: object) => void) {
        this.listeners.get(type)?.delete(listener);
      }
      private tell(type: string, event: object) {
        for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, ...event });
      }
      send(data: Uint8Array) {
        if (this.readyState !== 1) return;
        const copy = data.slice();
        this.up.send(() => {
          if (!this.isSilent && this.peer.readyState === 1) this.handler?.message(copy);
        });
      }
      close(code = 1000, reason = "") {
        if (this.readyState >= 2) return;
        this.readyState = 2;
        this.up.send(() => {
          if (this.isSilent || this.peer.readyState !== 1) return;
          this.peer.readyState = 3;
          this.handler?.closed(code, reason);
        });
        world.schedule(link.wait(), () => this.ended(code, reason), "io", this.owner);
      }
      private cut(reason: "silent" | "closed") {
        if (reason === "silent") {
          this.isSilent = true;
          return;
        }
        // Each side finds out by itself.
        if (this.peer.readyState === 1) {
          this.peer.readyState = 3;
          world.schedule(link.wait(), () => this.handler?.closed(1006, ""), "io", null);
        }
        world.schedule(link.wait(), () => this.ended(1006, ""), "io", this.owner);
      }
      private ended(code: number, reason: string) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        link.live.delete(this.connection);
        this.tell("close", { code, reason, wasClean: code === 1000 });
      }
    };
  }
}

// One direction of a connection: nothing in it overtakes.
class Lane {
  private last = 0;
  constructor(
    private readonly world: World,
    private readonly owner: Process | null,
    private readonly wait: () => number,
  ) {}
  send(run: () => void) {
    this.last = Math.max(this.last, this.world.now + this.wait());
    this.world.schedule(this.last - this.world.now, run, "io", this.owner);
  }
}

// A response whose body is lines that keep coming, cut into pieces anywhere.
class Lines {
  private readonly chunks: Uint8Array[] = [];
  private waiting: { resolve(read: object): void; reject(error: unknown): void } | null = null;
  private state: "open" | "ended" | "failed" | "silent" = "open";
  private readonly closers: (() => void)[] = [];
  private readonly lane: Lane;
  private error: unknown = new TypeError("terminated");
  onOver = () => {};

  constructor(
    private readonly world: World,
    owner: Process | null,
    wait: () => number,
  ) {
    this.lane = new Lane(world, owner, wait);
  }

  readonly peer: LinePeer = {
    line: (text) => {
      const bytes = new TextEncoder().encode(`${text}\n`);
      const middle = this.world.random("pieces").int(bytes.length + 1);
      for (const part of [bytes.slice(0, middle), bytes.slice(middle)])
        if (part.length > 0) this.lane.send(() => this.push(part));
    },
    end: () => this.lane.send(() => this.over("ended")),
    onClosed: (run) => this.closers.push(run),
  };

  private push(chunk: Uint8Array) {
    if (this.state !== "open") return;
    if (this.waiting) {
      this.waiting.resolve({ done: false, value: chunk });
      this.waiting = null;
    } else this.chunks.push(chunk);
  }
  private over(state: "ended" | "failed") {
    if (this.state === "ended" || this.state === "failed") return;
    this.state = state;
    this.onOver();
    for (const run of this.closers) this.world.schedule(0, run, "io", null);
    if (state === "failed") this.waiting?.reject(this.error);
    else this.waiting?.resolve({ done: true });
    this.waiting = null;
  }
  cancel() {
    this.over("ended");
  }
  abort(reason: unknown) {
    this.error = reason;
    this.over("failed");
  }
  cut(reason: "silent" | "closed") {
    if (reason === "silent") {
      // The operating system gives up on a connection nothing comes through, in its own time.
      if (this.state === "open") this.state = "silent";
      this.lane.send(() => {});
      this.world.schedule(75_000, () => this.over("failed"));
    } else this.over("failed");
  }
  response(): Response {
    const read = () => {
      const value = this.chunks.shift();
      if (value) return Promise.resolve({ done: false, value });
      if (this.state === "ended") return Promise.resolve({ done: true });
      if (this.state === "failed") return Promise.reject(this.error);
      return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
    };
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers({ "content-type": "application/x-ndjson" }),
      body: { getReader: () => ({ read, cancel: async () => this.cancel() }) },
    } as unknown as Response;
  }
}

// Not the runtime's own `Response`, which may read its body outside the simulated time.
function answerOf({ status, body, headers }: HttpAnswer): Response {
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    headers: new Headers(headers),
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  } as unknown as Response;
}
