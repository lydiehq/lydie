// The collections that take a type of clip (`inbox.destinations`), and what the popup says about
// them before saving.
import { CAPTURE_TYPES, LYDIE_VERSION, LYDIE_VERSION_HEADER } from "@lydie/contract";
import type { CaptureType } from "@lydie/contract";

import { collectionName } from "./connection.ts";
import type { Connection, Deps, Store } from "./connections.ts";
import {
  accessToken,
  chromeStore,
  defaultDeps,
  loadConnections,
  refreshingFetch,
  takersKey,
} from "./connections.ts";

export type Taker = { type: CaptureType; title: string };

type Answer = { fetchedAt: number; takers: Taker[] };

const MAX_AGE_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 10_000;

// Null when it isn't an answer. A type this version doesn't know is skipped.
export function parseTakers(json: unknown): Taker[] | null {
  const list = (json as { destinations?: unknown } | null)?.destinations;
  if (!Array.isArray(list)) return null;
  return list.flatMap((item: unknown): Taker[] => {
    const { type, title } = (item ?? {}) as { type?: unknown; title?: unknown };
    const known = CAPTURE_TYPES.find((t) => t === type);
    return known && typeof title === "string" ? [{ type: known, title }] : [];
  });
}

export async function cachedTakers(
  connectionId: string,
  store: Store = chromeStore,
  now: number = Date.now(),
): Promise<Taker[] | null> {
  const answer = (await store.get(takersKey(connectionId))) as Answer | undefined;
  return answer && now - answer.fetchedAt < MAX_AGE_MS ? answer.takers : null;
}

async function ask(connection: Connection, deps: Deps): Promise<Response> {
  const token = await accessToken(connection.id, deps);
  const workspace = encodeURIComponent(connection.workspace.id);
  return refreshingFetch(connection, deps)(
    `${connection.apiUrl}/v1/workspaces/${workspace}/inbox/destinations`,
    {
      headers: { Authorization: `Bearer ${token}`, [LYDIE_VERSION_HEADER]: LYDIE_VERSION },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
}

// Asks the server and remembers its answer; when it can't be asked, the last answer while it is
// recent. Null: not known. Never throws. Only the service worker may call this (`accessToken`).
export async function refreshTakers(
  connectionId: string,
  deps: Deps = defaultDeps(),
): Promise<Taker[] | null> {
  const isConnected = async () =>
    (await loadConnections(deps.store)).find((c) => c.id === connectionId);
  try {
    const connection = await isConnected();
    if (!connection) return null;
    const response = await ask(connection, deps);
    // A server without the query also refuses a capture's `route`, so an earlier answer must not
    // offer the choice.
    if ([403, 404, 405].includes(response.status)) {
      await deps.store.remove(takersKey(connectionId));
      return null;
    }
    const takers = response.ok ? parseTakers(await response.json()) : null;
    if (takers) {
      if (!(await isConnected())) return null;
      await deps.store.set(takersKey(connectionId), { fetchedAt: deps.now(), takers });
      return takers;
    }
  } catch {
    // Not known: the popup says nothing about it.
  }
  return cachedTakers(connectionId, deps.store, deps.now()).catch(() => null);
}

export type Landing = { text: string; action: string; save: string };

// Null when no collection is known to take this type: then there is nothing to choose.
export function landingOf(
  takers: readonly Taker[] | null,
  type: CaptureType,
  useInbox: boolean,
): Landing | null {
  const taker = takers?.find((t) => t.type === type);
  if (!taker) return null;
  const title = collectionName(taker.title);
  return useInbox
    ? { text: "Lands in the inbox", action: `Use ${title}`, save: "Save to inbox" }
    : { text: `Lands in ${title}`, action: "Use the inbox", save: `Save to ${title}` };
}

export type TakersMessage = { type: "lydie-clipper/takers"; connectionId: string };

export function isTakersMessage(value: unknown): value is TakersMessage {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "lydie-clipper/takers"
  );
}

export function requestTakers(connectionId: string): Promise<Taker[] | null> {
  return chrome.runtime.sendMessage<TakersMessage, Taker[] | null>({
    type: "lydie-clipper/takers",
    connectionId,
  });
}
