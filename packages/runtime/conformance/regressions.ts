// What was once wrong, held to what is right. `must` is written by hand from what an operation is
// for and is checked when the recording is made, so that a recording never just says what the core
// happens to do.
import { mintedId } from "./recording.ts";
import type { Action, As, Row, Table } from "./recording.ts";
import { OTHER_USER } from "./seeds.ts";
import type { SeedIds } from "./seeds.ts";
import type { Script } from "./stories.ts";

export type Must = {
  error?: { code: string; message?: string };
  output?: unknown;
  // The end of the refusal's words.
  because?: string;
  // Rows after the step by table and id, as far as given; null: there is no such row.
  rows?: Partial<Record<Table, Record<string, Row | null>>>;
  // People see the workspace as it was after that step (-1: as it started).
  like?: number;
};
export type Checked = Action & { must?: Must };
export type Regression = Omit<Script, "steps"> & { about: string; steps: Checked[] };

const run = (operation: string, input: unknown, must?: Must, as?: As): Checked => ({
  do: "execute",
  operation,
  input,
  ...(as ? { as } : {}),
  ...(must ? { must } : {}),
});

const finds = (query: string, hits: readonly object[]): Checked => ({
  do: "execute",
  operation: "doc.search",
  input: { workspaceId: "ws1", query },
  excerpts: true,
  must: { output: { hits } },
});

const undo = (must?: Must): Checked => ({ do: "undo", ...(must ? { must } : {}) });
const redo = (must?: Must): Checked => ({ do: "redo", ...(must ? { must } : {}) });

// Someone else at the same workspace, with an undo of their own.
const theirs = (operation: string, input: unknown): Checked =>
  run(operation, input, {}, { actor: OTHER_USER, history: false });
// The folder a workspace is kept in, which puts in order what was just written.
const FOLDER = { type: "system", id: "file-bridge" } as const;
const tidied = (operation: string, input: unknown): Checked =>
  run(operation, input, {}, { actor: FOLDER, history: false, tidies: true });
const refused = (what: string, rows: NonNullable<Must["rows"]>): Must => ({
  error: { code: "conflict" },
  rows,
  because: `${what} was changed again since`,
});
const page = (n: number, title: string) =>
  run("doc.create", { workspaceId: "ws1", id: NEW(n), title });

// The nth id the core mints in a recording.
const MINTED = (n: number) => mintedId(n);
const NEW = (n: number) => `00000000-0000-7000-c000-${String(n).padStart(12, "0")}`;

