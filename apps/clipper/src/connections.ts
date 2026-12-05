// The workspaces clips can go to, in the extension's local storage (never synced to other
// browsers: it holds tokens). Each is a cloud workspace reached through its server's API, with
// tokens from connecting with OAuth (`auth/connect.ts`) or a pasted clipper key.
import type { ClipperConnection } from "@lydie/contract";

import type { Workspace } from "./auth/oauth.ts";
import { ConnectError, refreshTokens, revoke } from "./auth/oauth.ts";
import type { Clip } from "./clip/build.ts";
import type { CaptureOutput, CaptureTarget, Fetch } from "./connection.ts";
import { capture, CaptureError, normaliseApiUrl, validConnection } from "./connection.ts";

export const DEFAULT_API = "https://api.lydie.co";

export type Auth =
  | {
      kind: "oauth";
      clientId: string;
      tokenEndpoint: string;
      revocationEndpoint?: string;
      accessToken: string;
      refreshToken: string;
      expiresAt: number;
    }
  | { kind: "key"; token: string };

export type Connection = { id: string; apiUrl: string; workspace: Workspace; auth: Auth };

export type Store = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
};

export const chromeStore: Store = {
  get: async (key) => (await chrome.storage.local.get(key))[key],
  set: (key, value) => chrome.storage.local.set({ [key]: value }),
  remove: (key) => chrome.storage.local.remove(key),
};

export type Deps = { store: Store; fetcher: Fetch; now: () => number };

export const defaultDeps = (): Deps => ({
  store: chromeStore,
  fetcher: (input, init) => fetch(input, init),
  now: Date.now,
});

const CONNECTIONS = "connections";
// Where the popup saved last: a connection's id, or a folder's (`destinations.ts`).
const LAST = "lastDestination";
const CLIENTS = "clients";
const SERVER = "server";
// The first version's single connection (a clipper key).
const LEGACY = "connection";

// A token this close to expiring is refreshed first.
const REFRESH_MARGIN_MS = 60_000;

export function connectionId(apiUrl: string, workspaceId: string): string {
  return `${normaliseApiUrl(apiUrl)}#${workspaceId}`;
}

export function fromKey(key: ClipperConnection): Connection {
  const apiUrl = normaliseApiUrl(key.apiUrl);
  return {
    id: connectionId(apiUrl, key.workspaceId),
    apiUrl,
    workspace: { id: key.workspaceId, name: "", url: "" },
    auth: { kind: "key", token: key.token.trim() },
  };
}

// What the person calls it: its name, or (a clipper key says no name) the server's.
export function connectionLabel(connection: Connection): string {
  return connection.workspace.name || new URL(connection.apiUrl).host;
}

export async function loadConnections(store: Store = chromeStore): Promise<Connection[]> {
  const list = ((await store.get(CONNECTIONS)) as Connection[] | undefined) ?? [];
  const legacy = (await store.get(LEGACY)) as ClipperConnection | undefined;
  if (!legacy) return list;
  const migrated = validConnection(legacy) ? fromKey(legacy) : null;
  const next = migrated && !list.some((c) => c.id === migrated.id) ? [...list, migrated] : list;
  await store.set(CONNECTIONS, next);
  await store.remove(LEGACY);
  return next;
}

export async function saveConnection(
  connection: Connection,
  store: Store = chromeStore,
): Promise<void> {
  const list = await loadConnections(store);
  const at = list.findIndex((c) => c.id === connection.id);
  const next = at === -1 ? [...list, connection] : list.with(at, connection);
  await store.set(CONNECTIONS, next);
  await store.set(LAST, connection.id);
}

// Disconnects: the connection is forgotten, and an OAuth one is ended on the server too.
export async function removeConnection(id: string, deps: Deps = defaultDeps()): Promise<void> {
  const list = await loadConnections(deps.store);
  const gone = list.find((c) => c.id === id);
  await deps.store.set(
    CONNECTIONS,
    list.filter((c) => c.id !== id),
  );
  if (gone?.auth.kind === "oauth" && gone.auth.revocationEndpoint) {
    await revoke(gone.auth.revocationEndpoint, gone.auth, deps.fetcher);
  }
}

// The one the popup offers first: the last one saved to, else the first.
export async function preferredConnection(
  list: readonly Connection[],
  store: Store = chromeStore,
): Promise<Connection | null> {
  const last = (await store.get(LAST)) as string | undefined;
  return list.find((c) => c.id === last) ?? list[0] ?? null;
}

export async function lastDestination(store: Store = chromeStore): Promise<string | null> {
  const last = await store.get(LAST);
  return typeof last === "string" ? last : null;
}

