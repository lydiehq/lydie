// Hosted windows in the desktop app. The main process holds the session (its token in the OS
// keychain through the platform's secret store), decides each window's scope once, and runs one
// synced database, runtime and sync engine per hosted workspace, served to the renderer over the
// backend service like a folder's vault. Collab runs in the renderer with tokens from here.
// Electron-free so it is unit-tested directly.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";

import {
  createEventHub,
  createLocalBackend,
  handledOperations,
  serveBackend,
} from "@lydie/app/backend";
import type { BackendContract } from "@lydie/app/backend";
import { LYDIE_VERSION } from "@lydie/contract";
import type { Operations } from "@lydie/contract";
import type { ServiceHandlers, WorkspaceScope as PlatformScope } from "@lydie/platform";
import { createRuntime } from "@lydie/runtime";
import {
  accountService,
  createScopePreference,
  createSession,
  createSignedOutUsers,
  forgetSignedOutUsers,
  hasUnsyncedChanges,
  hostedDatabaseName,
  PROVIDER_STATE_PARAM,
  readProviderReturn,
  toWire,
} from "@lydie/sync";
import type {
  AccountServiceContract,
  AccountWireState,
  AuthProvider,
  HandoffPlan,
  HandoffProgress,
  HandoffSource,
  HostedParts,
  KeyValueStorage,
  SecretStorage,
  Session,
  SessionState,
  SessionUser,
  SyncWire,
  WindowScope,
  WindowScopeInfo,
} from "@lydie/sync";
import { z } from "zod";

import { version } from "../../package.json";
import { DEEP_LINK_SCHEME } from "../shared/bootstrap.ts";
import { fileWriter } from "./file-writer.ts";
import type { ServiceImplementation, ServiceRegistry } from "./services.ts";
import type { ListenForReturn, ReturnListener, ReturnOutcome } from "./sign-in-return.ts";
import { Slots } from "./slots.ts";

type HostedHost = {
  parts: HostedParts<ReturnType<typeof createRuntime<Operations>>>;
  handlers: ServiceHandlers<BackendContract>;
  close(): Promise<void>;
};

type PendingSignIn = {
  resolve: (user: SessionUser) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  // Carried in the return address: only the browser this attempt opened can bring it back.
  nonce: string;
  // Null while the attempt starts to listen.
  listener: ReturnListener | null;
};

type HandoffEntry = {
  windowId: string;
  plan: HandoffPlan;
  listeners: Set<(progress: HandoffProgress) => void>;
  abort: AbortController;
  running: boolean;
};

export type HostedManagerOptions = {
  // userData: hosted databases go to `<dataDir>/hosted/`, attachment bytes to `<dataDir>/attachments`.
  dataDir: string;
  apiUrl: string;
  // Where the session token lives (the platform's secret store: the OS keychain).
  secrets: SecretStorage;
  // Non-secret state: which scope new windows open in.
  kv?: KeyValueStorage;
  // Packaged apps load PowerSync's worker from app.asar.unpacked.
  packaged?: boolean;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  // Opens a URL in the system browser (provider sign-in). Without it, provider sign-in is off.
  openExternal?: (url: string) => Promise<void>;
  // Where a provider sign-in comes back: the app listening on this computer (sign-in-return.ts).
  listenForReturn?: ListenForReturn;
  // The app's deep link, for when it cannot listen. Null where the scheme is not registered with
  // the OS (development builds). With neither, provider sign-in is off.
  signInReturn?: string | null;
  // A provider sign-in finished in the browser: the app comes forward.
  onSignedInFromBrowser?: () => void;
};

// How long a provider sign-in in the browser may take before the app stops waiting.
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

class SignInWithError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const signInUnavailable = () =>
  new SignInWithError(
    "unavailable",
    "Signing in this way needs the installed app (this build cannot receive the sign-in).",
  );

