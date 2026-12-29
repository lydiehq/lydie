// The simulated computer everything runs on: one clock, one queue of what happens next, and randomness
// from the seed. The process's own clock, timers and random source are replaced, not only ours: half of
// what waits here is PowerSync's, Hocuspocus's and Yjs's, which take no scheduler.
//
// What is put in the queue belongs to whoever put it there (a client's process, or the server), found
// by following the asynchronous call. So a client can be killed: what it still waited for never comes.
import { AsyncLocalStorage } from "node:async_hooks";

import { streamOf } from "./random.ts";
import type { Random } from "./random.ts";

// One run of an app on a device, or the server.
export type Process = {
  readonly name: string;
  alive: boolean;
  // How far its clock is off, in milliseconds.
  skew: number;
  // The app said it was closed: whatever it still does is a leak.
  isClosed?: boolean;
  // The system has suspended the app: what came for it since. It has it all once it goes on.
  asleep?: Event[] | undefined;
  // The network of its device.
  fetch?: (address: string, init?: RequestInit) => Promise<Response>;
};

type Event = {
  at: number;
  // Among events of one moment, the order they were asked for in: JavaScript promises that much.
  order: number;
  owner: Process | null;
  kind: "timer" | "io";
  // Where it was asked for, while leaks are looked for.
  origin: string | undefined;
  run: () => void;
};

const real = {
  setImmediate: globalThis.setImmediate,
  Date: globalThis.Date,
};

const EPOCH = real.Date.UTC(2027, 0, 4, 9);
const owners = new AsyncLocalStorage<Process>();

export class World {
  // Milliseconds since the start.
  now = 0;
  events = 0;
  // Errors nobody waited for.
  readonly unhandled: { owner: string; error: unknown }[] = [];
  // Errors that were caught and only logged.
  readonly caught: { owner: string; said: string }[] = [];
  // What an app did after it had closed.
  readonly late: { owner: Process; what: "write" | "request" | "socket"; detail: string }[] = [];
  traceOrigins = false;
  private queue: Event[] = [];
  private order = 0;
  private readonly streams = new Map<string, Random>();
  private hash = 0x811c9dc5;
  readonly log: string[] = [];
  isLogging = false;

  constructor(readonly seed: number) {}

  // What happened, in order: two runs of one plan have the same one.
  note(text: string): void {
    for (let i = 0; i < text.length; i++)
      this.hash = Math.imul(this.hash ^ text.charCodeAt(i), 0x01000193);
    if (this.isLogging) this.log.push(`${this.now.toFixed(1).padStart(10)}  ${text}`);
  }
  get digest(): string {
    return (this.hash >>> 0).toString(16).padStart(8, "0");
  }

  random(name: string): Random {
    let stream = this.streams.get(name);
    if (!stream) this.streams.set(name, (stream = streamOf(this.seed, name)));
    return stream;
  }

  // Called for everything an app does to the world around it.
  did(what: "write" | "request" | "socket", detail: string, owner = this.owner): void {
    if (owner?.isClosed) this.late.push({ owner, what, detail });
  }

  get owner(): Process | null {
    return owners.getStore() ?? null;
  }
  as<T>(owner: Process, run: () => T): T {
    return owners.run(owner, run);
  }

  // `io`: something outside answers. It may be a moment later than something else asked for before it.
  schedule(ms: number, run: () => void, kind: Event["kind"] = "io", owner = this.owner): Event {
    const event: Event = {
      at: this.now + Math.max(0, ms),
      order: ++this.order,
      owner,
      kind,
      origin: this.traceOrigins ? new Error().stack : undefined,
      run,
    };
    let low = 0;
    let high = this.queue.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const other = this.queue[middle]!;
      if (other.at < event.at || (other.at === event.at && other.order < event.order))
        low = middle + 1;
      else high = middle;
    }
    this.queue.splice(low, 0, event);
    return event;
  }
  cancel(event: Event): void {
    const missed = event.owner?.asleep?.indexOf(event) ?? -1;
    if (missed >= 0) event.owner!.asleep!.splice(missed, 1);
    const at = this.queue.indexOf(event);
    if (at >= 0) this.queue.splice(at, 1);
  }
  wait(ms: number): Promise<void> {
    return new Promise((resolve) => this.schedule(ms, resolve));
  }
  timersOf(owner: Process): Event[] {
    return this.queue.filter((event) => event.owner === owner && event.kind === "timer");
  }
  kill(owner: Process): void {
    owner.alive = false;
    this.queue = this.queue.filter((event) => event.owner !== owner);
  }

  wake(owner: Process): void {
    const missed = owner.asleep ?? [];
    owner.asleep = undefined;
    // The same events, which a timer may still have to cancel.
    for (const event of missed) {
      event.at = this.now;
      event.order = ++this.order;
    }
    this.queue = this.queue.concat(missed).sort((a, b) => a.at - b.at || a.order - b.order);
  }

  // Everything that can go on without time passing has gone on.
  settle(): Promise<void> {
    return new Promise((resolve) => real.setImmediate(resolve));
  }
  private async step(until: number): Promise<boolean> {
    await this.settle();
    const [event] = this.queue;
    if (!event || event.at > until) return false;
    this.queue.shift();
    this.now = Math.max(this.now, event.at);
    this.events++;
    if (event.owner && !event.owner.alive) return true;
    if (event.owner?.asleep) {
      event.owner.asleep.push(event);
      return true;
    }
    if (event.owner) owners.run(event.owner, event.run);
    else event.run();
    return true;
  }
  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    while (await this.step(until));
    this.now = until;
  }
  // False when it has not come true within `ms`.
  async until(done: () => boolean, ms: number): Promise<boolean> {
    const until = this.now + ms;
    for (;;) {
      await this.settle();
      if (done()) return true;
      if (!(await this.step(until))) {
        this.now = until;
        return false;
      }
    }
  }
}