export async function rememberLast(id: string, store: Store = chromeStore): Promise<void> {
  await store.set(LAST, id);
}

// The server "Connect to Lydie" signs in to: Lydie Cloud, unless the settings name another
// (development, a self-hosted core).
export async function serverSetting(store: Store = chromeStore): Promise<string> {
  return ((await store.get(SERVER)) as string | undefined) ?? DEFAULT_API;
}

export async function setServerSetting(apiUrl: string, store: Store = chromeStore): Promise<void> {
  const value = normaliseApiUrl(apiUrl);
  if (value === DEFAULT_API) await store.remove(SERVER);
  else await store.set(SERVER, value);
}

type Clients = Record<string, { clientId: string; redirectUri: string }>;

// The OAuth client registered with a server, if it was registered for this redirect URI (which
// is the extension's id: a reinstall gets a new one).
export async function registeredClient(
  apiUrl: string,
  redirectUri: string,
  store: Store = chromeStore,
): Promise<string | null> {
  const clients = ((await store.get(CLIENTS)) as Clients | undefined) ?? {};
  const client = clients[normaliseApiUrl(apiUrl)];
  return client?.redirectUri === redirectUri ? client.clientId : null;
}

export async function rememberClient(
  apiUrl: string,
  client: { clientId: string; redirectUri: string },
  store: Store = chromeStore,
): Promise<void> {
  const clients = ((await store.get(CLIENTS)) as Clients | undefined) ?? {};
  await store.set(CLIENTS, { ...clients, [normaliseApiUrl(apiUrl)]: client });
}

const held = new Map<string, Promise<unknown>>();

// One at a time per name, across the popup, the settings page and the background where the
// browser has Web Locks; within this page otherwise (tests).
function exclusive<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks) return locks.request(name, run);
  const previous = held.get(name) ?? Promise.resolve();
  const next = previous.then(run, run);
  held.set(
    name,
    next.catch(() => undefined),
  );
  return next;
}

// A token that works now. OAuth access tokens last an hour; the refresh token rotates on every
// use, and the server ends the whole connection when an old one comes back, so a refresh holds a
// lock and reads the stored tokens inside it (another page may have just refreshed).
export function accessToken(
  id: string,
  deps: Deps = defaultDeps(),
  options: { force?: boolean } = {},
): Promise<string> {
  return exclusive(`lydie-clipper-token:${id}`, async () => {
    const connection = (await loadConnections(deps.store)).find((c) => c.id === id);
    if (!connection) throw new ConnectError("revoked", "This workspace was disconnected.");
    const auth = connection.auth;
    if (auth.kind === "key") return auth.token;
    if (!options.force && auth.expiresAt - deps.now() > REFRESH_MARGIN_MS) return auth.accessToken;
    const fresh = await refreshTokens(auth.tokenEndpoint, auth, deps.fetcher, deps.now());
    const workspace = { ...connection.workspace, ...fresh.workspace };
    const list = await loadConnections(deps.store);
    const at = list.findIndex((c) => c.id === id);
    if (at !== -1) {
      await deps.store.set(
        CONNECTIONS,
        list.with(at, {
          ...connection,
          workspace,
          auth: {
            ...auth,
            accessToken: fresh.accessToken,
            refreshToken: fresh.refreshToken,
            expiresAt: fresh.expiresAt,
          },
        }),
      );
    }
    return fresh.accessToken;
  });
}

// Saves a clip to a connection's inbox. `prepare` runs first with the target the clip goes to
// (copying its images there). A refused OAuth token is refreshed and the clip sent once more (it
// may have been revoked early, or the clock is off).
export async function saveClip(
  connection: Connection,
  clip: Clip,
  deps: Deps = defaultDeps(),
  options: { prepare?: (target: CaptureTarget, clip: Clip) => Promise<Clip> } = {},
): Promise<CaptureOutput> {
  const target = async (force: boolean): Promise<CaptureTarget> => ({
    apiUrl: connection.apiUrl,
    workspaceId: connection.workspace.id,
    token: await accessToken(connection.id, deps, { force }),
    auth: connection.auth.kind,
  });
  const first = await target(false);
  const ready = options.prepare ? await options.prepare(first, clip) : clip;
  const result = await capture(first, ready, deps.fetcher).catch(async (error) => {
    if (!(error instanceof CaptureError) || error.status !== 401) throw error;
    if (connection.auth.kind !== "oauth") throw error;
    return capture(await target(true), ready, deps.fetcher);
  });
  await rememberLast(connection.id, deps.store);
  return result;
}

export function originPattern(apiUrl: string): string {
  return `${new URL(normaliseApiUrl(apiUrl)).origin}/*`;
}
