// Connectors: where a collection's pages can come from besides being written in Lydie.
//
// A source reads; writing is the sync engine's (`./sync.ts`), so every connector writes the same
// way and in every kind of workspace (operations reach a folder, this browser's database and a
// cloud workspace's replica alike), as importers do.
//
// Two kinds:
// - feed: `pull(settings)` lists what the source has now (a Letterboxd diary, an RSS feed). A sync
//   adds what is new and refreshes what changed.
// - lookup: `search(query)` finds things by name (Open Library, iTunes). The collection gets an
//   "Add from …" search, and "Fill in details" looks up pages that have none yet by their title.
//
// Ownership, per page: the source owns its `fields` (and `Link`); everything else (other
// properties, the page's own text after it was created, its title after it was created) is the
// person's and a sync never touches it. Pages are matched by `Link`, the item's address at the
// source, so a page renamed or moved within the collection is still the same page. A sync never
// deletes: something gone from a feed stays.
import type { PropertyType, PropertyValue } from "@lydie/contract";

// The property that says where a page came from, and matches it on the next sync.
export const LINK_FIELD = { key: "Link", name: "Link", type: "url" } as const satisfies SourceField;

export type SourceFieldType = Extract<
  PropertyType,
  "text" | "number" | "date" | "url" | "select" | "multiSelect" | "files" | "checkbox"
>;

// A property the source fills. `key` is the frontmatter key and the default name.
export type SourceField = {
  key: string;
  name: string;
  type: SourceFieldType;
  // Shown on cards (board) when the collection is first connected; default true.
  card?: boolean;
};

// One setting the person gives when connecting (stored with the collection: never a secret).
export type SourceSetting = {
  key: string;
  label: string;
  placeholder?: string;
  description?: string;
  required?: boolean;
};

export type SourceItem = {
  // The item's address at the source: its identity, written to `Link`.
  link: string;
  title: string;
  // By field key; null or missing leaves the property as it is.
  values: Readonly<Record<string, PropertyValue | null>>;
  // The text of a page this item creates (a poster, a review). Never written to a page that exists.
  markdown?: string;
  // For lists of results (the "Add from …" search): a line under the title and a thumbnail.
  subtitle?: string;
  image?: string;
};

export type SourceFetch = (
  url: string,
) => Promise<{ status: number; contentType: string | null; text: string }>;

export type SourceContext = {
  // GETs text: the shell's own request where the source needs it (`net`), else the page's fetch.
  getText: SourceFetch;
  signal?: AbortSignal;
};

export type SourceDef = {
  // Stored in the collection's `source.connector`: never change it once shipped.
  id: string;
  name: string;
  description: string;
  kind: "feed" | "lookup";
  settings: readonly SourceSetting[];
  fields: readonly SourceField[];
  // The card image (a `files` field) of the board connecting adds.
  cover?: string;
  // The board connecting adds when the collection has none: grouped by `groupBy`, a field's key
  // or a select of the person's own that connecting creates with `options` ("To read", "Read").
  board?: {
    name: string;
    groupBy: string;
    options?: readonly string[];
    direction?: "asc" | "desc";
    // How the cards draw the image; default flat.
    coverStyle?: "flat" | "book" | "cassette";
  };
  // A list view connecting adds when the collection has none, its rows led by the image drawn
  // per `board.coverStyle` (a shelf of books, a stack of tapes).
  list?: { name: string };
  // Values for pages a sync or a search creates (never written to pages that exist), by property
  // key or name: { Status: "To read" }. Left out when the collection has no such property.
  defaults?: Readonly<Record<string, PropertyValue>>;
  // The source sends no CORS headers, so it works only where the shell can fetch for the page
  // (`app.net`, the desktop app).
  needsNet?: boolean;
  // A short line about a connection: "dave's diary on Letterboxd".
  describe?(settings: Readonly<Record<string, string>>): string;
  // Where to see the connection at the source (a profile), if anywhere.
  homepage?(settings: Readonly<Record<string, string>>): string | null;
  // kind "feed".
  pull?(settings: Readonly<Record<string, string>>, ctx: SourceContext): Promise<SourceItem[]>;
  // kind "lookup": best matches first.
  search?(
    query: string,
    settings: Readonly<Record<string, string>>,
    ctx: SourceContext,
  ): Promise<SourceItem[]>;
};

export function defineSource(def: SourceDef): SourceDef {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(def.id)) throw new Error(`Invalid source id: ${def.id}`);
  if (def.kind === "feed" && !def.pull) throw new Error(`Feed ${def.id} has no pull`);
  if (def.kind === "lookup" && !def.search) throw new Error(`Lookup ${def.id} has no search`);
  return def;
}
