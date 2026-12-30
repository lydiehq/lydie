// The workspaces clips can go to, in the extension's local storage (never synced to other
// browsers: it holds tokens). Each is a cloud workspace reached through its server's API, with
// tokens from connecting with OAuth (`auth/connect.ts`) or a pasted clipper key.
import type { ClipperConnection } from "@lydie/contract";

import type { Workspace } from "./auth/oauth.ts";
import { ConnectError, refreshTokens, revoke } from "./auth/oauth.ts";
import type { Clip } from "./clip/build.ts";
import type { CaptureOptions, CaptureOutput, CaptureTarget, Fetch } from "./connection.ts";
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

// Until the browser closes, and across restarts of the service worker.
export const sessionStore: Store = {
  get: async (key) => (await chrome.storage.session.get(key))[key],
  set: (key, value) => chrome.storage.session.set({ [key]: value }),
  remove: (key) => chrome.storage.session.remove(key),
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

// What decides where the popup can save.
export const DESTINATION_KEYS: readonly string[] = [CONNECTIONS, LAST, LEGACY];

// What a connection's server last said about the collections that take clips (`takers.ts`).
export const takersKey = (connectionId: string) => `takers:${connectionId}`;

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

// Every connection is in one stored array, so each change to it holds this lock.
const LIST_LOCK = "lydie-clipper-connections";
// Held over the network while a connection's tokens change hands. Taken before LIST_LOCK, never
// inside it, so a slow server holds up only its own connection.
const tokenLock = (id: string) => `lydie-clipper-token:${id}`;

function updateConnections(
  store: Store,
  change: (list: Connection[]) => Connection[],
): Promise<{ before: Connection[]; after: Connection[] }> {
  return exclusive(LIST_LOCK, async () => {
    const list = ((await store.get(CONNECTIONS)) as Connection[] | undefined) ?? [];
    const legacy = (await store.get(LEGACY)) as ClipperConnection | undefined;
    const migrated = legacy && validConnection(legacy) ? fromKey(legacy) : null;
    const before = migrated && !list.some((c) => c.id === migrated.id) ? [...list, migrated] : list;
    const after = change(before);
    await store.set(CONNECTIONS, after);
    if (legacy) await store.remove(LEGACY);
    return { before, after };
  });
}

export async function loadConnections(store: Store = chromeStore): Promise<Connection[]> {
  if (await store.get(LEGACY)) return (await updateConnections(store, (list) => list)).after;
  return ((await store.get(CONNECTIONS)) as Connection[] | undefined) ?? [];
}

async function endGrant(auth: Auth | undefined, fetcher: Fetch): Promise<void> {
  if (auth?.kind !== "oauth" || !auth.revocationEndpoint) return;
  await revoke(auth.revocationEndpoint, auth, fetcher);
}

// Adds a connection, or replaces the one to the same workspace and ends that one on the server.
export async function saveConnection(
  connection: Connection,
  deps: Deps = defaultDeps(),
): Promise<void> {
  const replaced = await exclusive(tokenLock(connection.id), async () => {
    const { before } = await updateConnections(deps.store, (list) =>
      list.some((c) => c.id === connection.id)
        ? list.map((c) => (c.id === connection.id ? connection : c))
        : [...list, connection],
    );
    await deps.store.set(LAST, connection.id);
    return before.find((c) => c.id === connection.id);
  });
  await endGrant(replaced?.auth, deps.fetcher);
}

// Disconnects: the connection is forgotten, and an OAuth one is ended on the server too. Without
// connections left to it, another server stops being the one to sign in to.
export async function removeConnection(id: string, deps: Deps = defaultDeps()): Promise<void> {
  const gone = await exclusive(tokenLock(id), async () => {
    const { before, after } = await updateConnections(deps.store, (list) =>
      list.filter((c) => c.id !== id),
    );
    const old = before.find((c) => c.id === id);
    if (old && !after.some((c) => c.apiUrl === old.apiUrl)) {
      if ((await serverSetting(deps.store)) === old.apiUrl) await deps.store.remove(SERVER);
    }
    await deps.store.remove(takersKey(id));
    return old;
  });
  await endGrant(gone?.auth, deps.fetcher);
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

function updateClients(store: Store, change: (clients: Clients) => Clients): Promise<void> {
  return exclusive("lydie-clipper-clients", async () => {
    await store.set(CLIENTS, change(((await store.get(CLIENTS)) as Clients | undefined) ?? {}));
  });
}

export function rememberClient(
  apiUrl: string,
  client: { clientId: string; redirectUri: string },
  store: Store = chromeStore,
): Promise<void> {
  return updateClients(store, (clients) => ({ ...clients, [normaliseApiUrl(apiUrl)]: client }));
}

export function forgetClient(apiUrl: string, store: Store = chromeStore): Promise<void> {
  return updateClients(store, ({ [normaliseApiUrl(apiUrl)]: _forgotten, ...rest }) => rest);
}

// A token that works now. OAuth access tokens last an hour; the refresh token rotates on every
// use, and the server ends the whole connection when an old one comes back, so a refresh holds a
// lock and reads the stored tokens inside it. Only the service worker may call this: a page that
// closes between the server's answer and storing it loses the connection.
// `refused`: a token the server answered 401 to, which is refreshed unless that has been done.
export function accessToken(
  id: string,
  deps: Deps = defaultDeps(),
  options: { refused?: string } = {},
): Promise<string> {
  return exclusive(tokenLock(id), async () => {
    const connection = (await loadConnections(deps.store)).find((c) => c.id === id);
    if (!connection) throw new ConnectError("revoked", "This workspace was disconnected.");
    const auth = connection.auth;
    if (auth.kind === "key") return auth.token;
    if (auth.accessToken !== options.refused && auth.expiresAt - deps.now() > REFRESH_MARGIN_MS) {
      return auth.accessToken;
    }
    const fresh = await refreshTokens(auth.tokenEndpoint, auth, deps.fetcher, deps.now());
    await updateConnections(deps.store, (list) =>
      list.map((c) =>
        c.id === id
          ? {
              ...c,
              workspace: { ...c.workspace, ...fresh.workspace },
              auth: {
                ...auth,
                accessToken: fresh.accessToken,
                refreshToken: fresh.refreshToken,
                expiresAt: fresh.expiresAt,
              },
            }
          : c,
      ),
    );
    return fresh.accessToken;
  });
}

// For the requests that copy images, which otherwise take a 401 to mean the workspace takes no
// files: a refused token is refreshed and the request to the connection's API sent once more.
export function refreshingFetch(connection: Connection, deps: Deps = defaultDeps()): Fetch {
  const api = `${connection.apiUrl}/`;
  let current: string | null = null;
  return async (input, init) => {
    const sent = new Headers(init?.headers).get("Authorization")?.replace(/^Bearer /, "");
    if (!sent || connection.auth.kind !== "oauth" || !input.startsWith(api)) {
      return deps.fetcher(input, init);
    }
    const send = (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return deps.fetcher(input, { ...init, headers: Object.fromEntries(headers) });
    };
    const used = current ?? sent;
    const response = await send(used);
    if (response.status !== 401) return response;
    current = await accessToken(connection.id, deps, { refused: used });
    return send(current);
  };
}

// Saves a clip to a connection's workspace. `prepare` runs first with the target the clip goes to
// (copying its images there). A refused OAuth token is refreshed and the clip sent once more (it
// may have been revoked early, or the clock is off).
export async function saveClip(
  connection: Connection,
  clip: Clip,
  deps: Deps = defaultDeps(),
  options: CaptureOptions & {
    prepare?: (target: CaptureTarget, clip: Clip) => Promise<Clip>;
  } = {},
): Promise<CaptureOutput> {
  const target = async (refused?: string): Promise<CaptureTarget> => ({
    apiUrl: connection.apiUrl,
    workspaceId: connection.workspace.id,
    token: await accessToken(connection.id, deps, refused ? { refused } : {}),
    auth: connection.auth.kind,
  });
  const first = await target();
  const ready = options.prepare ? await options.prepare(first, clip) : clip;
  const result = await capture(first, ready, deps.fetcher, options).catch(async (error) => {
    if (!(error instanceof CaptureError) || error.status !== 401) throw error;
    if (connection.auth.kind !== "oauth") throw error;
    return capture(await target(first.token), ready, deps.fetcher, options);
  });
  await rememberLast(connection.id, deps.store);
  return result;
}

export function originPattern(apiUrl: string): string {
  return `${new URL(normaliseApiUrl(apiUrl)).origin}/*`;
}
