import type { AccessLevelValue as AccessLevel, DefinitionInput, Properties } from "@lydie/contract";

// Where a page sits. Its title travels with the page.
export type Place = { parent: string | null; order: string; trashed: boolean };

export type Page = Place & {
  title: string;
  properties: Properties;
  body: string;
  // The collection's definition; null for a page that is none.
  database: DefinitionInput | null;
};

// What someone changed in a page, each from what they had before them.
export type PageEdit = {
  title?: string;
  properties?: { set: Properties; unset: string[] };
  body?: { from: string; to: string };
  database?: { from: DefinitionInput | null; to: DefinitionInput | null };
};

export type PagesEvent =
  | { type: "changed"; ids: ReadonlySet<string> }
  // Not this person's to read any more, or deleted for good.
  | { type: "gone"; ids: string[] }
  | { type: "level"; ids: ReadonlySet<string> }
  // The workspace did not take an edit to a page's text, or (`isNew`) the page itself. `text` is the
  // body that was sent. Told once to someone who listens, and again after a run that did not `save`.
  | { type: "refused"; id: string; isNew: boolean; text: string | null };

// The pages of a workspace as a folder peer needs them, whatever keeps them. What is changed here is in
// what `get` answers at once, and is stored by `save`, in one write with what was given to `keep`: an
// agreement that is older or newer than the page would make a device do a change twice, or undo it.
export type Pages = {
  // Pages whose text has arrived.
  ids(): Iterable<string>;
  has(id: string): boolean;
  // Whether it is there for this person, also before its text has arrived.
  knows(id: string): boolean;
  // The same object until the page changes.
  get(id: string): Page | null;
  // Its text is on the way to the workspace: the answer says what the page is.
  awaits(id: string): boolean;
  // Whether what is here is the workspace: false until it has arrived once.
  isReady(): boolean;
  // Resolves once every page is here with its text.
  whenComplete(): Promise<void>;
  // null: a page only this device has.
  level(id: string): AccessLevel | null;
  // Text, title and properties.
  mayWrite(id: string): boolean;
  // Trash, restore, and its order.
  mayPlace(id: string): boolean;
  mayAddTo(parent: string | null): boolean;
  // Whether a page may be put there without changing who can read it.
  keepsReaders(id: string, parent: string | null): boolean;
  create(id: string, page: Page): void;
  edit(id: string, change: PageEdit): void;
  place(id: string, change: Partial<Place>): void;
  keep(key: string, value: string | null): void;
  kept(prefix: string): Map<string, string>;
  save(): Promise<void>;
  subscribe(listener: (event: PagesEvent) => void): () => void;
};