// Plain JSON key/value file (the scope preference).
export function createFileKv(file: string): KeyValueStorage & { flush(): Promise<void> } {
  let values: Record<string, string> = {};
  try {
    values = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {
    // first run
  }
  const writer = fileWriter(file);
  const persist = () => writer.write(JSON.stringify(values));
  return {
    get: async (key) => values[key] ?? null,
    async set(key, value) {
      values[key] = value;
      await persist();
    },
    async delete(key) {
      delete values[key];
      await persist();
    },
    flush: () => writer.idle(),
  };
}

// `fetch` over node:http(s), which sends exactly the headers given. Electron's fetch (undici, and
// `net.fetch`) adds `Sec-Fetch-*` headers, and Better Auth then takes the request for a browser's.
export async function nodeFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input);
  const body = init.body == null ? null : Buffer.from(await new Response(init.body).arrayBuffer());
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => (headers[key] = value));
  if (body !== null) headers["content-length"] = String(body.byteLength);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      { method: init.method ?? "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const out = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            for (const v of Array.isArray(value) ? value : [value]) out.append(key, v);
          }
          const status = res.statusCode ?? 0;
          const empty = status === 204 || status === 304;
          resolve(new Response(empty ? null : Buffer.concat(chunks), { status, headers: out }));
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    const signal = init.signal;
    if (signal?.aborted) req.destroy(new Error("aborted"));
    signal?.addEventListener("abort", () => req.destroy(new Error("aborted")), { once: true });
    if (body !== null) req.write(body);
    req.end();
  });
}

// The Origin a native client names itself with (Better Auth's way): the core lists it in its
// trusted origins, which a sign-in or two-step verification with an Origin must come from.
export const APP_ORIGIN = `${DEEP_LINK_SCHEME}://`;

// Sent as `Lydie-Client`, so the core can refuse a build too old for it.
export const DESKTOP_CLIENT = `desktop/${version}`;

// The User-Agent names the app in the core's list of signed-in devices ("Lydie desktop app on
// macOS").
export function asDesktopApp(fetch: typeof nodeFetch): typeof nodeFetch {
  const agent = `Lydie-Desktop (${process.platform})`;
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("user-agent")) headers.set("user-agent", agent);
    if (!headers.has("origin")) headers.set("origin", APP_ORIGIN);
    return fetch(input, { ...init, headers });
  };
}

