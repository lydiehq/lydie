# AGENTS.md - @lydie/contract

Operation and query definitions (Zod 4), entity and event schemas, the error envelope, the API version
and the `versionChanges` table, and the workspace layout types. Generates OpenAPI 3.1, MCP tool
definitions and CLI command metadata. The seam between the public client and the hosted core: the same
definitions run on both sides.

Licence: MIT.

## May depend on

nothing internal (external: `zod`, and `yaml` for `.base` files and frontmatter, only from
`src/files.ts`'s modules). `scripts/check-boundaries.ts` is
authoritative and runs in CI.

## Rules

- Pure definitions: no I/O, no runtime state. Handlers live in `@lydie/runtime` (client) or the core.
- Every user-visible action is an operation defined with `defineOperation` (mutations) or `defineQuery`
  (reads) and added to `operations` in `src/registry.ts`.
- Every operation has `rest`, `mcp` and `cli` projections, or `internal: { reason }`. The parity test fails
  otherwise. `mcp` is a tool (`{ name, title }`) or `{ none: reason }` (see "MCP tools").
- Every mutation declares `undo`: `"inverse"` (its handler records the operations that undo it) or
  `{ none: "reason" }` (then it must be `destructive`). The parity test fails otherwise, and a runtime
  test fails if an `"inverse"` operation has no undo/redo round-trip scenario.
- An operation whose input holds a secret (a token, a password, credentials) declares the keys:
  `secrets: ["credentials"]` (top-level input keys; `defineOperation` checks they exist). Every
  copy of an input that is kept or sent on (an operation log, the history journal) goes through
  `redactInput(op, input)`, which replaces their values with `REDACTED` (`"[redacted]"`; absent,
  undefined and null values stay, so the log still says what changed). Never redact the input an
  operation runs with, or an upload queue the server replays. Its inverse steps must not carry
  the secret either (or it is `undo: { none }`). `secrets.test.ts` (and the core's registry test)
  fails on a mutation input key named like a secret (`SECRET_KEY`: credentials, password, token,
  secret, apiKey, also as a suffix) that is neither declared nor allow-listed with a reason.
  Also exported: `inputKeys(schema)`, `undeclaredSecrets(op)`.
- The projections (OpenAPI, MCP tools, CLI commands) are built from the registry at runtime; none
  is committed. `generated/` holds the templates (`scripts/templates.ts`) and the screens'
  types and recordings (`scripts/screens`); regenerate, do not hand-edit.
- `src/screens/` (`@lydie/contract/screens`) is what screens show and do on every platform: State,
  Action and Effect as schemas, and a driver over ports. No React, SQL or platform code. Read its
  README.md before changing one; `bun run screens` writes the generated files again.
- Tests: `bun test` (`bun --filter=@lydie/contract run test`).

## Public API (`src/index.ts`)

```ts
// Definitions
defineOperation({ id, summary, description?, input, output, scopes, destructive, idempotent,
  undo?: "inverse" | { none: string },   // required for registry operations (parity test)
  composite?: boolean,                     // runs other ops via ctx.exec; only those are logged
  emits?, rest?, mcp?, cli?, ui?, internal?,
  secrets?: string[], recorded?: string[] /* only a replay or an undo gives these: not in MCP or the CLI */ }): OperationDef<Id, I, O, "mutation">   // top-level input keys; see Rules
defineQuery({ id, summary, description?, input, output, scopes, rest?, mcp?, cli?, internal? })
  : OperationDef<Id, I, O, "query">       // readOnly, idempotent, undo null, never logged
mcp: { name, title, outputSchema?, destructive?, openWorld? } | { none: reason }   // McpToolSpec | McpNone
mcpToolOf(op): McpToolSpec | null         // the operation's tool, or null
createRegistry(...ops): RegistryOf<T>     // rejects duplicate ids, routes, MCP names, CLI commands
operations                                // every operation (typed by id)
type OperationId, Operations, Registry, AnyOperation, InputOf<O>, ParsedInputOf<O>, OutputOf<O>, UndoSpec
foldText(text), FOLDED_LETTERS            // text as collection views order and match it, in every engine:
                                          // Latin letters lower-case and without marks, from one table
SCOPES, type Scope, hasScope(granted, scope) // "docs:read" | "docs:write" | "inbox:write";
                                          // docs:write covers inbox:write
CAPTURE_TYPES, CaptureType                // inbox.capture's `type`: article | selection |
                                          // bookmark | recipe | video | post (the inbox's Type options)
CAPTURE_FIELDS, ClipRule, clipProperty(key, rule, properties)
                                          // what a clip of each type carries ({ key, type }), a
                                          // collection taking a type (`DatabaseConfig.clips`:
                                          // { type, fields?: key → property id | null }), and the
                                          // property a field goes to there (src/capture.ts,
                                          // src/database/clips.ts)
CaptureAttachment, MAX_CAPTURE_ATTACHMENTS // inbox.capture's `attachments` (≤ 20, titled
                                          // captures only, filenames unique ignoring case):
                                          // { filename, contentType, size, sha256 }, bytes
                                          // stored first (hosted: the core's inbox.prepareUpload)
                                          // its `properties`: at most 32, keys ≤ 100 characters,
                                          // text ≤ 2,000, lists ≤ 50 items
encodeClipperKey(c), decodeClipperKey(key) → ClipperConnection | null
                                          // "lydie-clip:" + base64url {v:1, apiUrl, workspaceId,
                                          // token}: the web clipper's key (src/clipper-key.ts)
CLIPPER_NATIVE_HOST, CLIPPER_NATIVE_PROTOCOL, CLIPPER_NATIVE_MIN_PROTOCOL, CLIPPER_EXTENSION_IDS,
NativeRequest, NativeCapture, FolderDestination, RELAY_LAUNCH, type NativeResponse, RelayState, …
                                          // the clipper ⇄ desktop app protocol over native
                                          // messaging (src/clipper-native.ts): hello, destinations,
                                          // upload (a file's bytes, base64, ≤ CLIPPER_NATIVE_MAX_FILE),
                                          // capture (inbox.capture's input without workspaceId),
                                          // show. A shape change raises CLIPPER_NATIVE_PROTOCOL.
type UploadResult, UploadConflict, DocConflict // what the core answers to uploaded operations, and
                                          // a body conflict as the app keeps it (src/upload.ts)
```

Operations (mutations marked M; `undo` none marked ✗):

| Area       | Ids                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc        | create M, rename M, move M, delete M (to trash), restore M, purge M✗, setProperties M, deletePropertyValue M (composite; a value from every page outside a collection owning the key), updateBody M, update M (composite), get, listTree, listChildren, search, backlinks, blockBacklinks, unlinkedMentions, unresolvedLinks, listVersions, getVersion, restoreVersion M                                                                                                                                               |
| trash      | list, empty M✗                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| attachment | create M, delete M (to trash), restore M, purge M✗, get, list                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| history    | listSessions, listBySession, undoSession M (composite)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| favorite   | add M, remove M, list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| activity   | list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| workspace  | rename M, export                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| template   | install M (composite)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| database   | create M, update M, delete M, restore M, setDefinition M, get, list, query; addProperty M, renameProperty M, updateProperty M, changePropertyType M, moveProperty M, deleteProperty M, restoreProperty M; addOption M, updateOption M, moveOption M, deleteOption M; createView M, renameView M, duplicateView M, moveView M, updateView M, deleteView M, restoreView M; createRow M (composite), setValues M, moveRow M (composite), duplicateRows M (composite), deleteRows M (composite), restoreRows M (composite) |

```ts
// Entities (Zod schemas + inferred types)
Uuid, WorkspaceId, Timestamp, SortKey, Title, PropertyKey, PropertyValue, Properties, Workspace,
Document (+ createdBy?/updatedBy?: ActorRef | null), ChildEntry (+ childCount), TreeEntry (+ depth),
DocumentBody { markdown, version }, Link, LinkKind ("link" | "embed"), LinkSyntax ("wikilink" | "markdown"),
BlockId, Block, Backlink, UnresolvedLink, UnlinkedMention, SearchHit, Attachment, TrashItem,
Actor (user | agent(app, onBehalfOf) | system), ActorRef, actorRef(actor), parseActorRef(ref),
InverseStep { op, input }, HistoryEntry, HistorySession, Warning, BodyEdit

// Layout (device state, not operations): TabPath ("/d/<docId>", docPath, parseDocPath, docIdOf, HOME_PATH), TabState, TabHistoryEntry, Tab,
// TabGroup, LayoutSplit, LayoutNode, LayoutWindow, Layout, LAYOUT_VERSION. Reducers: @lydie/runtime/layout.

// Events: eventData, EVENT_TYPES, EventType, EventDataOf<T>, LydieEvent (envelope: id, type, workspaceId,
// at, actor, operationId, sessionId?, data). Types: doc.created|renamed|moved|deleted|restored|purged|
// propertiesChanged|bodyUpdated, attachment.created|deleted|restored|purged, database.changed

// Databases (src/database/): entities Database, DatabaseConfig, DatabaseProperty, PropertyType,
// PropertyConfig(+Input), SelectOption, Color, StatusGroup, RelationConfig, RollupConfig, RollupFunction,
// DatabaseView, ViewType, ViewConfig, ViewLayout, ViewColumn, Sort, GroupBy, GroupKey, DateBucket,
// FilterNode (condition | expression | group and/or/not, 3 levels), FilterOp, FilterValue, RelativeDate,
// MeValue, DatabaseDefinition, DefinitionInput, PropertyInput, ViewInput, ViewWindow, ViewResult,
// ViewRow, ViewGroup, RelatedRow, STORED_TYPES, LIST_TYPES, isStoredType
// .base files: toBaseObject, fromBaseObject, effectiveColumns, BASE_FORMAT_VERSION,
//   baseMembership(filters) → { folder, rest } (the folder `file.inFolder("…")` names, as the whole
//   top-level filter or at the top of its `and`; slashes at the ends dropped); the text
//   (toBase / fromBase) is in `@lydie/contract/files`, below
// Bases expressions: parseExpression, tryParseExpression, printExpression, refOf, refsIn, refExpr,
//   refString, parseRefString, quote, ExpressionError, type Expr (+ node types), PropertyRef.
//   map/filter/reduce take their expression as an unevaluated argument (`value`, `index`,
//   `acc` are locals there, not properties; reduce's start value is outside them)
// FORMULA_FUNCTIONS (FormulaFunction { name, group, kind: function | method | field, signature,
//   description, example, result, lydie? }), FORMULA_GROUPS: the functions formulas can use, as
//   data. The formula editor lists them; @lydie/runtime's formula-functions.test.ts evaluates
//   every example, so add a function here and in the evaluator together (LYD-500)
// Filters ⇄ Bases statements: toBaseFilter(Root), fromBaseFilter, conditionExpr, exprCondition,
//   propertyRef, propertyRefString, ME_TOKEN ("@me"), rollupFormula
// Values: checkValue, convertValue (type changes), toFileValue / fromFileValue (ids ⇄ links),
//   operatorsFor(type), sortable(type), formatsNumbers(type)
// Team rows synced from the core (empty locally): WorkspaceMemberRow, TeamspaceRow, TeamspaceMemberRow,
//   DocumentGrantRow, DocumentAccess, AccessLevelValue, ACCESS_LEVELS

// Errors: { error: { code, message, hint?, details? } }
ErrorCode, ErrorEnvelope, LydieError(code, message, { hint?, details? }), isLydieError,
isStorageFull(error), plainStorageError(error) // the device is full: said so a person can act on it

// Versioning and the operation log
LYDIE_VERSION ("2026-11-12"), LYDIE_VERSION_HEADER, versionChanges, VersionChange,
AppliedOperation   // { id, operation, input, actor, sessionId?, workspaceId, createdAt, version }

// Projections
toOpenApi(registry) (adds x-lydie-undoable on mutations), toMcpTools(registry) (whoami + the
registry's tools), toMcpTool, mcpOperations, toCliCommands, toCliCommand, toJsonSchema
```

`@lydie/contract/files` (`src/files.ts`): what reads or writes YAML, kept out of the main entry
point so that loading the contract does not load `yaml` (~100 KB, which every app and server would
otherwise evaluate at startup). `files.test.ts` checks that `index.ts` never reaches it.

```ts
toBase(def, { folder?, linkFor?, resolveProperty? }): string
fromBase(text, { newId, existing?, types?, idFor? }): { id, folder, definition, warnings }
frontmatterBlock(properties, eol?): string
planFolder(snapshot): FolderPlan
```

Import it statically where files are read or written (the file bridge), or `await import()` it on
first use from code that is on a startup path (`@lydie/runtime`'s `exportWorkspace`).

`@lydie/contract/collection` (`src/collection/`): what showing and editing a database's views needs,
free of the DOM and React, so the web plugin and the phone app share one implementation. Not in the
main entry point, which servers load.

```ts
// values.ts: rowValue, relatedRows, valueText, formatDate, formatNumber, parseDateValue, optionFor, …
// parse.ts: numbers, dates, checkboxes and lists typed or pasted as text
// view-model.ts: allColumns, visibleColumns, tableItems, dataWindow, shapeOf, groupLabel, summaries
// virtual.ts: windowFor, visibleRange, prefixSums, columnsInView
// window.ts: ViewParams, ViewItem (what a live view is asked and answers), createWindowCache,
//   pageRowViewParams(definition, { id }) (a page's own row, for its computed values)
// implied.ts: impliedValues, groupedValues, groupMoveValues (@lydie/runtime's createRow and moveRow
//   use them too)
// page-layout.ts: layoutOfPage, placeProperties (pinned, shown, hidden); calendar-model.ts: month
//   and week grids, day arithmetic
// chart-model.ts: chartQuery and chartSource (what a chart asks its view for, and whether that
//   answered it), series, heatmap, measureText, axes
// filter-model.ts: a filter as nested groups edited by path, operator and relative date labels;
//   chips-model.ts: the same as a row of conditions, whose operators follow the number of values
// group-order.ts: what can be grouped by, and a manual order of the groups
// search.ts: withSearch; templates-model.ts: effectiveDefault and the "New" menu's items
```

`Document` mirrors the synced `documents` table: `id` (a UUID, minted client-side), `workspaceId`,
`parentId` (nullable), `title`, `sortKey` (fractional index, siblings sort by `(sortKey, id)` in byte
order), `properties` (typed frontmatter), `createdAt`, `updatedAt`, `deletedAt` (nullable, set while in
the trash), `createdBy`/`updatedBy` (`ActorRef`). Timestamps are ISO 8601 UTC strings.

`ActorRef` is how authorship is stored in `created_by`/`updated_by` columns: a user is their plain user
id (what the core stores), an agent is `agent:<app>:<agentId>:<onBehalfOf>`, the system `system:<id>`.
`createdBy`/`updatedBy` are optional in the schema only so rows from peers that do not write them parse.

`Link.kind` was `"wikilink" | "markdown" | "embed"` before 2026-11-13; it is now `kind` (`link`/`embed`)
plus `syntax` (`wikilink`/`markdown`). `@lydie/store` reads old rows correctly.

## Ids (`src/ids.ts`)

- Ids are UUIDs, lowercase with hyphens (`Uuid`, `isUuid`). New ones are version 7, minted by
  `@lydie/runtime`'s `uuid()`: time first, so they sort in creation order (the operation log and
  the history journal are read `ORDER BY id`).
- Until November 2026 ids were ULIDs. Every stored id was rewritten as the same 128 bits
  (`uuidFromUlid`, which keeps the order): the core's Postgres by migration `0022_ids_uuid`, local
  databases by `@lydie/store` migration 8, `localStorage` by the web app, and a folder's `.lydie/`
  files, `.base` files and `id:` frontmatter as they are read (`uuidsForUlids`). Stored ids are
  never ULIDs any more; do not add code that expects one.
- Text people wrote can still spell an id as a ULID (a `[[link]]` by id, an `attachment:`
  reference): read ids out of text with `normalizeId`.
- Ids derived by hashing (`starterId`, bridge-fs `deriveId`) hash the workspace id in its ULID
  spelling (`hashSpelling`), so they are the ids they were before the change.

`recordOpen` and `jumpList` (`src/recents.ts`) keep the pages opened on a device and make "Jump back
in" of them.

`hasContent` and `trashQuestion` (`src/trash-rule.ts`) say whether an app asks before a page goes to
the trash, and in what words.

`slugify(text, fallback?)` (`src/slug.ts`) makes the readable part of a URL: a workspace's slug
(`WORKSPACE_SLUG` is what one may be) and the title in a document's URL.

## Adding an operation

1. Define it in `src/operations/<area>.ts` with `defineOperation`/`defineQuery`, including projections and,
   for mutations, `undo`.
2. Add it to `operations` in `src/registry.ts`; add new event types to `eventData` and `LydieEvent` in
   `src/events.ts`.
3. Implement the handler in `@lydie/runtime` (`src/handlers/`), recording inverses with `ctx.inverse`,
   and add an undo scenario to `runtime/src/undo.test.ts`. If it needs new data access, extend the ports
   there (as optional members) and implement them in `@lydie/store` and the memory ports.
4. If the hosted API serves it, regenerate `@lydie/sdk` from the running API
   (`bun --filter=@lydie/sdk run generate`) and commit the result.

## Databases

A database is a document; its live children are the rows; every row is an ordinary document whose
`properties` hold its values. Schema and views are three tables (`databases` id = document id,
`database_properties`, `database_views`), all soft-deleted.

Property values by type:

| type                                                  | stored in `properties[key]`                                                     | frontmatter                 |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------- |
| text, url, email, phone                               | string                                                                          | string                      |
| number                                                | number                                                                          | number                      |
| select, status                                        | option name                                                                     | string                      |
| multiSelect                                           | option names                                                                    | list                        |
| date                                                  | `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm[:ss]`; with an end `start/end` (config.range) | string                      |
| checkbox                                              | boolean                                                                         | boolean                     |
| person                                                | user ids                                                                        | list                        |
| files                                                 | attachment ids or URLs                                                          | list of `"[[path]]"` / URLs |
| relation                                              | document ids                                                                    | list of `"[[Path/Title]]"`  |
| title, createdTime, updatedTime, createdBy, updatedBy | document columns                                                                | not stored                  |
| formula, rollup                                       | computed                                                                        | (formula in the .base file) |

Rows, filters and rules hold an option's name, not its id. Every write finds the option with one function
(`src/database/options.ts`): `findOption` for what a person, an agent or the API writes (spelled so, else
whatever the case, outer spaces and composition; then a name it had before; `madeAt` reads a name as of then)
and `findSpelledOption` for files and undo (exactly the name, or the last to have it). `SelectOption.formerNames`
(`{ name, until }`, the last 20) is kept by the runtime: a list without them, as an older app sends, loses
none. It is in the `.base` file's `lydie` block, not in what an agent reads (`definitionForAgents`).

`config.source` (`DatabaseSource { connector, settings }`, null by default) is the connector a
collection's pages are synced from (plugins/connectors: "letterboxd", "rss", "open-library",
"wikipedia-films"). Set and cleared with `database.update({ source })` (undoable); written to the
`.base` file as `lydie.source`, and a `lydie.source` that does not parse reads back as null. The
contract only stores it: what a connector does is client code, and settings are not secret
(they sync and sit in the folder).

`config.owner` (`DatabaseOwner { plugin, key, roles, hidden }`, absent by default) marks the
collection a plugin shows through a page of its own (Tasks, Clips; LYD-712). The plugin finds it
by this, never by its title, and reads properties through `roles` (role → property id), so
everything can be renamed. `database.ensureOwned({ workspaceId, owner, plan })` finds it or makes
it from an `OwnedPlan` (`database/owned.ts`) with ids derived from the workspace and the person (`ownedId`), adds
back a planned property a role has lost, and returns one in the trash as `trashed` without making
a second. `database.setOwner` binds, rebinds or releases. While owned, a property a role names
cannot be deleted or change type and the collection cannot be turned back into a page
(`forbidden`); rows, other properties and views stay free. The guard is against accidents, not a
boundary, and does not apply to `system` actors: the file bridge writes what the folder says and
the next `ensureOwned` repairs it. Written to the `.base` file as `lydie.owner`; one that does not
parse reads back as an ordinary collection, and a role whose property is not in the file is
dropped.

`key` is the frontmatter key (default: the name as typed); renaming a property changes only its display
name (`displayName` in the .base file). Rows store option _names_ (readable files); renaming an option
rewrites the rows that use it in one undoable step. Deleting a property keeps the values in the rows.

### Automations and buttons (LYD-501)

- `DatabaseConfig.automations?: Automation[]` (at most `MAX_AUTOMATIONS`, 50; absent = none):
  `{ id, name, enabled (default true), trigger, actions (1..10) }`. `AutomationTrigger`:
  `{ type: "pageAdded" }` | `{ type: "valueChanged", propertyId, to?: { op, value? } }` (`to`: only
  when the new value matches, as a filter condition). `AutomationAction`: `setValues { on?: "page" |
{ relationPropertyId }, values }` | `addPage { databaseId, title? ("{Property}" fills in a value),
values?, linkBack? (a relation of the new page's collection) }`. `AutomationValue`: a
  `PropertyValue`, `{ now }`, `{ today, amount?, unit? }`, `{ me }`, `{ copy: ref }` (a value of the
  page that set it off), `{ add: n }`. Strict, flat schemas (no recursion, no defaults but `enabled`).
- Set with `database.update({ automations })` (all of them; null clears), not an MCP tool. Inputs name
  properties by id, key or name; stored configs hold ids.
- `button` property type: no value (not stored, never sorted, grouped or filtered: `operatorsFor` is
  empty), `config.button = ButtonConfig { label?, actions }`. `database.pressButton { propertyId,
rowId }` → `{ changed, created }` (composite; REST `POST /database-rows/{rowId}/press`, CLI
  `db row press`). Not an MCP tool: the tool list is at its budget and agents can set the same values
  with `write_database_rows`. For the same reason `change_database_schema` takes
  `PropertyConfigAgentInput` (no `button`); a config without it keeps the button's actions.
- `.base`: `lydie.automations` (one that does not parse is skipped with a warning); a button is a
  `formulas` entry of `null` (an empty column in Obsidian) plus its config in `lydie.properties`.
- Activity: `ActivityData.automation?: AutomationRef { kind: automation | button, id, name }` on
  changes an automation or a button made.
- What runs them, and how a replay of the log treats them: @lydie/runtime's AGENTS.md, "Automations".

### Databases on disk (for the file bridge)

- A database is a folder of rows plus `<Folder>/<Folder>.base` (inside the folder, so moving the
  folder moves the database). Write it with `toBase(def, { folder, linkFor })` where `folder` is the
  rows' vault-relative folder (written as `file.inFolder("…")`) and `linkFor(id)` the link target of a
  document (relation filter values); `resolveProperty(id)` lets rollups get a useful Obsidian formula.
  Rewrite it on every `database.changed` event and when the folder moves.
- Read it with `fromBase(text, { newId, existing, types, idFor })` (`existing` = the current
  definition, so ids survive files without a `lydie:` block; `types` = `.obsidian/types.json`), then
  apply with `database.setDefinition({ id, definition })`. A file without `lydie.id` is a new database:
  `database.create({ documentId })` for the folder's document first. `warnings` lists what was skipped.
- Row frontmatter ⇄ `properties`: `toFileValue`/`fromFileValue` map relation/files ids ⇄ `[[links]]`
  (unresolved links stay as written). Write row values on `doc.propertiesChanged`.
- `toBase`/`fromBase`/`frontmatterBlock`/`planFolder` come from `@lydie/contract/files`.
- Native Bases keys hold what Obsidian understands; Lydie-only settings live under `lydie:` (top level:
  `version`, `id`, `templates`, `defaultTemplate`, `filter`, `source`, `properties` with ids, types, options, relations, rollups,
  number formats; per view: `id`, `type: calendar`, `filter`, `columns` (hidden/all), `groupBy` extras,
  `subGroupBy`, `layout` extras, `cover`). Unknown keys are kept. Native keys win when they disagree.
- Inline databases: an embed `![[Tasks.base]]` (first view) or `![[Tasks.base#View name]]`; the
  runtime resolves `X.base` targets to the database document titled X.

## MCP tools (LYD-200, LYD-443)

- MCP tools are chosen, not one per operation (Linear's and Notion's servers, Anthropic's "Writing
  effective tools for agents"). An operation is a tool (`mcp: { name, title, outputSchema? }`) when
  an agent does that task on its own; otherwise `mcp: { none: reason }` names the tool that covers
  it ("update_doc sets the title") or why agents do not get it (permanent deletion, settings and
  ordering done in the app). The parity test requires one or the other and checks that a tool a
  reason names exists.
- There are no generic tools (the former `run_operation` / `describe_operation`): every tool either
  reads (`readOnlyHint`) or writes, which Anthropic's connector directory requires. A server lists
  the tools of the registry it runs: the contract's locally (31 plus `whoami`, ~50 KB, capped at
  55 KB in `contract.test.ts`), the contract's and the core's when hosted.
- Agent-sized operations bundle the fine-grained ones (composite): `doc.update` (`update_doc`:
  title, properties and body in one step; a database row's values go through
  `database.writeRows`; the body is written last), `database.writeRows` (`write_database_rows`),
  `database.changeSchema` and `database.changeViews` (both return a `DatabaseOutline`).
- `mcp.outputSchema?: boolean`: output schemas are opt-in. Set it only where an agent needs to know
  the shape of the result.
- `mcp.answer?: { schema, of }`: what an agent gets of the output, where most of it is what only an app
  needs. `get_database` and `create_database` answer without audit fields, sort keys and settings that
  are not set (LYD-371); REST, the SDK and the CLI keep the whole definition.
- `mcp.rowInput?: string`: an input naming a document that may also be a row's unique id ("LYD-12", LYD-369;
  `fetch_doc`, `update_doc`). The dispatcher finds the row with `doc.search`, whose hit for it has
  `UNIQUE_ID_SCORE` in every store; an id several rows have is refused with their ids.