export function regressions(s: SeedIds): Regression[] {
  return [
    {
      name: "purge: a page with an attachment, and the attachment with it",
      about: "A page in the trash is deleted for good together with the attachments it holds.",
      steps: [
        run("doc.delete", { id: s.atlas }),
        run(
          "doc.purge",
          { id: s.atlas },
          { rows: { documents: { [s.atlas]: null }, attachments: { [s.picture]: null } } },
        ),
        run("trash.empty", { workspaceId: "ws1" }),
      ],
    },
    {
      name: "database.query: every row, unless a view is asked for",
      about:
        "What the first view hides is there for who names no view, or gives one with other settings.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "Films", viewId: NEW(2) }),
        ...["Alien", "Brazil", "Cube"].map((title, i) =>
          run("database.createRow", { databaseId: NEW(1), id: NEW(3 + i), title }),
        ),
        run("database.updateView", {
          id: NEW(2),
          config: {
            filter: { type: "condition", propertyId: "Name", op: "eq", value: "Brazil" },
            limit: 1,
          },
        }),
        ...(
          [
            [{}, 3],
            [{ view: { type: "table" } }, 3],
            [{ view: { config: { sorts: [{ propertyId: "Name", direction: "desc" }] } } }, 3],
            [{ viewId: NEW(2) }, 1],
            [{ viewId: NEW(2), view: { config: { filter: null, limit: null } } }, 3],
          ] as const
        ).map(([asked, total]) =>
          run(
            "database.query",
            { databaseId: NEW(1), today: "2027-01-05", ...asked },
            { output: { total } },
          ),
        ),
      ],
    },
    {
      name: "relations: a text where the ids of pages go",
      about: "As a file can have it. It names no page, and no store is asked for one by it.",
      steps: [
        run("doc.setProperties", { id: s.write, set: { Client: "red" } }),
        run("database.query", { databaseId: s.db, today: "2027-01-05" }, { output: {} }),
        run("doc.setProperties", { id: s.write, set: { Client: [true, s.bolt] } }),
        run("database.query", { databaseId: s.db, today: "2027-01-05" }, { output: {} }),
      ],
    },
    {
      name: "workspaces: what is named by id is not taken from another one",
      about:
        "Someone in two workspaces: a collection of one cannot be aimed at the other, takes no page there as " +
        "its template, and shows and copies nothing of it, also where an id of it is already in a value.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "Here" }),
        run("database.createRow", { databaseId: NEW(1), id: NEW(2), title: "Row" }),
        run("database.create", { workspaceId: "ws2", id: NEW(3), title: "There" }),
        run("database.createRow", { databaseId: NEW(3), id: NEW(4), title: "Secret" }),
        run("doc.updateBody", { id: NEW(4), markdown: "Secret text\n" }),
        ...[false, true].map((twoWay) =>
          run(
            "database.addProperty",
            {
              databaseId: NEW(1),
              name: "There",
              type: "relation",
              config: { relation: { databaseId: NEW(3), twoWay } },
            },
            { error: { code: "not_found" } },
          ),
        ),
        run(
          "database.update",
          {
            id: NEW(1),
            automations: [
              {
                id: NEW(20),
                name: "Push",
                trigger: { type: "pageAdded" },
                actions: [{ type: "addPage", databaseId: NEW(3), title: "Pushed" }],
              },
            ],
          },
          { error: { code: "invalid_input" } },
        ),
        // Someone else in ws1 can have set it.
        run("database.update", { id: NEW(1), templateIds: [NEW(4)], defaultTemplateId: NEW(4) }),
        run("database.listTemplates", { databaseId: NEW(1) }, { output: { templates: [] } }),
        run(
          "database.createRow",
          { databaseId: NEW(1), title: "Copy", templateId: NEW(4) },
          { error: { code: "not_found" } },
        ),
        run("database.addProperty", {
          databaseId: NEW(1),
          id: NEW(5),
          name: "Rows",
          type: "relation",
          config: { relation: { databaseId: NEW(1) } },
        }),
        run("doc.setProperties", { id: NEW(2), set: { Rows: [NEW(4)] } }),
        run(
          "database.query",
          {
            databaseId: NEW(1),
            today: "2027-01-05",
            view: {
              config: {
                sorts: [{ propertyId: NEW(5) }],
                groupBy: { propertyId: NEW(5) },
                filter: { type: "condition", propertyId: NEW(5), op: "isEmpty" },
                summaries: { [NEW(5)]: "Filled" },
              },
            },
          },
          { output: { total: 1, summaries: { [NEW(5)]: 0 } } },
        ),
        run(
          "database.query",
          { databaseId: NEW(1), today: "2027-01-05" },
          { output: { total: 1 } },
        ),
        run("database.changePropertyType", { id: NEW(5), type: "text" }),
      ],
    },
    {
      name: "search: excerpts are the words a reader sees",
      about:
        "Links by what they are called, headings, marks, tables and code without their signs, and the " +
        "words inside all of them found. After an edit too.",
      steps: [
        ...[
          "## Contacts\n\nAsk [[Expenses.base#Kitchen renovation]] or **Ada**.\n",
          "| Item | Cost |\n| --- | --- |\n| Tap | 120 |\n",
          "Run `tiles(4)` with [the guide](https://example.com/hidden).\n\n```sh\norder sink\n```\n",
        ].map((markdown, i) =>
          run("doc.create", {
            workspaceId: "ws1",
            id: NEW(i + 1),
            title: `Page ${i + 1}`,
            markdown,
          }),
        ),
        ...(
          [
            ["renovation", 1, "Contacts\nAsk Expenses > Kitchen <mark>renovation</mark> or Ada."],
            ["tap", 2, "Item\nCost\n<mark>Tap</mark>\n120"],
            ["tiles", 3, "Run <mark>tiles</mark>(4) with the guide.\norder sink"],
            ["sink", 3, "Run tiles(4) with the guide.\norder <mark>sink</mark>"],
          ] as const
        ).map(([query, n, snippet]) => finds(query, [{ id: NEW(n), title: `Page ${n}`, snippet }])),
        finds("hidden", []),
        run("doc.updateBody", { id: NEW(2), markdown: "# Now *about* taps\n" }),
        run("doc.rename", { id: NEW(2), title: "Renamed" }),
        finds("about", [{ id: NEW(2), title: "Renamed", snippet: "Now <mark>about</mark> taps" }]),
      ],
    },
    {
      name: "order: pages made and moved without a position",
      about:
        "They go last among their siblings, and nothing is looked up for a neighbour nobody named.",
      steps: [
        run("doc.create", { workspaceId: "ws1", id: NEW(1), title: "Folder" }),
        ...[2, 3].map((n, i) =>
          run(
            "doc.create",
            { workspaceId: "ws1", id: NEW(n), parentId: NEW(1), title: `Page ${n}` },
            { rows: { documents: { [NEW(n)]: { sortKey: `a${i}` } } } },
          ),
        ),
        run("doc.create", { workspaceId: "ws1", id: NEW(4), title: "Elsewhere" }),
        run(
          "doc.move",
          { id: NEW(4), parentId: NEW(1) },
          { rows: { documents: { [NEW(4)]: { parentId: NEW(1), sortKey: "a2" } } } },
        ),
        run(
          "database.create",
          { workspaceId: "ws1", id: NEW(5), title: "Rows" },
          { rows: { databases: { [NEW(5)]: { deletedAt: null } } } },
        ),
        run(
          "database.createRow",
          { databaseId: NEW(5), id: NEW(6), title: "Row" },
          { rows: { documents: { [NEW(6)]: { parentId: NEW(5), sortKey: "a0" } } } },
        ),
      ],
    },
    {
      name: "summaries: a relation counts the pages its cell shows",
      about: "One that names only pages in the trash is empty, as filters and groups have it.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "People" }),
        run("database.create", { workspaceId: "ws1", id: NEW(2), title: "Jobs", viewId: NEW(3) }),
        run("database.addProperty", {
          databaseId: NEW(2),
          id: NEW(4),
          name: "Who",
          type: "relation",
          config: { relation: { databaseId: NEW(1) } },
        }),
        ...[5, 6].map((n) =>
          run("database.createRow", { databaseId: NEW(1), id: NEW(n), title: `Person ${n}` }),
        ),
        ...[[5], [6], [5, 6], []].map((who, i) =>
          run("database.createRow", {
            databaseId: NEW(2),
            id: NEW(10 + i),
            title: `Job ${i}`,
            values: { [NEW(4)]: who.map(NEW) },
          }),
        ),
        run("doc.delete", { id: NEW(6) }),
        // Left: 5, none, 5, none.
        ...(
          [
            ["Filled", 2],
            ["Empty", 2],
            ["Unique", 1],
            ["Count", 4],
          ] as const
        ).map(([name, value]) =>
          run(
            "database.query",
            {
              databaseId: NEW(2),
              today: "2027-01-05",
              view: { config: { summaries: { [NEW(4)]: name } } },
            },
            { output: { summaries: { [NEW(4)]: value } } },
          ),
        ),
      ],
    },
    {
      name: "unique ids: a key with a quote and a backslash",
      about:
        "A new row gets a number no other row has, whatever characters the property's key has.",
      steps: [
        run("database.updateProperty", { id: s.number, key: 'q"\\q' }),
        run(
          "database.createRow",
          { databaseId: s.db, id: NEW(1) },
          { rows: { documents: { [NEW(1)]: { properties: { 'q"\\q': 6 } } } } },
        ),
        run(
          "database.query",
          {
            databaseId: s.db,
            today: "2027-01-05",
            view: {
              config: { filter: { type: "condition", propertyId: s.number, op: "eq", value: 6 } },
            },
          },
          { output: { total: 1 } },
        ),
        run("doc.search", { workspaceId: "ws1", query: "TSK-6", limit: 50 }),
      ],
    },
    {
      name: "unique ids: rows with one number get their own",
      about:
        "The repair of what SQLite once did (src/repair-unique-ids.ts): of the rows with one " +
        "number the oldest keeps it and the others get the next free ones.",
      mode: "hosted",
      steps: [
        run("database.updateProperty", { id: s.number, key: 'q"q' }),
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.review, s.plain],
          set: { [s.number]: 1 },
        }),
        run(
          "database.setValues",
          {
            databaseId: s.db,
            exact: true,
            updates: [
              { rowId: s.review, set: { [s.number]: 6 }, unset: [] },
              { rowId: s.plain, set: { [s.number]: 7 }, unset: [] },
            ],
          },
          {
            rows: {
              documents: {
                [s.write]: { properties: { 'q"q': 1 } },
                [s.review]: { properties: { 'q"q': 6 } },
                [s.plain]: { properties: { 'q"q': 7 } },
              },
            },
          },
        ),
      ],
    },
    {
      name: "order: views and properties of which two have one sort key",
      about:
        "Something put between two that share a sort key goes there, as with pages: the second of " +
        "them gets a key of its own.",
      steps: [
        run("database.createView", {
          databaseId: s.clientsDb,
          id: NEW(1),
          name: "Second",
          type: "list",
          sortKey: "a0",
        }),
        run(
          "database.duplicateView",
          { id: s.clientsView, newId: NEW(2) },
          { rows: { views: { [NEW(2)]: { sortKey: "a1" }, [NEW(1)]: { sortKey: "a2" } } } },
        ),
        run("database.addProperty", {
          databaseId: s.clientsDb,
          id: NEW(3),
          name: "Same key",
          type: "text",
          sortKey: "a1",
        }),
        run(
          "database.moveProperty",
          { id: s.reverse, afterId: s.active },
          {
            rows: {
              properties: {
                [s.active]: { sortKey: "a1" },
                [s.reverse]: { sortKey: "a1G" },
                [NEW(3)]: { sortKey: "a1V" },
              },
            },
          },
        ),
        run(
          "database.moveProperty",
          { id: s.reverse, beforeId: s.active },
          { rows: { properties: { [s.reverse]: { sortKey: "a0V" } } } },
        ),
      ],
    },
    {
      name: "ids: a property or view of another database is not taken",
      about:
        "An id that another database's property or view has is refused, with a code of its own, and " +
        "nothing changes.",
      steps: [
        ...[
          { properties: [{ id: s.active, name: "Name", type: "title", key: "name" }], views: [] },
          {
            properties: [{ id: NEW(1), name: "Name", type: "title", key: "name" }],
            views: [{ id: s.board, name: "Board", type: "board", config: {} }],
          },
        ].map((parts, i) =>
          run(
            "database.setDefinition",
            { id: s.costs, definition: { config: {}, ...parts } },
            {
              error: {
                code: "invalid_input",
                message: `${i ? s.board : s.active} belongs to another database`,
              },
              like: -1,
            },
          ),
        ),
        run(
          "database.create",
          { workspaceId: "ws1", title: "Copy", titlePropertyId: s.title },
          { error: { code: "conflict" }, like: -1 },
        ),
        run(
          "database.create",
          { workspaceId: "ws1", title: "Copy", viewId: s.goneView },
          { error: { code: "conflict" }, like: -1 },
        ),
        run(
          "database.addProperty",
          {
            databaseId: s.db,
            name: "Pair",
            type: "relation",
            config: {
              relation: { databaseId: s.clientsDb, twoWay: true, reversePropertyId: s.active },
            },
          },
          { error: { code: "conflict" }, like: -1 },
        ),
      ],
    },
    {
      name: "links: caught by a rename, let go by its undo",
      about:
        "A page renamed to a title that links wait for gets those links. Undoing the rename gives " +
        "them back: they wait again, and links the page had before stay.",
      steps: [
        run(
          "doc.rename",
          { id: s.twinA, title: "Missing" },
          { rows: { documents: { [s.twinA]: { title: "Missing" } } } },
        ),
        run(
          "doc.outgoingLinks",
          { id: s.atlas },
          { output: { links: [{ targetRef: "Roadmap" }, { target: { id: s.twinA } }] } },
        ),
        undo({ like: -1 }),
        run(
          "doc.outgoingLinks",
          { id: s.atlas },
          { output: { links: [{ targetRef: "Roadmap" }, { targetRef: "Missing", target: null }] } },
        ),
        redo({ like: 0 }),
        undo({ like: -1 }),
        run("doc.rename", { id: s.twinB, title: "Missing" }),
        run(
          "doc.outgoingLinks",
          { id: s.atlas },
          { output: { links: [{ targetRef: "Roadmap" }, { target: { id: s.twinB } }] } },
        ),
      ],
    },
    {
      name: "links: kept through a rename, and through the undo of a later edit",
      about:
        "A link leads to the page it led to, also after the text was edited away and put back, " +
        "whatever that page is called by then.",
      steps: [
        run("doc.rename", { id: s.atlas, title: "Map" }),
        run("doc.updateBody", { id: s.notes, markdown: "plain" }),
        undo({ like: 0 }),
        run(
          "doc.outgoingLinks",
          { id: s.notes },
          { output: { links: [{ targetRef: "Atlas", target: { id: s.atlas } }] } },
        ),
        redo({ like: 1 }),
        run("doc.setProperties", { id: s.journal, unset: ["about"] }),
        undo({ like: 4 }),
        run("doc.delete", { id: s.atlas }),
        run("doc.updateBody", { id: s.journal, markdown: "Again [[Atlas#^goals]]." }),
        run("doc.restore", { id: s.atlas }),
        run(
          "doc.outgoingLinks",
          { id: s.journal },
          {
            output: {
              links: [
                { sourceProperty: null, target: { id: s.atlas } },
                { sourceProperty: "about", target: { id: s.atlas } },
              ],
            },
          },
        ),
      ],
    },
    {
      name: "links: written while their page was in the trash",
      about: "A link by title to a page in the trash works once the page is back.",
      steps: [
        run("doc.create", { workspaceId: "ws1", id: NEW(1), markdown: "[[Old plans]]" }),
        run(
          "doc.outgoingLinks",
          { id: NEW(1) },
          { output: { links: [{ targetRef: "Old plans", target: null }] } },
        ),
        run("doc.restore", { id: s.old }),
        run(
          "doc.outgoingLinks",
          { id: NEW(1) },
          { output: { links: [{ targetRef: "Old plans", target: { id: s.old } }] } },
        ),
      ],
    },
    {
      name: "links: of a relation follow its key",
      about: "A relation's links say the key its values are under now.",
      steps: [
        run("database.updateProperty", { id: s.reverse, key: "Jobs" }),
        run(
          "doc.outgoingLinks",
          { id: s.acme },
          { output: { links: [{ sourceProperty: "Jobs", target: { id: s.write } }] } },
        ),
        undo({ like: -1 }),
        redo({ like: 0 }),
      ],
    },
    {
      name: "links: of a relation last as long as it is one",
      about:
        "A value is a link while its property is a relation of the collection the page is in: not " +
        "for a page moved out, a deleted property or a collection made a page, and again once it " +
        "is back.",
      steps: [
        run("doc.move", { id: s.acme, parentId: null }),
        run("doc.outgoingLinks", { id: s.acme }, { output: { links: [] } }),
        undo({ like: -1 }),
        run("database.deleteProperty", { id: s.reverse }),
        run("doc.outgoingLinks", { id: s.acme }, { output: { links: [] } }),
        undo({ like: -1 }),
        run("database.delete", { id: s.clientsDb }),
        run("doc.outgoingLinks", { id: s.acme }, { output: { links: [] } }),
        undo({ like: -1 }),
        run(
          "doc.outgoingLinks",
          { id: s.acme },
          { output: { links: [{ sourceProperty: "Tasks", target: { id: s.write } }] } },
        ),
        run("doc.delete", { id: s.clientsDb }),
        run(
          "doc.restore",
          { id: s.acme },
          { rows: { documents: { [s.acme]: { parentId: null } } } },
        ),
        run("doc.outgoingLinks", { id: s.acme }, { output: { links: [] } }),
      ],
    },
    {
      name: "links: to a row deleted and restored in one step",
      about:
        "A relation names its page by id, in the trash as well, so that the link works once the page " +
        "is back.",
      steps: [
        run("database.writeRows", {
          databaseId: s.db,
          rows: [
            { id: s.write, delete: true },
            { id: s.plain, values: { Client: [s.acme] } },
          ],
        }),
        undo({ like: -1 }),
        run(
          "doc.outgoingLinks",
          { id: s.acme },
          { output: { links: [{ sourceProperty: "Tasks", target: { id: s.write } }] } },
        ),
        redo({ like: 0 }),
      ],
    },
    {
      name: "undo: a definition puts back every property as it was",
      about:
        "Undoing database.setDefinition brings back names, keys, types, settings and order exactly, " +
        "also of properties that no longer pass its checks and of those that were in the trash.",
      steps: [
        run("database.changePropertyType", { id: s.labels, type: "createdTime" }),
        run("database.changePropertyType", { id: s.status, type: "files" }),
        run("database.deleteProperty", { id: s.due }),
        run("database.setDefinition", {
          id: s.db,
          definition: {
            config: {},
            properties: [
              { id: s.due, name: "Deadline", type: "date", key: "When" },
              { id: s.title, name: "Name", type: "title", key: "name" },
            ],
            views: [],
          },
        }),
        undo({
          like: 2,
          rows: {
            properties: {
              [s.labels]: { key: "Labels", type: "createdTime" },
              [s.due]: { name: "Due", key: "Due" },
            },
          },
        }),
        redo({ like: 3 }),
        undo({ like: 2 }),
        undo({ like: 1 }),
      ],
    },
    {
      name: "undo: a collection built from a pasted table, then tidied by its folder",
      about:
        "The folder gives new pages an empty text and a title its files can have. That is nobody else's " +
        "change: the build is undone, done again and undone.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "Pasted" }),
        {
          do: "transaction",
          label: "Paste table",
          operations: [
            {
              operation: "database.changeSchema",
              input: { databaseId: NEW(1), add: [{ name: "Due", type: "date" }] },
            },
            {
              operation: "database.addProperty",
              input: { databaseId: NEW(1), id: NEW(11), name: "Points", type: "number" },
            },
            {
              operation: "database.addProperty",
              input: {
                databaseId: NEW(1),
                id: NEW(12),
                name: "Status",
                type: "select",
                config: { options: [{ name: "Todo" }] },
              },
            },
            {
              operation: "database.createRow",
              input: {
                databaseId: NEW(1),
                id: NEW(2),
                title: "Ada / Grace",
                values: { [NEW(11)]: 3, [NEW(12)]: "Todo" },
              },
            },
            {
              operation: "database.createRow",
              input: { databaseId: NEW(1), id: NEW(3), title: "Ken", values: { [NEW(11)]: 1 } },
            },
          ],
        },
        tidied("doc.updateBody", { id: NEW(2), markdown: "" }),
        tidied("doc.updateBody", { id: NEW(3), markdown: "" }),
        tidied("doc.rename", { id: NEW(2), title: "Ada Grace" }),
        undo({ like: 0 }),
        redo(),
        undo({ like: 0 }),
      ],
    },
    {
      name: "undo: a starter of two related collections, then tidied by its folder",
      about: "All of it goes in one step, whatever the folder added to its pages.",
      steps: [
        {
          do: "transaction",
          label: "New collection",
          operations: [
            {
              operation: "database.create",
              input: { workspaceId: "ws1", id: NEW(1), title: "Projects" },
            },
            {
              operation: "database.create",
              input: { workspaceId: "ws1", id: NEW(2), title: "Project tasks" },
            },
            {
              operation: "database.addProperty",
              input: {
                databaseId: NEW(2),
                id: NEW(3),
                name: "Project",
                type: "relation",
                reverseName: "Tasks",
                config: { relation: { databaseId: NEW(1), twoWay: true, limit: "one" } },
              },
            },
            {
              operation: "database.createRow",
              input: { databaseId: NEW(1), id: NEW(4), title: "Website" },
            },
            {
              operation: "database.createRow",
              input: {
                databaseId: NEW(2),
                id: NEW(5),
                title: "Draft",
                values: { [NEW(3)]: [NEW(4)] },
              },
            },
          ],
        },
        tidied("doc.updateBody", { id: NEW(4), markdown: "" }),
        tidied("doc.updateBody", { id: NEW(5), markdown: "" }),
        undo({ like: -1 }),
        redo(),
        undo({ like: -1 }),
      ],
    },
    {
      name: "undo: what another program wrote in a new page",
      about:
        "The folder brings in what was written outside the app. Undoing the page's creation would take " +
        "that away, and is refused.",
      steps: [
        page(1, "New"),
        tidied("doc.updateBody", { id: NEW(1), markdown: "" }),
        run(
          "doc.updateBody",
          { id: NEW(1), markdown: "Written elsewhere" },
          {},
          { actor: FOLDER, history: false },
        ),
        undo(refused("it", { documents: { [NEW(1)]: { deletedAt: null } } })),
      ],
    },
    {
      name: "undo: a title its folder could not keep",
      about: "The title the folder made of it is still the change that is undone.",
      steps: [
        run("doc.rename", { id: s.atlas, title: "This / that" }),
        tidied("doc.rename", { id: s.atlas, title: "This that" }),
        undo({ like: -1 }),
        run("doc.rename", { id: s.atlas, title: "One / two" }),
        tidied("doc.rename", { id: s.atlas, title: "One two" }),
        theirs("doc.rename", { id: s.atlas, title: "Theirs" }),
        undo(refused("the title", { documents: { [s.atlas]: { title: "Theirs" } } })),
      ],
    },
    {
      name: "undo: a title given away and back in one change, then tidied by its folder",
      about:
        "A rename to the title it has, in between, changes nothing about whose title it is: a later " +
        "one of someone else's is not undone.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "Projects" }),
        run("database.createRow", { databaseId: NEW(1), id: NEW(2), title: "This / that" }),
        ...[null, "Theirs"].flatMap((later) => [
          run("database.writeRows", {
            databaseId: NEW(1),
            rows: [
              { id: NEW(2), title: "red" },
              { id: NEW(2), title: "This / that" },
            ],
          }),
          run("doc.rename", { id: NEW(2), title: "This / that" }),
          tidied("doc.rename", { id: NEW(2), title: "This that" }),
          ...(later
            ? [
                theirs("doc.rename", { id: NEW(2), title: later }),
                undo(refused("the title", { documents: { [NEW(2)]: { title: later } } })),
              ]
            : [undo({ rows: { documents: { [NEW(2)]: { title: "This / that" } } } })]),
        ]),
      ],
    },
    {
      name: "undo: a capture of a type its inbox had no option for",
      about: "The page goes to the trash. The option stays, since others may use it by then.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "Inbox" }),
        run("database.addProperty", {
          databaseId: NEW(1),
          id: NEW(2),
          name: "Type",
          type: "select",
          config: { options: [{ id: NEW(3), name: "video", color: "red" }] },
        }),
        run("inbox.capture", {
          workspaceId: "ws1",
          markdown: "Read",
          title: "Clip",
          type: "article",
        }),
        undo(),
        redo({ like: 2 }),
      ],
    },
    {
      name: "relations: one page given to two rows at once, where it can have only one",
      about:
        "The last row has it, on both sides, also when it had it before. As when a value is filled down " +
        "a column.",
      steps: [
        run("database.create", { workspaceId: "ws1", id: NEW(1), title: "Projects" }),
        run("database.create", { workspaceId: "ws1", id: NEW(2), title: "Tasks" }),
        run("database.addProperty", {
          databaseId: NEW(1),
          id: NEW(3),
          name: "Tasks",
          type: "relation",
          reverseName: "Project",
          config: { relation: { databaseId: NEW(2), twoWay: true, reversePropertyId: NEW(7) } },
        }),
        run("database.updateProperty", {
          id: NEW(7),
          config: {
            relation: {
              databaseId: NEW(1),
              twoWay: true,
              reversePropertyId: NEW(3),
              limit: "one",
            },
          },
        }),
        run("database.createRow", { databaseId: NEW(1), id: NEW(4), title: "One" }),
        run("database.createRow", { databaseId: NEW(1), id: NEW(5), title: "Two" }),
        run("database.createRow", { databaseId: NEW(2), id: NEW(6), title: "Task" }),
        run("database.setValues", {
          databaseId: NEW(1),
          updates: [{ rowId: NEW(5), set: { [NEW(3)]: [NEW(6)] } }],
        }),
        run(
          "database.setValues",
          {
            databaseId: NEW(1),
            updates: [
              { rowId: NEW(4), set: { [NEW(3)]: [NEW(6)] } },
              { rowId: NEW(5), set: { [NEW(3)]: [NEW(6)] } },
            ],
          },
          {
            rows: {
              documents: {
                [NEW(4)]: { properties: {} },
                [NEW(5)]: { properties: { Tasks: [NEW(6)] } },
                [NEW(6)]: { properties: { Project: [NEW(5)] } },
              },
            },
          },
        ),
      ],
    },
    {
      name: "undo: a page taken out again before the one around it goes",
      about:
        "Someone else's page was put in a page just made, in one step. It leaves first, so it does not stand in " +
        "the way; one that stays does.",
      steps: [
        theirs("doc.create", { workspaceId: "ws1", id: NEW(1), title: "Theirs" }),
        theirs("doc.create", {
          workspaceId: "ws1",
          id: NEW(2),
          title: "Under it",
          parentId: NEW(1),
        }),
        {
          do: "transaction",
          label: "Gather",
          operations: [
            {
              operation: "doc.create",
              input: { workspaceId: "ws1", id: NEW(3), title: "Around" },
            },
            { operation: "doc.move", input: { id: NEW(1), parentId: NEW(3) } },
          ],
        },
        undo({ like: 1 }),
        redo(),
        theirs("doc.create", { workspaceId: "ws1", id: NEW(4), title: "Stays", parentId: NEW(3) }),
        undo(refused("it", { documents: { [NEW(3)]: { deletedAt: null } } })),
      ],
    },
    {
      name: "undo: an ID property that had to take another key",
      about:
        "The key it had is another property's, whose values are not the ones that are looked at.",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Status",
          type: "updatedBy",
        }),
        run("database.changePropertyType", { id: NEW(1), type: "uniqueId" }),
        undo({ like: 0 }),
        redo({ like: 1 }),
        undo({ like: 0 }),
      ],
    },
    {
      name: "undo: a comment whose passage someone else has edited",
      about:
        "The other one's editor keeps the comment on its passage. That is no writing in the comment, which " +
        "its author can still take back; a place given to it by hand is a value like any other.",
      steps: [
        run("thread.create", { documentId: s.atlas, id: NEW(1), body: "Really?" }),
        theirs("thread.setAnchor", {
          id: NEW(1),
          anchor: { quote: "edited", prefix: "", suffix: "" },
        }),
        undo({ like: -1 }),
        run("thread.create", { documentId: s.atlas, id: NEW(2), body: "And this?" }),
        run("thread.setAnchor", { id: NEW(2), anchor: { quote: "one", prefix: "", suffix: "" } }),
        theirs("thread.setAnchor", {
          id: NEW(2),
          anchor: { quote: "two", prefix: "", suffix: "" },
        }),
        undo(refused("it", { threads: { [NEW(2)]: { deletedAt: null } } })),
      ],
    },
    {
      name: "undo: a collection someone else saved again as it was",
      about:
        "A definition written without a change marks nothing as written, so what was done before can be " +
        "undone; one with a change marks what it changed.",
      steps: [
        run("database.create", {
          workspaceId: "ws1",
          id: NEW(1),
          title: "Plans",
          titlePropertyId: NEW(2),
          viewId: NEW(3),
        }),
        run("database.addProperty", { databaseId: NEW(1), id: NEW(4), name: "One", type: "text" }),
        run("database.addProperty", { databaseId: NEW(1), id: NEW(5), name: "Two", type: "text" }),
        run("database.deleteProperty", { id: NEW(4) }),
        run("database.addProperty", {
          databaseId: NEW(1),
          id: NEW(6),
          name: "Three",
          type: "text",
        }),
        theirs("database.setDefinition", {
          id: NEW(1),
          definition: {
            config: {},
            properties: [
              { id: NEW(2), name: "Name", type: "title", key: "name", config: {} },
              { id: NEW(5), name: "Two", type: "text", key: "Two", config: {} },
              { id: NEW(6), name: "Three", type: "text", key: "Three", config: {} },
            ],
            views: [{ id: NEW(3), name: "Table", type: "table", config: {} }],
          },
        }),
        undo({ rows: { properties: { [NEW(6)]: { updatedBy: "u1" } } } }),
        redo(),
        theirs("database.setDefinition", {
          id: NEW(1),
          definition: {
            config: {},
            properties: [
              { id: NEW(2), name: "Name", type: "title", key: "name", config: {} },
              { id: NEW(5), name: "Two", type: "text", key: "Two", config: {} },
              { id: NEW(6), name: "Theirs", type: "text", key: "Three", config: {} },
            ],
            views: [{ id: NEW(3), name: "Table", type: "table", config: {} }],
          },
        }),
        undo(refused("it", { properties: { [NEW(6)]: { name: "Theirs" } } })),
      ],
    },
    {
      name: "undo: settings with an automation that no longer fits",
      about:
        "An automation watches a property that has become a computed one. Changes to other settings " +
        "can still be undone, and the automation stays as it is.",
      steps: [
        run("database.update", {
          id: s.db,
          automations: [
            {
              id: NEW(1),
              name: "Rule",
              trigger: { type: "valueChanged", propertyId: s.due },
              actions: [{ type: "setValues", values: {} }],
            },
          ],
        }),
        run("database.changePropertyType", { id: s.due, type: "createdTime" }),
        run("database.update", { id: s.db, templateIds: [] }),
        undo({ like: 1 }),
        redo({ like: 2 }),
        undo({ like: 1 }),
        run("database.update", { id: s.db, automations: null }),
        undo({ like: 1 }),
      ],
    },
    {
      name: "undo: settings with an automation whose action no longer fits",
      about:
        "An automation sets a date on a property that has become a number. Taking the automations " +
        "away can still be undone: they come back as they were, without being checked again.",
      steps: [
        run("database.update", {
          id: s.db,
          automations: [
            {
              id: NEW(1),
              name: "Rule",
              trigger: { type: "pageAdded" },
              actions: [{ type: "setValues", values: { [s.due]: "2027-03-01" } }],
            },
          ],
        }),
        run("database.changePropertyType", { id: s.due, type: "number" }),
        run("database.update", { id: s.db, automations: null }),
        undo({ like: 1 }),
      ],
    },
    {
      name: "undo: a type change that gave the property another key",
      about: "Undoing it brings the type and the key back together.",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Client",
          type: "formula",
          config: { expression: "1" },
        }),
        run(
          "database.changePropertyType",
          { id: NEW(1), type: "url" },
          { rows: { properties: { [NEW(1)]: { key: "Client 2" } } } },
        ),
        undo({ like: 0, rows: { properties: { [NEW(1)]: { key: "Client", type: "formula" } } } }),
        redo({ like: 1 }),
      ],
    },
    {
      name: "redo: deleting the only option of a status",
      about: "A status property left without options stays without them.",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "State",
          type: "status",
          config: { options: [{ id: NEW(2), name: "blue", color: "blue" }] },
        }),
        run(
          "database.deleteOption",
          { propertyId: NEW(1), optionId: NEW(2) },
          { rows: { properties: { [NEW(1)]: { config: { options: [] } } } } },
        ),
        undo({ like: 0 }),
        redo({ like: 1, rows: { properties: { [NEW(1)]: { config: { options: [] } } } } }),
      ],
    },
    {
      name: "options: renamed to one an automation already sets",
      about: "The automation then names that option once, as pages do.",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Kinds",
          type: "multiSelect",
          config: { options: [{ id: NEW(2), name: "old" }] },
        }),
        run("database.update", {
          id: s.db,
          automations: [
            {
              id: NEW(3),
              name: "Rule",
              trigger: { type: "pageAdded" },
              actions: [{ type: "setValues", values: { [NEW(1)]: ["new", "old", "other"] } }],
            },
          ],
        }),
        run(
          "database.updateOption",
          { propertyId: NEW(1), optionId: NEW(2), name: "new" },
          {
            rows: {
              databases: {
                [s.db]: {
                  config: {
                    automations: [{ actions: [{ values: { [NEW(1)]: ["new", "other"] } }] }],
                  },
                },
              },
            },
          },
        ),
        undo({ like: 1 }),
        redo({ like: 2 }),
      ],
    },
    {
      name: "undo: values of a relation to a collection that is a page again",
      about: "Undoing a change to them works, on both sides, and so does doing it again.",
      steps: [
        run("database.delete", { id: s.clientsDb }),
        run("database.createRow", {
          databaseId: s.db,
          id: NEW(1),
          values: { [s.client]: [s.acme] },
        }),
        undo({
          like: 0,
          rows: { documents: { [s.acme]: { properties: { Active: true, Tasks: [s.write] } } } },
        }),
        redo({ like: 1 }),
        run("database.deleteProperty", { id: s.reverse }),
        undo({ like: 1 }),
      ],
    },
    {
      name: "undo: what was changed on a collection in the trash",
      about:
        "What can be changed while a page is in the trash can be undone there: a collection made a " +
        "page, its options, and a favorite.",
      steps: [
        run("doc.delete", { id: s.db }),
        run("database.delete", { id: s.db }),
        undo({ rows: { databases: { [s.db]: { deletedAt: null } } } }),
        run("database.moveOption", { propertyId: s.labels, optionId: s.red, index: 1 }),
        undo({
          rows: {
            properties: { [s.labels]: { config: { options: [{ id: s.red }, { id: s.blue }] } } },
          },
        }),
        run("doc.delete", { id: s.journal }),
        run("favorite.remove", { documentId: s.journal }),
        undo({}),
        run("doc.restore", { id: s.journal }),
        run("doc.restore", { id: s.db }, { like: -1 }),
      ],
    },
    {
      name: "undo: a unique id made another type, and its numbers",
      about:
        "Every row has the number it had: none is numbered anew, and a row without one stays " +
        "without. `convert: false` leaves values as they are for every type.",
      steps: [
        run("doc.setProperties", { id: s.plain, unset: ["ID"] }),
        run("database.changePropertyType", { id: s.number, type: "updatedBy" }),
        undo({
          like: 0,
          rows: {
            documents: {
              [s.write]: { properties: { ID: 1 } },
              [s.plain]: { properties: { ID: null } },
              [s.template]: { properties: { ID: 5 } },
            },
          },
        }),
        redo({ like: 1 }),
        undo({ like: 0 }),
        run("database.changePropertyType", { id: s.number, type: "text" }),
        undo({ like: 0 }),
        run("database.changePropertyType", { id: s.estimate, type: "uniqueId" }),
        undo({ like: 0 }),
        redo({ like: 7 }),
      ],
    },
    {
      name: "undo: a value that was null",
      about: "It is null again, and not a property that is not there.",
      steps: [
        run("doc.setProperties", { id: s.plain, set: { Labels: null, Client: null } }),
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.plain],
          set: { [s.labels]: ["red"], [s.client]: [s.acme] },
        }),
        undo({ like: 0 }),
        redo({ like: 1 }),
        undo({ like: 0 }),
      ],
    },
    {
      name: "undo: a page restored without its parent goes back under it",
      about:
        "A page whose parent is in the trash is restored to the top level. Undone, it is in the " +
        "trash where it was, and comes back with its parent.",
      steps: [
        run("doc.delete", { id: s.clientsDb }),
        run(
          "doc.restore",
          { id: s.acme },
          { rows: { documents: { [s.acme]: { parentId: null, deletedAt: null } } } },
        ),
        undo({ like: 0, rows: { documents: { [s.acme]: { parentId: s.clientsDb } } } }),
        redo({ like: 1 }),
        undo({ like: 0 }),
        run("doc.restore", { id: s.clientsDb }, { like: -1 }),
      ],
    },
    {
      name: "trash: a page goes back only from where restoring it put it",
      about:
        "`backUnder` is refused for a page that is under another one by now, for a parent that is not in " +
        "the trash, and for one below the page itself.",
      steps: [
        run("doc.move", { id: s.atlas, parentId: null }),
        run("doc.delete", { id: s.notes }),
        ...(
          [
            [s.twinA, s.journal, "conflict"],
            [s.atlas, s.notes, "invalid_input"],
            [s.write, s.notes, "conflict"],
          ] as const
        ).map(([id, parentId, code]) =>
          run(
            "doc.delete",
            { id, backUnder: parentId, backAt: "a0", backTogether: true },
            { error: { code }, like: 1 },
          ),
        ),
      ],
    },
    {
      name: "relations: a two-way one aimed at another collection",
      about:
        "It gets its other side in the new collection. The property that was its other side stays, " +
        "one-way. Undo brings the old pair back and leaves nothing behind.",
      steps: [
        run(
          "database.updateProperty",
          {
            id: s.reverse,
            config: {
              relation: { databaseId: s.costs, twoWay: true, reversePropertyId: s.client },
            },
          },
          {
            rows: {
              properties: {
                [s.reverse]: {
                  config: { relation: { databaseId: s.costs, reversePropertyId: MINTED(4) } },
                },
                [MINTED(4)]: {
                  databaseId: s.costs,
                  name: "Clients",
                  config: {
                    relation: {
                      databaseId: s.clientsDb,
                      twoWay: true,
                      reversePropertyId: s.reverse,
                    },
                  },
                },
                [s.client]: { config: { relation: { twoWay: false, reversePropertyId: null } } },
              },
            },
          },
        ),
        undo({ like: -1 }),
        redo({ like: 0 }),
        run("database.updateProperty", {
          id: s.reverse,
          config: { relation: { databaseId: s.clientsDb } },
        }),
        undo({ like: 0 }),
      ],
    },
    {
      name: "values: one property set and unset in one call",
      about: "It is unset, on both ends of a relation, and gets no new option.",
      steps: [
        run(
          "database.setValues",
          {
            databaseId: s.clientsDb,
            rowIds: [s.acme],
            set: { [s.reverse]: [s.plain] },
            unset: [s.reverse],
          },
          {
            rows: {
              documents: {
                [s.acme]: { properties: { Tasks: null } },
                [s.write]: { properties: { Client: null } },
                [s.plain]: { properties: { Client: null } },
              },
            },
          },
        ),
        undo({ like: -1 }),
        run(
          "database.setValues",
          {
            databaseId: s.db,
            rowIds: [s.write],
            set: { [s.labels]: ["brand new"] },
            unset: [s.labels],
          },
          {
            rows: {
              documents: { [s.write]: { properties: { Labels: null } } },
              properties: { [s.labels]: { config: { options: [{}, {}] } } },
            },
          },
        ),
      ],
    },
    {
      name: "filters: a checkbox is never empty",
      about: "One that nobody has touched is off, as the app shows it, and not without a value.",
      steps: (
        [
          ["isEmpty", undefined, 0],
          ["isNotEmpty", undefined, 2],
          ["eq", false, 1],
          ["eq", true, 1],
        ] as const
      ).map(([op, value, total]) =>
        run(
          "database.query",
          {
            databaseId: s.clientsDb,
            today: "2027-01-05",
            view: {
              config: { filter: { type: "condition", propertyId: s.active, op, value } },
            },
          },
          { output: { total } },
        ),
      ),
    },
    {
      name: "filters: a number that contains digits",
      about: "A number is looked through as it is written.",
      steps: [
        run("database.setValues", {
          databaseId: s.db,
          updates: [
            { rowId: s.write, set: { [s.estimate]: 13.5 } },
            { rowId: s.plain, set: { [s.estimate]: 1e21 } },
          ],
        }),
        ...(
          [
            ["contains", 3, 1],
            ["contains", "3.5", 1],
            ["contains", "e+21", 1],
            ["startsWith", 1, 2],
            ["endsWith", 5, 1],
            ["notContains", 3, 2],
          ] as const
        ).map(([op, value, total]) =>
          run(
            "database.query",
            {
              databaseId: s.db,
              today: "2027-01-05",
              view: {
                config: { filter: { type: "condition", propertyId: s.estimate, op, value } },
              },
            },
            { output: { total } },
          ),
        ),
      ],
    },
    {
      name: "groups: of numbers however large, and of what is not a date",
      about:
        "A group of a number is called what the number is written as. A value that is no date is in " +
        "the group without one.",
      steps: [
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.plain],
          set: { [s.estimate]: 1e21 },
        }),
        run(
          "database.query",
          {
            databaseId: s.db,
            today: "2027-01-05",
            view: { config: { groupBy: { propertyId: s.estimate } } },
          },
          { output: { groups: [{ key: "3" }, { key: "1e+21" }, { key: null }] } },
        ),
        run("database.changePropertyType", { id: s.active, type: "date", convert: false }),
        run(
          "database.query",
          {
            databaseId: s.clientsDb,
            today: "2027-01-05",
            view: { config: { groupBy: { propertyId: s.active } } },
          },
          { output: { groups: [{ key: null, count: 2 }] } },
        ),
        run("database.changePropertyType", { id: s.labels, type: "date", convert: false }),
        run("doc.setProperties", { id: s.plain, set: { Labels: "2027-02-31" } }),
        ...["day", "week", "month", "year"].map((dateBucket) =>
          run(
            "database.query",
            {
              databaseId: s.db,
              today: "2027-01-05",
              view: { config: { groupBy: { propertyId: s.labels, dateBucket } } },
            },
            { output: { groups: [{ key: null }] } },
          ),
        ),
      ],
    },
    {
      name: "clock: an export and a filter say the runtime's day",
      about:
        "The export is named after the day of the Clock port, and a query without `today` filters by it.",
      steps: [
        run(
          "workspace.export",
          { workspaceId: "ws1" },
          { output: { filename: "Studio 2027-01-05.zip" } },
        ),
        { do: "wait", ms: 27 * 86_400_000 },
        run(
          "database.query",
          {
            databaseId: s.db,
            view: {
              config: {
                filter: {
                  type: "condition",
                  propertyId: s.due,
                  op: "eq",
                  value: { relative: "today" },
                },
              },
            },
          },
          { output: { total: 1 } },
        ),
      ],
    },
    {
      name: "undo: someone else has changed the same since",
      about:
        "An undo puts back a value only over the one its own change left. Where someone else wrote " +
        "another since, it is refused, says so, and their value stays.",
      steps: [
        run("doc.rename", { id: s.roadmap, title: "Mine" }),
        theirs("doc.rename", { id: s.roadmap, title: "Theirs" }),
        undo(refused("the title", { documents: { [s.roadmap]: { title: "Theirs" } } })),
        run("doc.move", { id: s.roadmap, parentId: null }),
        theirs("doc.move", { id: s.roadmap, parentId: s.journal }),
        undo(refused("its place", { documents: { [s.roadmap]: { parentId: s.journal } } })),
        run("doc.setProperties", { id: s.roadmap, set: { icon: "🗺️", cover: "a.png" } }),
        theirs("doc.setProperties", { id: s.roadmap, set: { cover: "b.png" } }),
        undo(
          refused("a value", { documents: { [s.roadmap]: { properties: { cover: "b.png" } } } }),
        ),
        run("doc.updateBody", { id: s.roadmap, markdown: "Mine" }),
        theirs("doc.updateBody", { id: s.roadmap, markdown: "Mine and theirs" }),
        undo(refused("the text", { bodies: { [s.roadmap]: { markdown: "Mine and theirs" } } })),
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.write, s.plain],
          set: { [s.estimate]: 5 },
        }),
        theirs("database.setValues", {
          databaseId: s.db,
          rowIds: [s.plain],
          set: { [s.estimate]: 6 },
        }),
        undo(refused("a value", { documents: { [s.plain]: { properties: { Estimate: 6 } } } })),
      ],
    },
    {
      name: "undo: someone else has changed something else since",
      about:
        "An undo takes back what its own change did and leaves the rest: other properties of the page, " +
        "other settings of the view and of the collection.",
      steps: [
        run("doc.setProperties", { id: s.roadmap, set: { icon: "🗺️" } }),
        theirs("doc.setProperties", { id: s.roadmap, set: { cover: "b.png" } }),
        undo({
          rows: { documents: { [s.roadmap]: { properties: { icon: null, cover: "b.png" } } } },
        }),
        run("database.updateView", {
          id: s.table,
          config: { sorts: [{ propertyId: s.estimate, direction: "asc" }] },
        }),
        theirs("database.updateView", { id: s.table, config: { limit: 5 } }),
        undo({
          rows: { views: { [s.table]: { config: { limit: 5, sorts: [{ direction: "desc" }] } } } },
        }),
        run("database.update", { id: s.db, templateIds: [] }),
        theirs("database.update", {
          id: s.db,
          filter: { type: "condition", propertyId: s.estimate, op: "isNotEmpty" },
        }),
        undo({
          rows: {
            databases: {
              [s.db]: { config: { templateIds: [s.template], filter: { op: "isNotEmpty" } } },
            },
          },
        }),
      ],
    },
    {
      name: "undo: making and trashing, where someone else has written since",
      about:
        "Undo does not take away a page someone else has written in since, nor bring back one that " +
        "someone else trashed. What others wrote before does not stand in its way.",
      steps: [
        page(1, "Mine"),
        theirs("thread.create", { documentId: NEW(1), id: NEW(2), body: "A question" }),
        undo(refused("it", { documents: { [NEW(1)]: { deletedAt: null } } })),
        page(3, "Mine too"),
        theirs("doc.create", { workspaceId: "ws1", id: NEW(4), parentId: NEW(3), title: "Below" }),
        undo(refused("it", { documents: { [NEW(4)]: { deletedAt: null } } })),
        run("doc.delete", { id: s.roadmap }),
        theirs("doc.restore", { id: s.roadmap }),
        theirs("doc.delete", { id: s.roadmap }),
        undo({ error: { code: "conflict" } }),
        run("doc.delete", { id: s.atlas }),
        undo({ like: 9 }),
        redo({ like: 10 }),
        undo({ like: 9 }),
      ],
    },
    {
      name: "order: a page put between two with one sort key, and back",
      about:
        "The second of the two gets a key of its own, which is nobody's edit of it. An undo puts the " +
        "page back, and the two stay in their order.",
      steps: [
        run(
          "doc.move",
          { id: s.roadmap, parentId: null, afterId: s.twinA, beforeId: s.twinB },
          {
            rows: {
              documents: {
                [s.roadmap]: { parentId: null, sortKey: "b00G" },
                [s.twinA]: { sortKey: "b00" },
                [s.twinB]: {
                  sortKey: "b00V",
                  updatedBy: "u1",
                  updatedAt: "2027-01-01T08:07:00.000Z",
                },
              },
            },
          },
        ),
        undo({ like: -1 }),
        redo({ like: 0 }),
      ],
    },
    {
      name: "undo: a move of a page that has since made room for someone else's",
      about:
        "Their page is put between two that share a sort key with mine, which gives mine another key " +
        "and is no edit of it: my undo takes it back to its own parent, and theirs stays.",
      steps: [
        run("doc.move", { id: s.roadmap, parentId: null, sortKey: "b00" }),
        page(1, "Theirs"),
        theirs("doc.move", { id: NEW(1), parentId: null, beforeId: s.twinB }),
        undo(refused("it", { documents: { [NEW(1)]: { sortKey: "b00G", deletedAt: null } } })),
        undo({
          rows: {
            documents: {
              [s.roadmap]: { parentId: s.projects, sortKey: "a1" },
              [NEW(1)]: { parentId: null, sortKey: "b00G" },
            },
          },
        }),
      ],
    },
    {
      name: "undo: two of my renames with someone else's between them",
      about: "The later one goes back to their title, and the earlier one is refused.",
      steps: [
        run("doc.rename", { id: s.roadmap, title: "Mine" }),
        theirs("doc.rename", { id: s.roadmap, title: "Theirs" }),
        run("doc.rename", { id: s.roadmap, title: "Mine again" }),
        undo({ rows: { documents: { [s.roadmap]: { title: "Theirs" } } } }),
        undo(refused("the title", { documents: { [s.roadmap]: { title: "Theirs" } } })),
      ],
    },
    {
      name: "versions: not inside a transaction",
      about:
        "The version history may be in the database a transaction holds, so what reads it is refused " +
        "there at once, with nothing changed.",
      steps: [
        run("doc.updateBody", { id: s.notes, markdown: "Now" }),
        {
          do: "transaction",
          label: "Together",
          operations: [
            { operation: "doc.updateBody", input: { id: s.notes, markdown: "Later" } },
            {
              operation: "doc.restoreVersion",
              input: { id: s.notes, versionId: "00000000-0000-7000-9000-000000000005" },
            },
          ],
          must: {
            error: {
              code: "invalid_input",
              message: "doc.restoreVersion cannot run inside a transaction",
            },
            like: 0,
          },
        },
      ],
    },
  ];
}
