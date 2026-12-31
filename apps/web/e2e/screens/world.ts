// The world of a recording (scripts/screens/harness.ts: its store, seed, clock and gates) as the `Backend` of a
// page, and its server as the page's account service. The driver is the page's own, over the ports the web
// gives it.
import { createLocalBackend, serveBackend } from "@lydie/app/backend";
import type { LocalBackend } from "@lydie/app/backend";
import type { Recording, SignInFailure } from "@lydie/contract/screens";
import type { LiveState } from "@lydie/plugin-api";
import type { Page } from "playwright";

import { openHarness } from "../../../../scripts/screens/harness.ts";
import type { World } from "../../../../scripts/screens/harness.ts";
import { WORKSPACE } from "../../../../scripts/screens/written.ts";

export type Setup = { screen: string; workspaceId: string; opened: unknown; account: unknown };
type Answer = { ok: true; value: unknown } | { ok: false; message: string; code?: string };

// What the page and the test call of each other.
export type Bridge = {
  lydieSetup(): Promise<Setup>;
  lydieRequest(service: string, method: string, input: unknown): Promise<unknown>;
  lydieSubscribe(id: number, service: string, stream: string, params: unknown): Promise<void>;
  lydieUnsubscribe(id: number): Promise<void>;
  lydieServer(what: string, input: unknown): Promise<Answer>;
  lydieEvent(id: number, event: unknown): void;
  lydieAccount(state: unknown): void;
  lydieOpen(path: string): void;
  lydieOverlay(id: string, props?: unknown): void;
  lydieRun(command: string): void;
};

type Harness = Awaited<ReturnType<typeof openHarness>>;

export type PageWorld = {
  harness: Harness;
  // What the page asked its backend for, so far: `doc.get {"id":…}`.
  asked: string[];
  released(): void;
  // The recording's time passes, and with it what the server was asked arrives.
  passed(): void;
  // A person goes on: what the server is asked now waits for the next time.
  going(): void;
  // A step the web has no way to take: the answer that was for it.
  skipAnswer(): void;
  // The page hears who is signed in.
  tellAccount(): Promise<void>;
  close(): Promise<void>;
};

// `reads`: what the screen asks for, which its gates hold or fail. The window around it is let through.
function gatedBackend({ gated, gate, ...world }: World, hosted: boolean, reads: readonly string[]) {
  const local = createLocalBackend({
    store: world.store,
    runtime: world.runtime,
    events: world.events,
    info: {
      ...(hosted ? { mode: "synced" as const, userId: "u1" } : { mode: "local" as const }),
      workspaceId: WORKSPACE,
      persistent: true,
    },
  });
  const opened = new Set<() => void>();
  const asked: string[] = [];
  const backend = {
    ...local,
    execute: (id: string, input: unknown, options: unknown) =>
      gated(reads.includes(id) ? "pages" : "writes", () =>
        local.execute(id as never, input as never, options as never),
      ),
    query(name: string, params: unknown) {
      const query = async () => local.query(name as never, params as never);
      return reads.includes(name) ? gated("pages", query) : query();
    },
    live(name: string, params: unknown) {
      asked.push(`${name} ${JSON.stringify(params)}`);
      const inner = local.live(name as never, params as never);
      if (!reads.includes(name)) return inner;
      let shown: LiveState<unknown> = { data: [], isLoading: true, error: undefined };
      const look = () => {
        const shut = gate("pages");
        if (!shut) shown = inner.getSnapshot();
        // As the store has it, a query that failed says so until something changes.
        else if (shut.error) shown = { data: [], isLoading: false, error: shut.error };
        return !shut || shut.error !== null;
      };
      return {
        key: inner.key,
        getSnapshot: () => shown,
        subscribe(listener: () => void) {
          const tell = () => void (look() && listener());
          const open = () => {
            if (!shown.error) tell();
          };
          const off = inner.subscribe(tell);
          look();
          opened.add(open);
          return () => {
            off();
            opened.delete(open);
          };
        },
      };
    },
  } as unknown as LocalBackend;
  return { backend, asked, released: () => opened.forEach((open) => open()) };
}