- Hints (LYD-447): `destructiveHint` is the operation's `destructive` unless `mcp.destructive`
  says otherwise, and `openWorldHint` is `mcp.openWorld ?? false`. The directories count
  overwriting, taking access away and sending outside the workspace as destructive even when Lydie
  can undo it, so `update_doc`, `restore_doc_version` and `undo_session` (and the core's sharing and
  publishing tools) set `destructive: true` for MCP only; the operation's own flag still decides
  the app's confirmations. Overrides are for mutations only (test).
- Descriptions are shared with REST and the CLI, so they name other operations by id
  (`doc.restore`); `toMcpTools` swaps in the tool's name (`restore_doc`). Don't name an operation
  that is not a tool: tests fail on any operation id left in a tool description.
- JSON Schema defs: a schema whose input variant differs from its output gets an `<Name>Input` def.
  Give nested reusable schemas a `.meta({ id })`, so they appear once in `$defs`.
- `Link` and `Backlink` have an optional `sourceProperty` (frontmatter links, LYD-201).
- Connection defaults (LYD-286): MCP schemas make the top-level `workspaceId` and `sessionId`
  optional (`CONNECTION_DEFAULTS`); the dispatcher fills them from the server's `McpConnection`.
  The operations keep them required, so REST, the SDK and the CLI stay explicit. `whoami`
  (`WHOAMI_TOOL`) is answered by the dispatcher from `McpConnection.whoami` (`McpWhoami`): it
  describes the connection, not the workspace, so it is not an operation.
