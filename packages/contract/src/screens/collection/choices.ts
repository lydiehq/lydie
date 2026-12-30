// Which view of a collection is open on this phone, and what the person changed in it for
// themselves: the filter, sorts, grouping and columns, until they are saved for everyone.
import { FilterNode, GroupBy, Sort, ViewColumn } from "../../database/index.ts";
import type { DatabaseView, ViewConfig } from "../../database/index.ts";
import type { Writer } from "../screen.ts";

// What a person can change, and how each reads back.
const PARTS = {
  filter: FilterNode.nullable(),
  sorts: Sort.array(),
  groupBy: GroupBy.nullable(),
  columns: ViewColumn.array(),
};
type Part = keyof typeof PARTS;
const NAMES = Object.keys(PARTS) as Part[];

export type Personal = Partial<Pick<ViewConfig, Part>>;

// Small values kept on this device.
export type Layouts = {
  layouts: {
    load(id: string): Promise<unknown>;
    save(id: string, value: unknown): Promise<void>;
    remove?(id: string): Promise<void>;
  };
};

const viewLayout = (databaseId: string) => `collection-view:${databaseId}`;
const changesLayout = (databaseId: string) => `collection-view-changes:${databaseId}`;

// What an app on a phone kept before other apps had these.
async function loadKept({ layouts }: Layouts, id: string): Promise<unknown> {
  const kept = await layouts.load(id);
  if (kept !== null && kept !== undefined) return kept;
  const before = id.replace("collection-view", "mobile-view");
  const old = await layouts.load(before);
  if (old === null || old === undefined) return null;
  await layouts.save(id, old);
  await layouts.remove?.(before);
  return old;
}

export async function rememberedView(store: Layouts, databaseId: string): Promise<string | null> {
  const saved = await loadKept(store, viewLayout(databaseId));
  return typeof saved === "string" ? saved : null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

// Kept by another version of the app, so a part that does not read is left out.
function readPersonal(stored: unknown): Personal {
  if (!isObject(stored)) return {};
  return Object.fromEntries(
    NAMES.flatMap((name) => {
      const read = PARTS[name].safeParse(stored[name]);
      return read.success ? [[name, read.data]] : [];
    }),
  );
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
    sameJson(a[key], b[key]),
  );
}

// What still differs from the saved view.
function differing({ config }: DatabaseView, own: Personal): Personal {
  return Object.fromEntries(
    NAMES.filter((name) => own[name] !== undefined && !sameJson(own[name], config[name])).map(
      (name) => [name, own[name]],
    ),
  );
}

const isEmpty = (personal: Personal) => Object.keys(personal).length === 0;

export type ShownView = {
  // As it is shown here.
  view: DatabaseView;
  // Whether that is not how everyone sees it.
  edited: boolean;
};

export function shownView(saved: DatabaseView, personal: Personal = {}): ShownView {
  const own = differing(saved, personal);
  if (isEmpty(own)) return { view: saved, edited: false };
  return { view: { ...saved, config: { ...saved.config, ...own } }, edited: true };
}

export type CollectionChoices = {
  viewId: string | null;
  // By view id.
  personal: Readonly<Record<string, Personal>>;
};

export type ViewChoices = {
  // Null until it has been read.
  get(databaseId: string): CollectionChoices | null;
  subscribe: (listener: () => void) => () => void;
  load(databaseId: string): Promise<void>;
  choose(databaseId: string, viewId: string): void;
  // A change over what is shown; null goes back to the saved view.
  change(saved: DatabaseView, patch: Personal | null): void;
  // Forgets changes the saved view has by now, so that a later change to it shows.
  settle(saved: DatabaseView): void;
};

export function createViewChoices(store: Layouts): ViewChoices {
  const listeners = new Set<() => void>();
  const held = new Map<string, CollectionChoices>();
  const NONE: CollectionChoices = { viewId: null, personal: {} };
  const hold = (databaseId: string, next: CollectionChoices) => {
    held.set(databaseId, next);
    for (const listener of [...listeners]) listener();
  };
  const keep = (id: string, value: unknown) =>
    void store.layouts
      .save(id, value)
      .catch((error: unknown) => console.warn("The open view was not kept", error));
  const setPersonal = (saved: DatabaseView, own: Personal) => {
    const now = held.get(saved.databaseId) ?? NONE;
    const { [saved.id]: _, ...others } = now.personal;
    const personal = isEmpty(own) ? others : { ...others, [saved.id]: own };
    hold(saved.databaseId, { ...now, personal });
    keep(changesLayout(saved.databaseId), personal);
  };
  return {
    get: (databaseId) => held.get(databaseId) ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async load(databaseId) {
      if (held.has(databaseId)) return;
      const [viewId, changes] = await Promise.all([
        rememberedView(store, databaseId),
        loadKept(store, changesLayout(databaseId)),
      ]).catch(() => [null, null] as const);
      const stored = isObject(changes) ? Object.entries(changes) : [];
      const personal = Object.fromEntries(stored.map(([id, own]) => [id, readPersonal(own)]));
      // Chosen or changed while this was read: that is newer.
      const now = held.get(databaseId) ?? NONE;
      hold(databaseId, {
        viewId: now.viewId ?? viewId,
        personal: { ...personal, ...now.personal },
      });
    },
    choose(databaseId, viewId) {
      hold(databaseId, { ...(held.get(databaseId) ?? NONE), viewId });
      keep(viewLayout(databaseId), viewId);
    },
    change(saved, patch) {
      const now = held.get(saved.databaseId)?.personal[saved.id];
      setPersonal(saved, patch ? differing(saved, { ...now, ...patch }) : {});
    },
    settle(saved) {
      const now = held.get(saved.databaseId)?.personal[saved.id];
      if (!now) return;
      const own = differing(saved, now);
      if (Object.keys(own).length < Object.keys(now).length) setPersonal(saved, own);
    },
  };
}

const byStore = new WeakMap<Layouts, ViewChoices>();

// One per open workspace: the screen and the sheets over it show the same choices.
export function viewChoices(store: Layouts): ViewChoices {
  let choices = byStore.get(store);
  if (!choices) byStore.set(store, (choices = createViewChoices(store)));
  return choices;
}

// What is shown here becomes the view everyone has; `settle` then forgets the changes. Only what was
// changed is written: someone else may have changed the rest meanwhile.
export async function saveForEveryone(
  writer: Pick<Writer, "execute">,
  saved: DatabaseView,
  shown: DatabaseView,
): Promise<void> {
  const config = differing(saved, shown.config);
  await writer.execute("database.updateView", { id: saved.id, config });
}