let current: World | null = null;

const clock = () => (current ? EPOCH + current.now + (current.owner?.skew ?? 0) : EPOCH);
const dice = () => (current ? current.random(`dice ${current.owner?.name ?? ""}`) : null);

type Timer = { event: Event | null; repeat: number | null };

function startTimer(run: () => void, ms: number, repeats: boolean): Timer {
  const world = current;
  if (!world) throw new Error("A timer outside a simulation");
  const timer = { event: null as Event | null, repeat: null, ref: () => timer, unref: () => timer };
  const start = () => {
    timer.event = world.schedule(
      ms,
      () => {
        timer.event = null;
        if (repeats) start();
        run();
      },
      "timer",
    );
  };
  start();
  return timer;
}

const stopTimer = (timer: Timer | null | undefined) => {
  if (timer?.event) current?.cancel(timer.event);
  if (timer) timer.event = null;
};

export function installWorld(): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  const delay = (ms: unknown) => Math.max(0, Number(ms) || 0);
  scope.setTimeout = (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    startTimer(() => run(...args), delay(ms), false);
  scope.setInterval = (run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    startTimer(() => run(...args), Math.max(1, delay(ms)), true);
  scope.setImmediate = (run: (...args: unknown[]) => void, ...args: unknown[]) =>
    startTimer(() => run(...args), 0, false);
  scope.clearTimeout = scope.clearInterval = scope.clearImmediate = stopTimer;
  scope.Date = class extends real.Date {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(clock());
      else super(...(args as [number]));
    }
    static override now() {
      return Math.floor(clock());
    }
  };
  performance.now = () => current?.now ?? 0;
  Math.random = () => dice()?.next() ?? 0.5;
  scope.fetch = (address: string, init?: RequestInit) => {
    const send = current?.owner?.fetch;
    if (!send) throw new Error("Nothing here talks to a real network");
    return send(address, init);
  };
  const fill = <T extends ArrayBufferView>(array: T): T => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = dice()?.int(256) ?? i;
    return array;
  };
  crypto.getRandomValues = fill as typeof crypto.getRandomValues;
  crypto.randomUUID = (() => {
    const bytes = fill(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    return bytes.toHex().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  }) as typeof crypto.randomUUID;
  // The real one answers from a thread of its own, when it likes.
  crypto.subtle.digest = async (_algorithm, data) =>
    new Bun.CryptoHasher("sha256").update(data as ArrayBuffer).digest().buffer as ArrayBuffer;
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    // Not a timer anyone could have stopped, so it is not one that was forgotten.
    current?.schedule(ms, () => controller.abort(new DOMException("Timed out", "TimeoutError")));
    return controller.signal;
  };
  // What the libraries say to the console is part of what happened, not of the output.
  for (const level of ["log", "info", "debug", "warn", "error"] as const) {
    const print = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      if (!current) return print(...args);
      // Caught by a guard (src/yjs-listener.ts), and a fault all the same.
      if (level === "error" && /^(?:sync|plume): /.test(String(args[0])))
        current.caught.push({ owner: current.owner?.name ?? "?", said: args.map(words).join(" ") });
      if (current.isLogging)
        current.note(`${current.owner?.name ?? "-"} ${level}: ${args.map(words).join(" ")}`);
    };
  }
  process.on("unhandledRejection", (error) => {
    current?.unhandled.push({ owner: current.owner?.name ?? "?", error });
  });
}

const words = (value: unknown): string =>
  value instanceof Error ? value.message : typeof value === "string" ? value : String(value);

export async function inWorld<T>(world: World, run: () => Promise<T>): Promise<T> {
  if (current) throw new Error("One simulation at a time");
  current = world;
  try {
    return await run();
  } finally {
    await world.settle();
    current = null;
  }
}