- `mcpInstructions({ mode: "hosted" | "local", workspace })`: the server instructions every MCP
  server sends. Change the guide there, not in a server. A test checks every tool it names exists.
- References (LYD-288): view settings name a property with `PropertyReference` (JSON `PropertyRef`:
  id, key or name); `query_database` takes a view id or name; `write_database_rows` takes a row id
  or unique id (`RowRef`, "LYD-12"). The runtime resolves them to ids (`database/refs.ts`); stored
  configs hold ids only.
- `doc.updateBody` `edits` are `BodyEdit { type?: replace | insertBefore | insertAfter | prepend |
append, oldStr?, newStr, replaceAll? }` (Linear's `patch`), all or nothing. Old
  `{ oldStr, newStr }` edits are replacements, as before.
- `database.writeRows` takes `markdown` per row and returns `rows: WrittenRow[]` (id, title,
  uniqueId, action). `ViewResult.hasMore` is set by `database.query`.
  `ViewResult.summaries` and `ViewGroup.summaries` (propertyId → value of `config.summaries`) are
  optional: a backend leaves out what it does not compute. `summaryValue(name, type, values)`
  defines each summary; `engineSummarizes(name, type)` says which ones an engine computes.
- Tools carry `title` both at the top and as `annotations.title` (Claude's directory portal reads
  the latter). The tool list drops the ±2^53 integer bounds.
- Every top-level parameter states its type: a parameter that is only a `$ref` (Uuid, SortKey, an
  enum) is inlined (`typedParameters`), because Claude's directory portal flags parameters without
  a `type` and does not follow refs. Nested schemas keep `$defs` (some are recursive).

## The folder format (`src/folder/`, plan "export guarantee")

The published spec is developers.lydie.co/folder-format, checked against the example folders in
`examples/folder-format/` by bridge-fs `src/folder-format.test.ts`: change all three together.

The one writer of the local folder layout, shared by the file bridge and every export
(`planFolder` and `frontmatterBlock` are in `@lydie/contract/files`; the rest in the main entry):
`planFolder({ workspaceId, documents, databases, attachments, attachmentsFolder?,
attachmentPath?, hasNote?, settings? })` (the last three for a workspace that is a folder already) → `{ entries,
keyOf(id), attachmentLink(documentId, link), databaseLink(link), meta(written?) }`. Entries are notes (`<key>.md`, `head` = frontmatter with `id:`; a
database's own note is `optional`), `.base` files, attachments (once per SHA-256) and empty database
folders; `meta()` gives `.lydie/workspace.json`, `ids.json`, `order.json` and `attachments.json`.
Rules are bridge-fs's "On-disk rules": file name = title (`fileNameFor`, `uniqueName`
case-insensitive, the attachments folder reserved at the top), relation and file values as
`[[path]]`, `order.json` only where the order is not by name, trash left out. Also
`frontmatterBlock(properties)` (the bytes of @lydie/markdown's `serialize` head; bridge-fs tests
it), `baseDefinitionOf`, `baseFileFor`, `compareNames`, `titleOf`. Hosted bodies can name a file
by id (`attachment:<id>`, the API's `…/attachments/<id>/…` URLs; `attachmentIdIn(ref)`):
`attachmentLink` gives what such a link becomes in the folder (the vault path in a wikilink or
embed, the path relative to the note in a Markdown link), and a wikilink or embed by bare file
name the page's own file's path when the bare name would mean another file (`attachmentForPage`).
Pages outside a folder embed a database
by id (`![[<id>.base]]`): `databaseLink` gives `<Name>.base` instead, unless another note has that
name (then the id stays, which Lydie still resolves). `sections: { list: [{ id, name }], of(id) }`
groups top-level documents into a folder per section, in list order, after the top-level
documents without one (the core: a folder per teamspace, "Private", "Shared with you"; a
workspace's one shared space has none, its pages are the top level); a section folder keeps its
name, has no note or id, and a vault opens it as a top-level page. Without sections the layout is the bridge's. `bridge-fs/src/export.test.ts`
checks that an export is byte for byte the folder the bridge wrote, and reopens as the same
workspace.

`workspace.export` (query, `POST /workspaces/{workspaceId}/export`, not an MCP tool, CLI
`lydie workspace export`): a zip of that folder; returns `{ url, filename, expiresAt }` (a signed
link on the core, a blob or file URL locally, null when a save dialog was cancelled).

## Patch inputs

Never build a patch schema with `.partial()` on a schema that has `.default()`s. In Zod 4 the
defaults stay, so every field the caller leaves out gets reset (LYD-249). Write the patch as its
own object of `.optional()` fields, as `ViewConfigPatch` does. A test checks that its keys match
`ViewConfig`'s.

Recent additions: `database.create` takes `teamspaceId` (hosted only). `doc.outgoingLinks`
(`list_outgoing_links`, `GET /documents/{id}/links`, `lydie doc links`) returns `OutgoingLink[]`:
each link as written, with `target` (the live document it resolves to, with its page icon
`target.icon`, the `icon` property or null) or null.

## MCP dispatch, schema rewrites

- `createMcpDispatcher(registry, { internalErrors? })` returns `{ tools, resolve, call }`. It is
  the tools/list and tools/call handling every Lydie MCP server shares: the registry's tools (only
  those can be called), `whoami`, and result and error envelopes. Unexpected errors are hidden by
  default; set `"expose"` when the server's user is its operator. Also exported: `mcpResult`,
  `mcpErrorResult`, `unknownKey`. Servers only supply `execute(op, input)` and the connection
  (`call(name, args, execute, connection)`: `{ workspaceId?, workspaces?, sessionId?, whoami?,
docUrl? }`). Don't copy this logic into a server.
- Document links (LYD-446): with `connection.docUrl(workspaceId, { id, title })`, the dispatcher
  adds `url` to every object in a result with a UUID `id` and a string `title` (`withDocUrls`;
  never inside a document's `properties`), in the object's own `workspaceId`, else the call's.
  Output schemas declare `url` on the same objects. Hosted passes it; locally there is no link.
- `attachment-types.ts`: which files can be attachments. `ATTACHMENT_CONTENT_TYPES` is the hosted
  core's allowlist (the core imports it), `contentTypeOfFile` types a file by its name when the
  browser does not, and `attachmentRefusal`/`describeSkippedFiles` say what an import skips and how.
- `attachmentForPage(candidates, documentId)` (`src/attachment-names.ts`): which of the
  attachments of one file name `![[name]]` on a page means: the page's own, else a workspace file,
  else another page's, in `candidates` order within each. File names are not unique, so every
  by-name lookup (embeds, publishing, exports) goes through it. `attachmentAt(candidates,
target, documentId)` first takes the one at the path the target names (keyed by
  `attachmentNameKey`); `relativeFileOf(href)` is the file a Markdown link or image names, or null.
- `webDocUrl(webUrl, workspace, { id, title })` (`src/web-url.ts`): a hosted document's link,
  `<webUrl>/w/<slug or id>/d/<title>-<id as 32 hex digits>`; `docUrlSegment(id, title)` is the
  `d/…` part, which @lydie/app's `appUrl` uses too. Build document links with these, never by hand.
- Strict inputs (LYD-289): an argument key the tool's JSON Schema has no place for fails with
  `invalid_input` and a hint naming where it belongs ("limit belongs under window"); records and
  discriminated unions are followed. A `workspaceId` outside `connection.workspaces` is `not_found`
  (LYD-287).
- `SchemaRewrite { databaseId, propertyId, reason: option | key | type | relation | uniqueId }`. `InverseStep.rewrite?`
  carries it in the journal only. Operation inputs never do, so no caller can claim a rewrite.

- Getting started (LYD-313, `src/getting-started.ts`): the page a new workspace starts with, as data.
  `gettingStarted({ mode: "browser" | "folder" | "hosted" | "try", mcpUrl?, today })` returns the
  page tree ("try": the site's in-memory try-out, which keeps nothing)
  (`StarterPage` / `StarterDatabase`, Lydie Markdown bodies); `gettingStartedId(workspaceId)` and
  `starterId(workspaceId, key)` derive its ids (so it is created once and can be found);
  `GETTING_STARTED_TITLE`. It lives here because the client, the desktop main process and the core
  all create it (with `createGettingStarted` in @lydie/runtime). Tone: short, plain, no "!".
  It leads with "Bring your notes in" (not in "try") and "Connect an AI assistant", then the
  basics. `gettingStartedInCloud(markdown, mcpUrl?)`: a browser workspace's page as it should
  read once moved to Lydie Cloud (the hand-off applies it): the "in this browser" note and the
  browser's assistant section give way to the hosted ones, wherever they are, if unedited.
- Workspace templates (LYD-502, `src/templates.ts`): a few pages, usually with a collection, added
  to a workspace in one step. Not a collection's row templates (below). The source of each is a
  folder in the folder format, `client/templates/<slug>/content/` (one top page, everything under
  it) plus `template.json` (`{ description }`); `scripts/templates.ts` reads it through the
  file bridge into `generated/templates.ts` (`TemplateBundle`: `TemplateSummary` + `rootId`,
  `pages` parents first, `databases` with `DefinitionInput`s) and `generated/template-catalog.ts`.
  Never hand-edit those: run `bun scripts/templates.ts` (`scripts/templates.test.ts`
  fails on drift). Main entry: `TEMPLATES` (summaries: slug, title, description, icon,
  pageCount), `TemplateSlug` (an enum of the slugs), `templateSummary(slug)`. The pages are only in
  `@lydie/contract/templates` (`templateBundle(slug)`, `TEMPLATE_BUNDLES`), so the main entry does
  not load them (`files.test.ts`). `template.install` (`install_template`, `POST
/workspaces/{workspaceId}/templates/{template}/install`, `lydie template install`; composite,
  undoable): `{ workspaceId, template, parentId (null: top level), teamspaceId? }` →
  `{ document (the top page), documents }`. It takes a slug, never content or a URL, so the core
  fetches nothing a caller names.
- `database.listTemplates` (not an MCP tool): a database's row templates, which views leave out.
  `config.defaultTemplateId` (one of them, set by `database.update`) is what the app's New starts from;
  `createRow` and the MCP tools do not apply it.
  `ChildEntry`/`TreeEntry` have optional `teamspaceId`/`privateOwnerId` (hosted space).

## Activity (LYD-304)

- `Activity` (`src/activity.ts`): one row of the workspace activity log. `{ id, workspaceId,
actor: Actor, sessionId | null, type: ActivityType, targetId | null (document, attachment or
database; null for a change to the workspace itself), targetTitle | null (an attachment's
filename), data: ActivityData, count, firstAt, lastAt }`. `ActivityData` is small and typed:
  `title`/`previousTitle` (rename), `parentId`/`previousParentId` (create, move; attachment.created:
  the document), `keys` (property changes), `change` (database.changed), `count` (delete/restore/
  purge; documents a publication run published). Never bodies, property values, operation inputs
  or secrets.
- `ActivityType` = the event types plus `WORKSPACE_ACTIVITY_TYPES` (`ACTIVITY_TYPES`,
  `isWorkspaceActivityType`): changes to the workspace itself that a hosted workspace records
  where they happen (members and invitations, teamspaces, sharing and share links, API tokens and
  connected apps, connections and publications, backups). They are not events: nothing emits
  them, so peers and webhooks never see them; keep the two lists separate. Their rows say what
  they are about in `data.subject` (`ActivitySubject { kind: user | invitation | workspace |
teamspace | token | app | connection | publication | shareLink, id, name | null }`, the name at
  the time) plus `teamspace`, `previousName`, `slug`, `role`/`previousRole`, `level`/
  `previousLevel`, `visibility`/`previousVisibility`, `restricted`, `service`, `scopes`,
  `frequency`, `failed`. `doc.moved` may carry `teamspace` (moved to another space; null: Private).
- `activity.list` (query, `docs:read`): input `{ workspaceId, limit (1..200, default 50), cursor?,
actors?: ActorRef[], types?: ActivityType[], targetId?, sessionId?, search? }`, output
  `{ items: Activity[], nextCursor: string | null }`, newest first by `lastAt`, then `id`. REST
  `POST /workspaces/{workspaceId}/activity/query` (POST because of the list filters: GET query
  parameters must be primitives), MCP `list_activity`, CLI `lydie activity list`.
- Rows are written and coalesced by @lydie/runtime (`activity.ts`), not by the API caller.

## Version history

- `doc.listVersions`, `doc.getVersion`, `doc.restoreVersion` (`operations/doc.ts`) and the
  `DocumentVersion` entity (`kind`: auto | before_write | restore | external; `authors` are actor
  refs; `label` is set by providers that have one, such as a git commit subject).
- They are the same in every mode. What keeps the versions is the runtime's `Versions` port: the
  hosted core (collab's snapshots), a folder (snapshots beside its database, or git). A version
  `id` is opaque and belongs to that provider.
- A backend without the port answers `internal` ("not supported by this backend").

## Favorites

- `Favorite { id, workspaceId, documentId, createdAt }` (`src/favorite.ts`): a document in the
  caller's own Favorites. Listed by `id` (version 7: the order added).
- `favorite.add` M (`{ documentId, id? }`; adding one again changes nothing; the document must
  be live), `favorite.remove` M (`{ documentId }` → `{ documentId, removed }`), `favorite.list`
  (`{ workspaceId }`, trashed documents included). REST `PUT`/`DELETE
/documents/{documentId}/favorite`, `GET /workspaces/{workspaceId}/favorites`; CLI `lydie
favorite add|rm|ls`; not MCP tools. No events, so nothing in the activity log.

## Threads (LYD-109, plan §3 "Threads")

Notes and comments beside a document, never in its body and never published.

- Entities (`src/thread.ts`): `Thread` (`kind`: note | comment | edit, `anchor`: `ThreadAnchor` or
  null for the page, `body`, `replies: ThreadReply[]`, `resolvedAt`/`resolvedBy`, `sessionId`),
  `ThreadKind`, `NewThreadKind` (note | comment: what `thread.create` takes), `ThreadBody`, and
  `sameAuthor(a, b)` (an agent and the person it acts for are one author).
- `edit`: left over from earlier versions, which marked each passage an agent wrote. Nothing creates
  one any more. `thread.list` returns them only with `kind: "edit"`, and `doc.get`'s `threads` never
  has them.
- Operations (`src/operations/thread.ts`): `thread.create` M, `reply` M, `edit` M, `setAnchor` M,
  `resolve` M, `delete` M, `restore` M, `list`. MCP tools: `create_thread`, `reply_to_thread`,
  `resolve_thread` (fetch_doc returns open threads); the rest are not tools. `id` in `edit`, `delete` and
  `restore` is a thread or a reply.
- An anchor is a quote plus the text before and after it, never a position (`src/quote.ts`:
  `findQuote(text, selector)`, `describeQuote(text, range)`, `QUOTE_CONTEXT`). Both work on the
  document's plain text. `thread.create` takes `quote`/`prefix`/`suffix` as a caller read them and
  the handler stores the passage as it stands; `exact: true` stores them as given (editors, and
  the logged input, so a replay does not look the quote up again).
- Events: `thread.created|replied|updated|resolved|deleted|restored`. `data.id` is always the
  thread, `data.documentId` its document, `data.messageId` the thread or reply that changed.
