# AGENTS.md - @lydie/plugin-connectors

Built-in plugin "Connectors": a collection can be connected to a source its pages come from, the way
a folder is connected to a place. Feeds (a Letterboxd diary, any RSS or Atom feed) are pulled and
synced; lookups (books from Open Library, films from Wikipedia) are searched, to add pages or fill
in the ones there.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Sources only read (`src/sources/`); writing is `@lydie/plugin-api/sources` (`syncFeed`, `addItems`,
  `fillRows`), through operations. Never write SQL or touch files.
- What a sync may change: the source's fields and `Link` on pages it matches (by `Link`), and new
  pages (title, values, text, the source's `defaults`). Never a page's title or text after it was
  created, never the person's own properties, never a delete. Tell the person so where it matters
  (the connect dialog says it).
- A source's `id` is stored in collections (`config.source.connector`, `.base` `lydie.source`):
  never rename one. Its settings sync and sit in the folder: never ask for a secret there (an API
  key would need `platform.secrets`).
- Sources that send no CORS headers set `needsNet` and run only where `app.net` exists (the desktop
  app); the web app's CSP lists the origins lookups call (`apps/web/csp.ts` `CONNECTOR_ORIGINS`):
  a new lookup's API goes there too.
- Select elements in tests by role, label or test id.

## Sources (`src/sources/`)

| id                | kind   | where           | fields                                                  |
| ----------------- | ------ | --------------- | ------------------------------------------------------- |
| `open-library`    | lookup | everywhere      | Cover, Author, Year, Genres (subjects, filtered), Pages |
| `wikipedia-films` | lookup | everywhere      | Poster, Year, Genres, Director, Runtime                 |
| `letterboxd`      | feed   | desktop (`net`) | Poster, Year, Rating, Watched, Liked, Rewatch           |
| `rss`             | feed   | desktop (`net`) | Published, Author, Image                                |

- Letterboxd: `letterboxd.com/<username>/rss/` (the latest ~50 diary entries; Letterboxd's API is
  invite-only). One page per film: rewatch links (`/film/x/2/`) fold into `/film/x/`; the newest
  entry wins. The review becomes the new page's text, "Watched on …" does not.
- Films (Wikipedia): English Wikipedia's search limited to `hastemplate:"Infobox film"` (title,
  poster as the lead image with `pilicense=any`, linked not copied, the description), then Wikidata
  for director, genres ("science fiction film" → "Science fiction"), release year (the
  description's year, else the earliest publication date) and running time. Three requests.
- Open Library: `search.json` with the fields it needs; subjects become at most four genres (short,
  no commas, digits or parentheses, not shelf words such as "New York Times bestseller").
- iTunes Search was tried for films and dropped: its film search returns nothing (Nov 2026).
- `http.ts`: `getText`/`getJson` turn failures into `SourceError` messages for the person.
- Tests: one per source (`letterboxd.test.ts`, `rss.test.ts`, …) against recorded answers in
  `src/sources/fixtures/`.

## What it adds

- Document menu on a collection: "Connect to a source…" / "Change connection…", "Disconnect
  source". Commands: "Connect collection to a source…", "Sync collection" (feeds), "Add to
  collection from source…" (lookups).
- `ConnectDialog.tsx` (overlay `connectors.connect`, props `{ databaseId, title }`): the sources as
  radios (feeds disabled without `app.net`, "In the desktop app."), the source's settings, and what
  it adds. A feed is pulled before connecting, so a wrong username fails in the dialog. Connecting
  (`run.ts` `connect`, one undo step) stores the source (`database.update`), adds the missing
  properties (and the board's select with its options), adds a board when the collection has none
  (grouped per the source, its image on the cards, Link and the image hidden) and gives existing
  the person's boards and lists the new bookkeeping properties hidden; then a feed's first sync.
- `SourceButton.tsx` (document slot `actions`, before Share and •••): the source's name; its menu
  says what is connected and when it last synced (per device, the plugin's storage
  `sync:<databaseId>`), with Sync now / Add from … / Fill in details / Open … / Change connection…
  / Disconnect. A feed syncs by itself when its collection opens and the last sync is older than
  `AUTO_SYNC_MS` (30 min); that sync is not an undo step and is silent unless it fails.
- `AddDialog.tsx` (overlay `connectors.add`): search as you type (300 ms), results with thumbnail,
  title and a line; Add writes the page at once (one undo step each); pages already in the
  collection (by Link) show "Added".
- "Fill in details" (`run.ts` `fillIn`): the first `FILL_LIMIT` (50) pages without a Link, looked up
  by title four at a time; the result whose title matches (`titleKey`), else the first; one undo
  step. If every lookup fails, the error is shown instead of "0 of N".
- One task per collection at a time (`track`): what runs shows on the button ("Syncing…",
  "Looking up 3 of 12…") in every tab, through `useSyncExternalStore`. Connecting holds it from
  reading the feed to the end of the first sync. While one runs, another (`BusyError`), Disconnect
  and Connect are refused and say why; the sync on opening skips quietly. A sync cancelled while
  reading its feed writes nothing.

## Not yet

- A `ctx.sources` contribution kind, so other plugins can add sources (the types are ready in
  `@lydie/plugin-api/sources`).
- Syncing on the hosted server on a schedule, and two-way connectors (GitHub issues, calendars).
- Sources with secrets (TMDB, Trakt) through `platform.secrets`.
- Letterboxd's full history from its CSV export (an importer).
