// Where each working agent's caret is: one caret per chat, always somewhere while its agent
// works. Whoever can say where the agent's attention is (the chat itself, an editor it writes or
// reads in, the tab of a page it is composing) offers a spot; the caret goes to the best one and
// flies between them. Module state: the spots come from different parts of the window.

// A place on screen for the caret: the top of a bar `height` tall at (`x`, `y`), in viewport
// pixels. The spot with the highest `rank` wins.
export type Place = { x: number; y: number; height: number; rank: number };
// Asked every frame; null while it has nowhere to offer (its page is hidden, nothing happens).
export type Spot = () => Place | null;

// What a spot's rank says the agent is doing there.
export const RANK = { home: 10, reading: 15, waiting: 20, composing: 25, writing: 30 } as const;

export type Presence = { agentId: string; name: string };

const spots = new Map<string, Map<string, Spot>>();
const present = new Map<string, Presence>();
const listeners = new Set<() => void>();
// The chats whose agents are at work, with who they are: one list per change, for React.
let list: [string, Presence][] = [];

const emit = () => {
  list = [...present];
  for (const listener of [...listeners]) listener();
};

export function subscribeCarets(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const presentChats = (): [string, Presence][] => list;
export const isPresent = (chatId: string) => present.has(chatId);

const releases = new Map<string, ReturnType<typeof setTimeout>>();

// Whoever said the agent is at work is going away (its view unmounts). A view that is only
// being moved (a pane opening beside it) says so again at once, and nothing changes.
export function releasePresence(chatId: string) {
  clearTimeout(releases.get(chatId));
  releases.set(
    chatId,
    setTimeout(() => setPresence(chatId, null), 250),
  );
}

// An agent starts or stops working (null).
export function setPresence(chatId: string, presence: Presence | null) {
  clearTimeout(releases.get(chatId));
  releases.delete(chatId);
  const known = present.get(chatId);
  if (!presence) {
    if (!known) return;
    present.delete(chatId);
  } else {
    if (known?.agentId === presence.agentId && known.name === presence.name) return;
    present.set(chatId, presence);
  }
  emit();
}

// Offers a spot for a chat's caret under `key`; the returned function takes it back.
export function offerSpot(chatId: string, key: string, spot: Spot): () => void {
  let own = spots.get(chatId);
  if (!own) {
    own = new Map();
    spots.set(chatId, own);
  }
  own.set(key, spot);
  return () => {
    if (own.get(key) === spot) own.delete(key);
  };
}

// The best place for a chat's caret right now, and which spot it is.
export function bestPlace(chatId: string): (Place & { key: string }) | null {
  let best: (Place & { key: string }) | null = null;
  for (const [key, spot] of spots.get(chatId) ?? []) {
    const place = spot();
    if (place && (!best || place.rank > best.rank)) best = { ...place, key };
  }
  return best;
}

// One step of the caret's motion towards where it should be: a spring with no overshoot, so it
// glides along a line, hops once to the next, and settles. `rate`: how eagerly it follows (per
// second); writing is followed closely, a flight across the window takes its time.
export function approach(from: number, to: number, seconds: number, rate: number): number {
  const next = to + (from - to) * Math.exp(-rate * seconds);
  return Math.abs(to - next) < 0.05 ? to : next;
}

// How eagerly the caret follows, by how far it has to go: close work tightly, a flight slowly
// enough to be seen.
export const followRate = (distance: number) => (distance > 160 ? 9 : 22);