// Who is signed in, as each screen's recordings say it.
function accountOf(screen: string, context: Record<string, unknown>): unknown {
  const user = { id: "u1", name: "Ada", email: "ada@example.com", image: null };
  const signedIn = (more = {}) => ({ status: "signed-in", user: { ...user, ...more } });
  if (screen === "signIn")
    return context.email
      ? { status: "expired", user: { ...user, email: context.email } }
      : { status: "signed-out" };
  if (screen === "deleteAccount") {
    const account = context.account as { email: string; twoFactor: boolean } | null;
    return account
      ? signedIn({ email: account.email, twoFactorEnabled: account.twoFactor })
      : { status: "signed-out" };
  }
  return context.me ? signedIn({ id: context.me }) : { status: "signed-out" };
}

const CODES: Record<SignInFailure["kind"], string | undefined> = {
  "code-required": "two_factor_required",
  "start-over": "two_factor_expired",
  "no-apple": "unavailable",
  refused: undefined,
};

export async function openWorld(
  page: Page,
  recording: Recording,
  reads: readonly string[],
  prepare: (harness: Harness) => Promise<void>,
): Promise<PageWorld> {
  const { steps: _, start: __, version: ___, ...script } = recording;
  const harness = await openHarness(script);
  await prepare(harness);
  const { world, watch } = harness;
  const { backend, asked, released } = gatedBackend(world, Boolean(script.context.hosted), reads);
  const { requests, streams } = serveBackend(backend) as unknown as {
    requests: Record<string, (input: unknown) => unknown>;
    streams: Record<string, (params: unknown, emit: (event: unknown) => void) => () => void>;
  };
  const offs = new Map<number, () => void>();
  let isOpen = true;

  const server = script.server ?? {};
  const answers = [...((server.answers ?? []) as (string | { fails: SignInFailure | string })[])];
  const waits = recording.steps.some((step) => step.do === "wait");
  let isTime = !waits;
  let waiting: (() => void)[] = [];
  const time = () =>
    isTime ? Promise.resolve() : new Promise<void>((resolve) => waiting.push(resolve));

  const account = () => accountOf(script.screen, watch.context());
  const tellAccount = () =>
    page.evaluate((state) => (window as unknown as Bridge).lydieAccount(state), account());

  async function answer(what: string, input: unknown): Promise<unknown> {
    if (what === "confirmation") return server.confirmation ?? "password";
    if (what === "doc.search") {
      const found = (server.search ?? {}) as Record<string, unknown[]>;
      return { hits: found[(input as { query: string }).query] ?? [] };
    }
    const next = answers.shift() ?? "ok";
    if (next === "cancelled") throw Object.assign(new Error(next), { code: next });
    if (typeof next !== "string") {
      const { fails } = next;
      if (typeof fails === "string") throw new Error(fails);
      const message = "message" in fails ? fails.message : fails.kind;
      throw Object.assign(new Error(message), { code: CODES[fails.kind] });
    }
    if (what === "deleteAccount") {
      await harness.act({ do: "context", set: { account: null } });
      await tellAccount();
    }
    return null;
  }

  const bridge: Partial<Bridge> = {
    lydieSetup: async () => ({
      screen: script.screen,
      workspaceId: WORKSPACE,
      opened: script.kept?.opened ?? [],
      account: account(),
    }),
    lydieRequest: async (_service, method, input) => requests[method]!(input),
    async lydieSubscribe(id, _service, stream, params) {
      const emit = (event: unknown) => {
        if (!isOpen) return;
        page
          .evaluate(([to, what]) => (window as unknown as Bridge).lydieEvent(to, what), [
            id,
            event,
          ] as const)
          .catch(() => {});
      };
      offs.set(id, streams[stream]!(params, emit));
    },
    async lydieUnsubscribe(id) {
      offs.get(id)?.();
      offs.delete(id);
    },
    async lydieServer(what, input) {
      if (what === "doc.search") await time();
      try {
        return { ok: true, value: await world.gated("server", () => answer(what, input)) };
      } catch (error) {
        const { message, code } = error as Error & { code?: string };
        return { ok: false, message, ...(code ? { code } : {}) };
      }
    },
  };
  for (const [name, run] of Object.entries(bridge)) await page.exposeFunction(name, run);
  return {
    harness,
    asked,
    released,
    passed() {
      isTime = true;
      for (const go of waiting.splice(0)) go();
    },
    going() {
      if (!waits) return;
      isTime = false;
      // What was typed over is not waited for by anyone.
      waiting = [];
    },
    skipAnswer: () => void answers.shift(),
    tellAccount,
    async close() {
      isOpen = false;
      for (const off of offs.values()) off();
      await backend.settled();
      await backend.close();
      await harness.close();
    },
  };
}
