// Kept as text (`mingcute:pizza`, `mingcute:pizza:blue`) so an icon goes wherever an emoji can.
// Lazy so that one icon in the tree costs one small shard, not the whole set.
import { DOODLE_COLORS } from "../identity/doodles";
import type { DoodleColor } from "../identity/doodles";

// The doodles' palette, so a page keeps its colour when it switches kind.
export const ICON_COLORS = DOODLE_COLORS;
export type IconColor = DoodleColor;

type SetModule = {
  NAMES: [category: string, names: string[]][];
  SHARD_SIZE: number;
  SHARDS: (() => Promise<{ default: Record<string, string> }>)[];
};

export const ICON_SETS = {
  mingcute: {
    name: "MingCute",
    load: (): Promise<SetModule> => import("./mingcute/index"),
  },
} as const;
export type IconSetId = keyof typeof ICON_SETS;

export type SetIconRef = { set: IconSetId; name: string; color: IconColor };

export function setIcon(set: IconSetId, name: string, color: IconColor = "gray"): string {
  return color === "gray" ? `${set}:${name}` : `${set}:${name}:${color}`;
}

// null when the icon is no set's (an emoji, a doodle). The name is not checked: the set loads
// lazily, and an icon it does not have draws nothing.
export function parseSetIcon(icon: string | null | undefined): SetIconRef | null {
  if (!icon) return null;
  const [set = "", name = "", color = "gray", ...rest] = icon.trim().toLowerCase().split(":");
  if (rest.length > 0 || !Object.hasOwn(ICON_SETS, set) || !/^[a-z0-9-]+$/.test(name)) return null;
  return {
    set: set as IconSetId,
    name,
    color: Object.hasOwn(ICON_COLORS, color) ? (color as IconColor) : "gray",
  };
}

// "arrow-left-up" → "Arrow left up".
export function setIconLabel(name: string): string {
  const words = name.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type SetIconInfo = { set: IconSetId; name: string; label: string; category: string };
export type IconSetIndex = {
  set: IconSetId;
  categories: { name: string; icons: SetIconInfo[] }[];
  byName: ReadonlyMap<string, SetIconInfo & { shard: number }>;
};

const indexes = new Map<IconSetId, Promise<IconSetIndex>>();
const modules = new Map<IconSetId, SetModule>();

export function loadIconSet(set: IconSetId): Promise<IconSetIndex> {
  let loading = indexes.get(set);
  if (!loading) {
    loading = ICON_SETS[set].load().then((module) => {
      modules.set(set, module);
      const byName = new Map<string, SetIconInfo & { shard: number }>();
      let position = 0;
      const categories = module.NAMES.map(([category, names]) => ({
        name: category,
        icons: names.map((name) => {
          const info = { set, name, label: setIconLabel(name), category };
          byName.set(name, { ...info, shard: Math.floor(position++ / module.SHARD_SIZE) });
          return info;
        }),
      }));
      return { set, categories, byName };
    });
    // A failed load (offline before the chunk was cached) is tried again next time.
    loading.catch(() => indexes.delete(set));
    indexes.set(set, loading);
  }
  return loading;
}

// Drawings by `set:name`: the markup inside an <svg viewBox="0 0 24 24" fill="currentColor">, or
// null for a name the set does not have.
const bodies = new Map<string, string | null>();
const shards = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function loadShard(set: IconSetId, shard: number): Promise<void> {
  const key = `${set}:${shard}`;
  let loading = shards.get(key);
  if (!loading) {
    const load = modules.get(set)?.SHARDS[shard];
    const empty: { default: Record<string, string> } = { default: {} };
    loading = (load ? load() : Promise.resolve(empty)).then(({ default: drawn }) => {
      for (const [name, body] of Object.entries(drawn)) bodies.set(`${set}:${name}`, body);
      for (const listener of listeners) listener();
    });
    loading.catch(() => shards.delete(key));
    shards.set(key, loading);
  }
  return loading;
}

// The drawing when it is here: a string, null when the set has no such icon, undefined while it
// has not loaded (`loadSetIcon` fetches it).
export function setIconBody(set: IconSetId, name: string): string | null | undefined {
  return bodies.get(`${set}:${name}`);
}

export async function loadSetIcon(set: IconSetId, name: string): Promise<string | null> {
  const key = `${set}:${name}`;
  const known = bodies.get(key);
  if (known !== undefined) return known;
  const info = (await loadIconSet(set)).byName.get(name);
  if (!info) {
    bodies.set(key, null);
    for (const listener of listeners) listener();
    return null;
  }
  await loadShard(set, info.shard);
  return bodies.get(key) ?? null;
}

// Called whenever drawings arrive, for `useSyncExternalStore`.
export function subscribeSetIcons(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The icon as SVG markup in the current text colour, 1em square and sitting on the line of text:
// for places React does not draw (an editor decoration). Without `body`, an empty box of that size.
export function setIconMarkup(body = ""): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" style="display:inline-block;vertical-align:-0.15em" aria-hidden="true">${body}</svg>`;
}

// Icons with a word starting with every word of the query, best first: the name itself, a name
// starting with the query, a word of the name starting with one, then the category.
export function searchSetIcons(index: IconSetIndex, query: string, limit = 240): SetIconInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const ranked: { icon: SetIconInfo; rank: number }[] = [];
  for (const category of index.categories) {
    const group = ` ${category.name.toLowerCase()}`;
    for (const icon of category.icons) {
      const label = icon.label.toLowerCase();
      let rank = 0;
      for (const word of words) {
        if (label.startsWith(word)) rank += label === q ? 0 : 1;
        else if (` ${label}`.includes(` ${word}`)) rank += 2;
        else if (group.includes(` ${word}`)) rank += 3;
        else {
          rank = -1;
          break;
        }
      }
      if (rank !== -1) ranked.push({ icon, rank });
    }
  }
  // A stable sort: icons of one rank stay in the picker's order.
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((r) => r.icon);
}