function sameNonce(given: string | null, expected: string) {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const wireState = (state: SessionState): AccountWireState =>
  state.status === "signed-out" ? state : { status: state.status, user: state.user };

export class HostedManager {
  readonly session: Session;
  private readonly scopes: ReturnType<typeof createScopePreference>;
  private readonly windowScopes = new Map<string, WindowScopeInfo>();
  // By workspace id.
  private readonly slots: Slots<HostedHost>;
  private readonly plans = new Map<string, HandoffEntry>();
  private readonly kv: KeyValueStorage;
  private pendingSignIn: PendingSignIn | null = null;
  readonly ready: Promise<SessionState>;
  // Removing the copies of accounts signed out here; opening a workspace waits for it.
  private forgetting: Promise<void> = Promise.resolve();

  constructor(private readonly options: HostedManagerOptions) {
    this.session = createSession({
      baseUrl: options.apiUrl,
      secrets: options.secrets,
      version: LYDIE_VERSION,
      client: DESKTOP_CLIENT,
      fetch: options.fetch ?? asDesktopApp(nodeFetch),
    });
    this.kv = options.kv ?? createFileKv(join(options.dataDir, "account.json"));
    this.scopes = createScopePreference(this.kv);
    this.slots = new Slots({
      open: (workspaceId) => this.open({ kind: "hosted", workspaceId }),
      close: (_, host) => host.close(),
    });
    // Windows open from the stored session: the server's answer (fresh details, or that the
    // session expired) arrives later through `session.state`, which the renderer follows. Offline
    // or no keychain: the window opens signed out (or from the stored session).
    this.ready = this.session.load().catch(() => this.session.state.get());
    void this.ready.then(() => this.session.check()).catch(() => {});
    void this.ready.then(() => this.forgetWhenIdle());
  }

  async signOut() {
    const user = this.session.user();
    await this.session.signOut();
    if (user) await createSignedOutUsers(this.kv).add(user.id);
    void this.forgetWhenIdle();
  }

  async deleteAccount(input: { password?: string; code?: string }) {
    const user = this.session.user();
    await this.session.deleteAccount(input);
    if (user) await createSignedOutUsers(this.kv).add(user.id, { deleted: true });
    void this.forgetWhenIdle();
  }

  private hostedPath(userId: string) {
    return join(this.options.dataDir, "hosted", hostedDatabaseName(userId));
  }

  // Removes the databases of accounts signed out here once no workspace is open, unless they hold
  // changes the server does not have (`forgetSignedOutUsers`). Resolves when done.
  forgetWhenIdle(): Promise<void> {
    if (this.slots.busy()) return this.forgetting;
    this.forgetting = this.forgetting
      .then(async () => {
        const state = this.session.state.get();
        await forgetSignedOutUsers({
          kv: this.kv,
          currentUserId: state.status === "signed-out" ? null : state.user.id,
          unsynced: async (userId) => {
            const path = this.hostedPath(userId);
            if (!existsSync(path)) return false;
            const { openNodeStore, unpackedAsar } = await import("./hosted-lazy.ts");
            const store = await openNodeStore({
              path,
              mode: "synced",
              ...(this.options.packaged ? { workerUrl: unpackedAsar } : {}),
            });
            try {
              return await hasUnsyncedChanges(store);
            } finally {
              await store.close();
            }
          },
          remove: async (userId) => {
            const path = this.hostedPath(userId);
            await Promise.all(
              ["", "-wal", "-shm", "-journal"].map((suffix) =>
                rm(`${path}${suffix}`, { force: true }),
              ),
            );
          },
        });
      })
      .catch((error: unknown) =>
        console.warn("[hosted] could not remove a signed-out copy", error),
      );
    return this.forgetting;
  }

  // Opens the browser on the provider and waits for the sign-in to come back. A new attempt
  // supersedes a waiting one.
  async signInWith(provider: AuthProvider): Promise<SessionUser> {
    const { openExternal, signInReturn, listenForReturn } = this.options;
    if (!openExternal || (!signInReturn && !listenForReturn)) throw signInUnavailable();
    this.cancelSignInWith("superseded");
    // Pending from the start, so a cancel or a newer attempt ends this one while it listens.
    let attempt!: PendingSignIn;
    const done = new Promise<SessionUser>((resolve, reject) => {
      const timer = setTimeout(() => this.cancelSignInWith("timeout"), SIGN_IN_TIMEOUT_MS);
      attempt = { resolve, reject, timer, nonce: randomBytes(32).toString("hex"), listener: null };
    });
    this.pendingSignIn = attempt;
    void this.startSignIn(attempt, provider, openExternal).catch((error: Error) => {
      if (this.pendingSignIn !== attempt) return;
      this.takePendingSignIn();
      attempt.reject(error);
    });
    return done;
  }

  private async startSignIn(
    attempt: PendingSignIn,
    provider: AuthProvider,
    openExternal: (url: string) => Promise<void>,
  ): Promise<void> {
    const { signInReturn, listenForReturn } = this.options;
    const listener =
      (await listenForReturn?.((url) => this.acceptReturn(url)).catch(() => null)) ?? null;
    if (this.pendingSignIn !== attempt) {
      listener?.close();
      return;
    }
    attempt.listener = listener;
    const address = listener?.url ?? signInReturn;
    if (!address) throw signInUnavailable();
    const returnTo = new URL(address);
    returnTo.searchParams.set(PROVIDER_STATE_PARAM, attempt.nonce);
    await openExternal(this.session.socialUrl(provider, returnTo.toString()));
  }

  cancelSignInWith(code = "cancelled") {
    const pending = this.takePendingSignIn();
    pending?.reject(new SignInWithError(code, "Sign-in was not completed."));
  }

  private takePendingSignIn() {
    const pending = this.pendingSignIn;
    if (!pending) return null;
    this.pendingSignIn = null;
    clearTimeout(pending.timer);
    pending.listener?.close();
    return pending;
  }

  // A return from the browser, over the listener or the deep link. One this attempt did not start
  // (the app stopped waiting, or another page sending its own account's token) is left alone: its
  // token expires unused and the attempt keeps waiting.
  private acceptReturn(url: URL): Promise<ReturnOutcome> {
    const waiting = this.pendingSignIn;
    if (!waiting || !sameNonce(url.searchParams.get(PROVIDER_STATE_PARAM), waiting.nonce))
      return Promise.resolve("stale");
    this.takePendingSignIn();
    const result = readProviderReturn(url);
    if (!result || "error" in result) {
      waiting.reject(
        result
          ? new SignInWithError(
              result.error,
              result.error === "unavailable"
                ? "Signing in this way is not available on this server. Sign in another way."
                : "Sign-in was not completed.",
            )
          : new SignInWithError("failed", "The sign-in did not return a session."),
      );
      return Promise.resolve("failed");
    }
    return this.session.signInWithToken(result.token).then(
      (user) => {
        waiting.resolve(user);
        this.options.onSignedInFromBrowser?.();
        return "signed-in";
      },
      (error: Error) => {
        waiting.reject(error);
        return "failed";
      },
    );
  }

  // A deep link from the system browser; true when it was a provider sign-in's return (handled
  // here, never routed to a window).
  takeSignInLink(link: string): boolean {
    const { signInReturn } = this.options;
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return false;
    }
    if (!signInReturn || `${url.protocol}//${url.host}${url.pathname}` !== signInReturn)
      return false;
    void this.acceptReturn(url);
    return true;
  }

  // The scope of a window, decided on its first load and kept until it reloads after `setScope`.
  // A window on a folder shows the folder; one without opens the remembered hosted workspace.
  async scopeFor(windowId: string, platform: PlatformScope): Promise<WindowScopeInfo> {
    const known = this.windowScopes.get(windowId);
    if (known) return known;
    const local: WindowScope = { kind: "local", workspaceId: null };
    let info: WindowScopeInfo;
    if (platform.kind === "local") {
      info = { scope: local, wanted: null, apiUrl: this.options.apiUrl };
    } else {
      const choice = await this.scopes.choose(await this.ready, local);
      info =
        choice.reason === "needs-sign-in"
          ? { scope: null, wanted: choice.wanted, apiUrl: this.options.apiUrl }
          : {
              scope: choice.scope.kind === "hosted" ? choice.scope : null,
              wanted: null,
              apiUrl: this.options.apiUrl,
            };
    }
    this.windowScopes.set(windowId, info);
    return info;
  }

  // New windows without a folder open a synced workspace.
  async prefersSynced(): Promise<boolean> {
    return (await this.scopes.get())?.kind === "hosted";
  }

  async setScope(windowId: string, scope: WindowScope) {
    await this.scopes.set(scope);
    this.windowScopes.set(windowId, { scope, wanted: null, apiUrl: this.options.apiUrl });
    // The window reloads into the new scope; its old hosted database is released then.
    await this.release(windowId);
  }

  showsSynced(windowId: string): boolean {
    return this.hostedScopeOf(windowId) !== null;
  }

  private hostedScopeOf(windowId: string): (WindowScope & { kind: "hosted" }) | null {
    const scope = this.windowScopes.get(windowId)?.scope;
    return scope?.kind === "hosted" ? scope : null;
  }

  // The backend of a hosted window; null for other windows (the folder's vault serves them).
  async backendFor(windowId: string): Promise<ServiceHandlers<BackendContract> | null> {
    const scope = this.hostedScopeOf(windowId);
    if (!scope) return null;
    return (await this.slots.acquire(scope.workspaceId, windowId)).handlers;
  }

  private async open(scope: WindowScope & { kind: "hosted" }): Promise<HostedHost> {
    await this.forgetting;
    const hub = createEventHub();
    const {
      createDirectoryBlob,
      createHostedBackendParts,
      markdownExtract,
      openNodeStore,
      unpackedAsar,
    } = await import("./hosted-lazy.ts");
    const blob = createDirectoryBlob(join(this.options.dataDir, "attachments"));
    const parts = await createHostedBackendParts({
      scope,
      baseUrl: this.options.apiUrl,
      version: LYDIE_VERSION,
      secrets: this.options.secrets,
      session: this.session,
      fetch: this.options.fetch ?? nodeFetch,
      openStore: async ({ dbFilename, mode }) => {
        await mkdir(join(this.options.dataDir, "hosted"), { recursive: true });
        return openNodeStore({
          path: join(this.options.dataDir, "hosted", dbFilename),
          mode,
          ...(this.options.packaged ? { workerUrl: unpackedAsar } : {}),
        });
      },
      createRuntime: ({ store, actor, versions }) =>
        createRuntime<Operations>({
          ...store.ports,
          registry: handledOperations(),
          blob,
          // Version history is the server's.
          versions,
          events: hub.port,
          extract: markdownExtract,
          actor,
        }),
      blob,
      // no `yjs`: collab runs in the renderer, with tokens from `collabToken`.
    });
    void parts.store.indexPlainText((markdown) => markdownExtract(markdown).words ?? markdown);
    const backend = createLocalBackend({
      store: parts.store,
      runtime: parts.runtime,
      blob,
      events: hub,
      info: {
        mode: "synced",
        userId: parts.user.id,
        workspaceId: scope.workspaceId,
        persistent: true,
      },
      status: {
        get: () => parts.backendStatus.get(),
        subscribe: (listener) => parts.backendStatus.subscribe(listener),
        dismissRejected: (ids) => parts.sync.dismissRejected(ids),
      },
      remoteSearch: parts.search,
      resolveRemoteImage: parts.images,
      ...(parts.sync.attachments
        ? {
            resolveRemoteUrl: (id: string) =>
              parts.sync.attachments!.downloadUrl(id).catch(() => null),
          }
        : {}),
    });
    void parts
      .start()
      .catch((error: unknown) => console.warn("[hosted] sync did not start", error));
    return {
      parts,
      handlers: serveBackend(backend),
      async close() {
        try {
          await backend.close();
        } finally {
          await parts.close();
        }
      },
    };
  }

  // A window closed or reloads into another scope.
  async release(holder: string): Promise<void> {
    await this.slots.release(holder);
    void this.forgetWhenIdle();
  }

  // A window closed: its scope, its workspace and its hand-off plans go.
  forget(windowId: string) {
    this.windowScopes.delete(windowId);
    for (const [planId, entry] of this.plans) {
      if (entry.windowId !== windowId) continue;
      entry.abort.abort();
      if (!entry.running) this.plans.delete(planId);
    }
    return this.release(windowId);
  }

  // Whether workspaces are open or still closing.
  busy(): boolean {
    return this.slots.busy();
  }

  // Closes every workspace; none opens after this (the app is quitting).
  closeAll(): Promise<void> {
    return this.slots.closeAll();
  }

  private hostOf(windowId: string): HostedHost | null {
    const scope = this.hostedScopeOf(windowId);
    return scope ? this.slots.current(scope.workspaceId) : null;
  }

  private syncOf(windowId: string): SyncWire | null {
    const host = this.hostOf(windowId);
    if (!host) return null;
    return {
      ...host.parts.sync.status.get(),
      rejectedChanges: [...host.parts.sync.rejected.get()],
    };
  }

  // The account service (`@lydie/sync`'s accountService) for every window.
  register(
    services: ServiceRegistry,
    hooks: {
      platformScopeOf: (windowId: string) => PlatformScope | null;
      // The folder workspace of a window, for the hand-off (null: the window has no folder).
      handoffSourceFor?: (windowId: string) => Promise<HandoffSource | null>;
      // Opens a window that shows the remembered hosted workspace.
      openHostedWindow?: () => Promise<void>;
      // A window settled on a scope (its first load, or a reload after `setScope`).
      scopeChosen?: (windowId: string, scope: WindowScope | null) => void;
    },
  ) {
    const platformScopeOf = hooks.platformScopeOf;
    const session = this.session;
    const credentials = z.object({ email: z.string(), password: z.string() });
    const password = z.object({ password: z.string().min(1).max(1024) });
    const implementation: ServiceImplementation<AccountServiceContract> = {
      requests: {
        state: {
          input: z.null(),
          handle: async () => {
            await this.ready;
            return wireState(session.state.get());
          },
        },
        scope: {
          input: z.null(),
          handle: async (_, caller) => {
            const info = await this.scopeFor(
              caller.windowId,
              platformScopeOf(caller.windowId) ?? { kind: "none" },
            );
            hooks.scopeChosen?.(caller.windowId, info.scope);
            return info;
          },
        },
        setScope: {
          input: z.object({
            scope: z.union([
              z.object({ kind: z.literal("local"), workspaceId: z.string().nullable() }),
              z.object({ kind: z.literal("hosted"), workspaceId: z.string() }),
            ]),
          }),
          handle: async ({ scope }, caller) => {
            await this.setScope(caller.windowId, scope);
            return null;
          },
        },
        signIn: { input: credentials, handle: (input) => toWire(() => session.signIn(input)) },
        signUp: {
          input: credentials.extend({ name: z.string().optional() }),
          handle: (input) => toWire(() => session.signUp(input)),
        },
        verifySignIn: {
          input: z.object({
            code: z.string().min(1).max(64),
            method: z.enum(["app", "backup"]),
          }),
          handle: (input) => toWire(() => session.verifySignIn(input)),
        },
        twoFactorHasPassword: {
          input: z.null(),
          handle: () => toWire(() => session.twoFactor.hasPassword()),
        },
        twoFactorEnable: {
          input: password,
          handle: (input) => toWire(() => session.twoFactor.enable(input.password)),
        },
        twoFactorConfirm: {
          input: z.object({ code: z.string().min(1).max(64) }),
          handle: (input) => toWire(() => session.twoFactor.confirm(input.code)),
        },
        twoFactorDisable: {
          input: password,
          handle: (input) => toWire(() => session.twoFactor.disable(input.password)),
        },
        twoFactorBackupCodes: {
          input: password,
          handle: (input) => toWire(() => session.twoFactor.backupCodes(input.password)),
        },
        requestPasswordReset: {
          input: z.object({ email: z.string().min(1).max(320) }),
          handle: (input) =>
            toWire(async () => {
              await session.requestPasswordReset(input.email);
              return null;
            }),
        },
        changePassword: {
          input: z.object({
            currentPassword: z.string().min(1).max(1024),
            newPassword: z.string().min(1).max(1024),
            signOutOthers: z.boolean().optional(),
          }),
          handle: (input) => toWire(() => session.changePassword(input)),
        },
        setImage: {
          // A picture URL or a drawn avatar as an SVG data: URL, a few kB.
          input: z.object({ image: z.string().max(200_000).nullable() }),
          handle: (input) => toWire(() => session.setImage(input.image)),
        },
        signInWith: {
          input: z.object({ provider: z.enum(["google", "apple"]) }),
          handle: ({ provider }) => toWire(() => this.signInWith(provider)),
        },
        signInProviders: { input: z.null(), handle: () => session.signInProviders() },
        signInMethods: {
          input: z.null(),
          handle: () => toWire(() => session.signInMethods()),
        },
        cancelSignInWith: {
          input: z.null(),
          handle: () => {
            this.cancelSignInWith();
            return null;
          },
        },
        signOut: {
          input: z.null(),
          handle: async () => {
            await this.signOut();
            return null;
          },
        },
        deleteAccount: {
          input: z.object({
            password: z.string().max(1024).optional(),
            code: z.string().max(64).optional(),
          }),
          handle: (input) =>
            toWire(async () => {
              await this.deleteAccount(input);
              return null;
            }),
        },
        workspaces: { input: z.null(), handle: () => toWire(() => session.workspaces()) },
        createWorkspace: {
          input: z.object({ name: z.string().min(1), gettingStarted: z.boolean().optional() }),
          handle: (input) => toWire(() => session.createWorkspace(input)),
        },
        request: {
          input: z.object({
            method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
            // The hosted API's own routes only.
            path: z.string().regex(/^\/(v1|auth)\//),
            body: z.unknown().optional(),
          }),
          handle: (input) =>
            toWire(async () => {
              const { data } = await session.api.send(input.method, input.path, {
                ...(input.body !== undefined ? { body: input.body } : {}),
              });
              return data;
            }),
        },
        collabToken: {
          input: z.null(),
          handle: () =>
            toWire(() =>
              session.api.get<{ url: string; token: string; expiresAt: string }>(
                "/v1/collab/token",
              ),
            ),
        },
        sync: { input: z.null(), handle: (_, caller) => this.syncOf(caller.windowId) },
        handoffPlan: {
          input: z.object({ workspaceId: z.string() }),
          handle: ({ workspaceId }, caller) =>
            toWire(async () => {
              const source = await hooks.handoffSourceFor?.(caller.windowId);
              if (!source) throw new Error("This window has no folder to copy");
              const user = session.user();
              if (!user || session.state.get().status !== "signed-in") {
                throw new Error("Sign in first");
              }
              const spaces = await session.teamspaces(workspaceId);
              const { planHandoff } = await import("./hosted-lazy.ts");
              const plan = await planHandoff(source, {
                api: session.api,
                userId: user.id,
                workspaceId,
                teamspaceId: spaces.find((t) => t.isDefault)?.id ?? null,
                version: LYDIE_VERSION,
              });
              const planId = randomUUID();
              // A window plans one hand-off at a time: a new plan replaces one not started.
              for (const [id, entry] of this.plans) {
                if (entry.windowId === caller.windowId && !entry.running) this.plans.delete(id);
              }
              this.plans.set(planId, {
                windowId: caller.windowId,
                plan,
                listeners: new Set(),
                abort: new AbortController(),
                running: false,
              });
              return { planId, summary: plan.summary };
            }),
        },
        handoffRun: {
          input: z.object({ planId: z.string() }),
          handle: ({ planId }, caller) =>
            toWire(async () => {
              const entry = this.plans.get(planId);
              if (!entry || entry.windowId !== caller.windowId || entry.abort.signal.aborted) {
                throw new Error("Unknown hand-off plan");
              }
              if (entry.running) throw new Error("This hand-off is already running");
              entry.running = true;
              try {
                // Bodies go up as Markdown with each page; the server builds the documents.
                const { runHandoff } = await import("./hosted-lazy.ts");
                const result = await runHandoff(entry.plan, {
                  storage: this.kv,
                  signal: entry.abort.signal,
                  onProgress: (progress) => {
                    for (const listener of entry.listeners) listener(progress);
                  },
                });
                return {
                  ok: result.ok,
                  applied: result.applied,
                  duplicates: result.duplicates,
                  rejected: result.rejected,
                  bodies: result.bodies,
                  attachments: result.attachments,
                  renamed: result.renamed,
                };
              } finally {
                this.plans.delete(planId);
              }
            }),
        },
        handoffCancel: {
          input: z.object({ planId: z.string() }),
          handle: ({ planId }, caller) => {
            const entry = this.plans.get(planId);
            if (!entry || entry.windowId !== caller.windowId) return null;
            entry.abort.abort();
            // One not started yet cannot be run any more; a running one ends through its signal.
            if (!entry.running) this.plans.delete(planId);
            return null;
          },
        },
        openHostedWindow: {
          input: z.object({ workspaceId: z.string() }),
          handle: async ({ workspaceId }) => {
            await this.scopes.set({ kind: "hosted", workspaceId });
            await hooks.openHostedWindow?.();
            return null;
          },
        },
        retrySync: {
          input: z.null(),
          handle: async (_, caller) => {
            void this.hostOf(caller.windowId)
              ?.parts.sync.flush()
              .catch(() => {});
            return null;
          },
        },
      },
      streams: {
        handoff: {
          params: z.object({ planId: z.string() }),
          subscribe: ({ planId }, emit) => {
            const entry = this.plans.get(planId);
            if (!entry) return () => {};
            entry.listeners.add(emit);
            return () => entry.listeners.delete(emit);
          },
        },
        state: {
          params: z.null(),
          subscribe: (_, emit) => session.state.subscribe((state) => emit(wireState(state))),
        },
        sync: {
          params: z.null(),
          subscribe: (_, emit, caller) => {
            let offs: (() => void)[] = [];
            let stopped = false;
            const scope = this.hostedScopeOf(caller.windowId);
            if (scope) {
              void this.slots.acquire(scope.workspaceId, caller.windowId).then(
                (host) => {
                  if (stopped) return;
                  const send = () => {
                    const wire = this.syncOf(caller.windowId);
                    if (wire) emit(wire);
                  };
                  offs = [
                    host.parts.sync.status.subscribe(send),
                    host.parts.sync.rejected.subscribe(send),
                  ];
                  send();
                },
                (error: unknown) => console.warn("[hosted] sync status:", error),
              );
            }
            return () => {
              stopped = true;
              for (const off of offs) off();
            };
          },
        },
      },
    };
    services.register(
      accountService as { name: string; contract?: AccountServiceContract },
      implementation,
    );
  }
}
