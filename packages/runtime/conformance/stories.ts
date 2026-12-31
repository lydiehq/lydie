// Recordings of several steps, where what an operation does depends on what came before it.
import { ownedId } from "@lydie/contract";

import type { Action, As, Call } from "./recording.ts";
import { AGENT, OTHER_USER, OTHER_WS, WS } from "./seeds.ts";
import type { SeedIds } from "./seeds.ts";

export type Script = {
  name: string;
  about?: string;
  mode?: "local" | "hosted";
  seed?: null;
  steps: Action[];
};

const MINUTE = 60_000;
const NEW = (n: number) => `00000000-0000-7000-c000-${String(n).padStart(12, "0")}`;

const run = (operation: string, input: unknown, as?: As): Action => ({
  do: "execute",
  operation,
  input,
  ...(as ? { as } : {}),
});
const undo: Action = { do: "undo" };
const redo: Action = { do: "redo" };
const wait = (ms: number): Action => ({ do: "wait", ms });
const page = (n: number, title: string, more: object = {}) =>
  run("doc.create", { workspaceId: WS, id: NEW(n), title, ...more });
const tree = run("doc.listTree", { workspaceId: WS, includeDeleted: true });
const call = (operation: string, input: unknown): Call => ({ operation, input });

export function stories(s: SeedIds): Script[] {
  const agent: As = { actor: AGENT, session: "mcp-1", stack: "agent" };
  const setStatus = (rowId: string, value: string | null, as?: As) =>
    run(
      "database.setValues",
      { databaseId: s.db, rowIds: [rowId], set: { [s.status]: value } },
      as,
    );
  const automation = (n: number, name: string, trigger: object, actions: object[]) => ({
    id: NEW(900 + n),
    name,
    trigger,
    actions,
  });

  const filtered = (propertyId: string, op: string, value?: unknown) =>
    run("database.query", {
      databaseId: s.db,
      today: "2027-01-05",
      view: {
        config: {
          filter: { type: "condition", propertyId, op, ...(value === undefined ? {} : { value }) },
        },
      },
    });

  const tasks = { plugin: "tasks", key: "tasks" };
  const tasksDb = ownedId(WS, "u1", tasks, "database");
  const tasksDue = ownedId(WS, "u1", tasks, "role:due");
  const ensureInput = {
    workspaceId: WS,
    owner: tasks,
    plan: { title: "Tasks", properties: [{ role: "due", name: "Due", type: "date" }] },
  };
  const ensureTasks = run("database.ensureOwned", ensureInput);
  const ensureAs = (as: As) => run("database.ensureOwned", ensureInput, as);

  return [
    {
      name: "owned: a plugin's collection is made once, keeps what the plugin reads, and is let go",
      steps: [
        ensureTasks,
        ensureTasks,
        run("database.deleteProperty", { id: tasksDue }),
        run("database.changePropertyType", { id: tasksDue, type: "text" }),
        run("database.delete", { id: tasksDb }),
        run("doc.delete", { id: tasksDb }),
        ensureTasks,
        run("doc.restore", { id: tasksDb }),
        run("database.setOwner", { id: tasksDb, owner: null }),
        run("database.deleteProperty", { id: tasksDue }),
        ensureTasks,
      ],
    },
    {
      name: "owned: each person has a collection of their own, also through an agent",
      steps: [
        ensureTasks,
        ensureAs({ actor: OTHER_USER }),
        ensureAs({ actor: OTHER_USER }),
        ensureAs(agent),
        ensureAs({ actor: { type: "system", id: "file-bridge" }, history: false }),
      ],
    },
    {
      name: "order: two with one sort key come by id, whichever was made first",
      steps: [
        page(9, "Made first", { parentId: s.notes, sortKey: "a5" }),
        page(1, "Made second", { parentId: s.notes, sortKey: "a5" }),
        run("doc.listChildren", { workspaceId: WS, parentId: s.notes }),
      ],
    },
    {
      name: "links: a title is waited for in its own workspace only",
      steps: [
        run("doc.create", {
          workspaceId: OTHER_WS,
          id: NEW(1),
          title: "Waiting",
          markdown: "[[Later]]",
        }),
        page(2, "Later"),
        run("doc.outgoingLinks", { id: NEW(1) }),
        run("doc.create", { workspaceId: OTHER_WS, id: NEW(3), title: "Later" }),
        run("doc.outgoingLinks", { id: NEW(1) }),
      ],
    },
    {
      name: "blocks: of two with one ^id the first counts",
      steps: [
        page(1, "Blocks", { markdown: "One ^same\n\nTwo ^other\n\nThree ^same\n" }),
        page(2, "Linking", { markdown: "[[Blocks#^same]]" }),
        run("doc.blockBacklinks", { id: NEW(1), blockId: "same" }),
      ],
    },
    {
      name: "bodies: when a save marks the page as edited",
      steps: [
        run("doc.updateBody", { id: s.roadmap, markdown: "One" }),
        run("doc.updateBody", { id: s.roadmap, markdown: "Two" }),
        wait(58_000),
        run("doc.updateBody", { id: s.roadmap, markdown: "Three, 60 seconds later" }),
        run("doc.updateBody", { id: s.roadmap, markdown: "Four" }, agent),
      ],
    },
    {
      name: "versions: ten minutes from where a round of edits began",
      steps: [
        ...["One", "Two", "Three", "Four"].flatMap((markdown) => [
          run("doc.updateBody", { id: s.roadmap, markdown }),
          wait(4 * MINUTE),
        ]),
        run("doc.listVersions", { id: s.roadmap }),
      ],
    },
    {
      name: "purge: takes the threads and favorites of the pages below",
      steps: [
        page(1, "Below", { parentId: s.notes }),
        run("thread.create", { documentId: NEW(1), id: NEW(2), body: "About it" }),
        run("favorite.add", { documentId: NEW(1) }),
        run("doc.delete", { id: s.notes }),
        run("doc.purge", { id: s.notes }),
      ],
    },
    {
      name: "relations: made two-way where one end holds one page",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Buyer",
          type: "relation",
          config: { relation: { databaseId: s.clientsDb } },
        }),
        run("database.addProperty", {
          databaseId: s.clientsDb,
          id: NEW(2),
          name: "Order",
          type: "relation",
          config: { relation: { databaseId: s.db, limit: "one" } },
        }),
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.write, s.review, s.plain],
          set: { [NEW(1)]: [s.acme, s.bolt] },
        }),
        run("database.setValues", {
          databaseId: s.clientsDb,
          rowIds: [s.bolt],
          set: { [NEW(2)]: [s.review] },
        }),
        run("database.updateProperty", {
          id: NEW(1),
          config: {
            relation: { databaseId: s.clientsDb, twoWay: true, reversePropertyId: NEW(2) },
          },
        }),
        undo,
        redo,
      ],
    },
    {
      name: "options: renamed in a view's filter and groups, and back",
      steps: [
        run("database.updateView", {
          id: s.table,
          config: {
            filter: { type: "condition", propertyId: s.labels, op: "contains", value: "red" },
          },
        }),
        run("database.updateOption", { propertyId: s.labels, optionId: s.red, name: "crimson" }),
        undo,
        redo,
      ],
    },
    {
      name: "filters: every comparison of numbers, days, words and lists",
      steps: [
        ...["eq", "neq", "lt", "lte", "gt", "gte"].flatMap((op) => [
          filtered(s.estimate, op, 3),
          filtered(s.due, op, "2027-02-01"),
        ]),
        filtered(s.estimate, "between", [1, 3]),
        filtered(s.due, "between", ["2027-01-01", "2027-02-01"]),
        filtered(s.due, "lt", { relative: "today", amount: 1, unit: "month" }),
        ...["eq", "neq", "contains", "notContains", "startsWith", "endsWith"].map((op) =>
          filtered(s.title, op, "Write"),
        ),
        filtered(s.status, "in", ["Done", "In progress"]),
        filtered(s.status, "notIn", ["Done"]),
        filtered(s.labels, "contains", "red"),
        filtered(s.labels, "notContains", "blue"),
        filtered(s.client, "contains", s.acme),
        ...[s.estimate, s.due, s.status, s.labels, s.client].flatMap((id) => [
          filtered(id, "isEmpty"),
          filtered(id, "isNotEmpty"),
        ]),
      ],
    },
    {
      name: "order: pages put between two others again and again, then one moved past them",
      seed: null,
      steps: [
        page(1, "First"),
        page(2, "Last"),
        ...Array.from({ length: 8 }, (_, i) => page(10 + i, `Nr ${i}`, { afterId: NEW(1) })),
        page(30, "Second", { afterId: NEW(1), beforeId: NEW(17) }),
        run("doc.move", { id: NEW(2), parentId: null, beforeId: NEW(1) }),
        tree,
      ],
    },
    {
      name: "order: siblings with one sort key, and a page put before, after and between them",
      steps: [
        page(1, "After", { afterId: s.twinA }),
        page(2, "Before", { beforeId: s.twinB }),
        page(3, "Between", { afterId: s.twinA, beforeId: s.twinB }),
        run("doc.move", { id: s.twinB, parentId: null, afterId: s.twinA }),
        run("doc.move", { id: s.twinA, parentId: null, beforeId: s.twinA }),
        tree,
      ],
    },
    {
      name: "trash: a subtree deleted in two goes comes back in two",
      steps: [
        run("doc.delete", { id: s.notes }),
        wait(MINUTE),
        run("doc.delete", { id: s.projects }),
        run("trash.list", { workspaceId: WS }),
        run("doc.restore", { id: s.projects }),
        run("doc.restore", { id: s.notes }),
        undo,
        undo,
        undo,
        undo,
        tree,
      ],
    },
    {
      name: "trash: a page whose parent is in the trash, then gone, comes back at the top",
      steps: [
        run("doc.restore", { id: s.oldChild }),
        run("doc.move", { id: s.oldChild, parentId: s.journal }),
        run("doc.delete", { id: s.oldChild }),
        run("doc.delete", { id: s.journal }),
        run("doc.purge", { id: s.journal }),
        run("doc.restore", { id: s.oldChild }),
        run("trash.empty", { workspaceId: WS }),
        undo,
      ],
    },
    {
      name: "trash: links to a page while it is in the trash, restored, and purged",
      steps: [
        run("doc.delete", { id: s.atlas }),
        run("doc.backlinks", { id: s.atlas }),
        run("doc.outgoingLinks", { id: s.journal }),
        run("doc.unresolvedLinks", { workspaceId: WS }),
        page(1, "Atlas"),
        run("doc.updateBody", { id: s.twinA, markdown: "[[Atlas]]" }),
        run("doc.restore", { id: s.atlas }),
        run("doc.backlinks", { id: s.atlas }),
        run("doc.delete", { id: s.atlas }),
        run("doc.purge", { id: s.atlas }),
        run("doc.unresolvedLinks", { workspaceId: WS }),
      ],
    },
    {
      name: "links: they follow a rename, and a title given up finds its next page",
      steps: [
        run("doc.rename", { id: s.atlas, title: "Missing" }),
        run("doc.outgoingLinks", { id: s.atlas }),
        run("doc.backlinks", { id: s.atlas }),
        page(1, "atlas"),
        run("doc.updateBody", { id: s.journal, markdown: "[[Atlas]] and [[missing]]" }),
        undo,
        redo,
        run("doc.delete", { id: NEW(1) }),
        run("doc.updateBody", { id: s.journal, markdown: "[[Atlas]] once more" }),
      ],
    },
    {
      name: "links: the nearest of several pages with one title, by path and by id",
      steps: [
        page(1, "Notes", { parentId: s.roadmap }),
        page(2, "Notes"),
        page(3, "Asks", {
          parentId: s.roadmap,
          markdown: `[[Notes]] [[Atlas/Notes]] [[Roadmap/Notes#Part|there]] [[${s.notes}]] [up](../Atlas.md) ![[notes.md]]`,
        }),
        run("doc.outgoingLinks", { id: NEW(3) }),
        run("doc.move", { id: NEW(3), parentId: null }),
        run("doc.updateBody", {
          id: NEW(3),
          markdown: "[[Notes]] [[Atlas/Notes]] [up](../Atlas.md) and `[[Not]]` [[Ünïcode]]",
        }),
        page(4, "ünïcode"),
        run("doc.outgoingLinks", { id: NEW(3) }),
        run("doc.search", { workspaceId: WS, query: "unicode" }),
      ],
    },
    {
      name: "bodies: saves of one author within a minute, a pause, another author, a version restored",
      steps: [
        run("doc.updateBody", { id: s.roadmap, markdown: "one" }, { history: false }),
        run("doc.updateBody", { id: s.roadmap, markdown: "one two" }, { history: false }),
        wait(2 * MINUTE),
        run("doc.updateBody", { id: s.roadmap, markdown: "one two three" }),
        run("doc.updateBody", { id: s.roadmap, markdown: "by the agent" }, agent),
        wait(20 * MINUTE),
        run("doc.updateBody", { id: s.roadmap, markdown: "after a pause" }),
        run("doc.listVersions", { id: s.roadmap }),
        undo,
        run("doc.listVersions", { id: s.roadmap }),
      ],
    },
    {
      name: "undo: letters of a title are one step, and a new change ends what could be redone",
      steps: [
        ...["J", "Jo", "Jou"].map((title) =>
          run("doc.rename", { id: s.journal, title }, { coalesce: "title" }),
        ),
        undo,
        redo,
        undo,
        run("doc.rename", { id: s.journal, title: "Diary" }),
        redo,
        undo,
        undo,
      ],
    },
    {
      name: "undo: what an undo would change is gone",
      steps: [
        run("doc.rename", { id: s.journal, title: "Diary" }),
        run("doc.delete", { id: s.journal }, { history: false }),
        run("doc.purge", { id: s.journal }, { history: false }),
        undo,
        undo,
      ],
    },
    {
      name: "undo: windows have their own steps, and an agent's are not the person's",
      steps: [
        run("doc.rename", { id: s.journal, title: "In a window" }, { stack: "window" }),
        run("doc.rename", { id: s.roadmap, title: "By the agent" }, agent),
        undo,
        { do: "undo", stack: "window" },
        { do: "redo", stack: "window" },
        { do: "undo", stack: "agent" },
      ],
    },
    {
      name: "transaction: several operations are one step, and one that fails takes all back",
      mode: "hosted",
      steps: [
        {
          do: "transaction",
          label: "New project",
          operations: [
            call("doc.create", { workspaceId: WS, id: NEW(1), title: "Project" }),
            call("doc.create", { workspaceId: WS, title: "Plan", parentId: NEW(1) }),
            call("doc.listChildren", { workspaceId: WS, parentId: NEW(1) }),
          ],
        },
        undo,
        redo,
        {
          do: "transaction",
          label: "Fails",
          operations: [
            call("doc.create", { workspaceId: WS, title: "Left out" }),
            call("doc.rename", { id: s.old, title: "x" }),
          ],
        },
      ],
    },
    {
      name: "session: an agent's changes listed and taken back but for what others changed since",
      steps: [
        run("doc.create", { workspaceId: WS, id: NEW(1), title: "Draft", markdown: "v1" }, agent),
        run("doc.rename", { id: s.roadmap, title: "Road" }, agent),
        run("doc.setProperties", { id: s.atlas, set: { owner: "agent" } }, agent),
        run("doc.updateBody", { id: s.twinA, markdown: "agent" }, agent),
        run("attachment.purge", { id: s.goneFile }, agent),
        run("doc.updateBody", { id: s.twinA, markdown: "person" }),
        run("doc.create", { workspaceId: WS, title: "Under it", parentId: NEW(1) }),
        run("history.listSessions", { workspaceId: WS }),
        run("history.listBySession", { sessionId: "mcp-1" }),
        run("history.undoSession", { sessionId: "mcp-1" }),
        undo,
        redo,
        run("history.undoSession", { sessionId: "mcp-1" }),
      ],
    },
    {
      name: "session: a step that can no longer be undone is left, and the others go",
      steps: [
        run("doc.move", { id: s.twinA, parentId: s.journal }, agent),
        run("doc.move", { id: s.twinA, parentId: null }, agent),
        run("doc.rename", { id: s.roadmap, title: "Road" }, agent),
        run("doc.delete", { id: s.journal }),
        run("history.undoSession", { sessionId: "mcp-1" }),
      ],
    },
    {
      name: "activity: repeated changes are one line, until a pause or another person",
      steps: [
        run("doc.setProperties", { id: s.atlas, set: { a: 1 } }),
        run("doc.setProperties", { id: s.atlas, set: { b: 2 } }),
        run("doc.setProperties", { id: s.atlas, set: { b: 3 } }, { actor: OTHER_USER }),
        wait(11 * MINUTE),
        run("doc.setProperties", { id: s.atlas, set: { c: 1 } }),
        run("doc.rename", { id: s.atlas, title: "Quiet" }, { activity: false }),
        run("activity.list", { workspaceId: WS, limit: 2 }),
      ],
    },
    {
      name: "threads: an agent may edit its person's words, someone else may not",
      steps: [
        run("thread.edit", { id: s.note, body: "By the agent" }, agent),
        run("thread.edit", { id: s.note, body: "By another" }, { actor: OTHER_USER }),
        run("doc.delete", { id: s.atlas }),
        run("thread.reply", { threadId: s.note, body: "Too late" }),
        run("doc.purge", { id: s.atlas }),
        run("thread.list", { documentId: s.journal }),
      ],
    },
    {
      name: "favorites: one taken back keeps its place, and a purged page is none",
      steps: [
        run("favorite.remove", { documentId: s.atlas }),
        run("favorite.add", { documentId: s.roadmap }),
        undo,
        undo,
        run("favorite.list", { workspaceId: WS }),
        run("doc.delete", { id: s.journal }),
        run("favorite.list", { workspaceId: WS }),
        run("doc.purge", { id: s.journal }),
        run("favorite.list", { workspaceId: WS }),
      ],
    },
    {
      name: "attachments: bytes two rows share are let go with the second",
      steps: [
        run("attachment.delete", { id: s.loose }),
        run("attachment.purge", { id: s.loose }),
        run("doc.delete", { id: s.projects }),
        run("doc.purge", { id: s.projects }),
        run("attachment.list", { workspaceId: WS, includeDeleted: true }),
      ],
    },
    {
      name: "relations: both sides agree through one-to-one, deletion, restoring and a purge",
      steps: [
        run("database.setValues", {
          databaseId: s.db,
          updates: [
            { rowId: s.review, set: { [s.client]: [s.acme, s.bolt] } },
            { rowId: s.plain, set: { [s.client]: [s.acme] } },
          ],
        }),
        run("database.updateProperty", {
          id: s.client,
          config: { relation: { databaseId: s.clientsDb, twoWay: true, limit: "one" } },
        }),
        undo,
        run("database.deleteProperty", { id: s.reverse }),
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.write],
          set: { [s.client]: [s.bolt] },
        }),
        run("database.restoreProperty", { id: s.reverse }),
        run("doc.delete", { id: s.acme }),
        run("database.query", { databaseId: s.db, viewId: s.board, today: "2027-01-05" }),
        run("doc.purge", { id: s.acme }),
        run("database.query", { databaseId: s.db, viewId: s.board, today: "2027-01-05" }),
      ],
    },
    {
      name: "relations: a one-way one is not paired with a property that is no relation back",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Partner",
          type: "relation",
          config: { relation: { databaseId: s.clientsDb } },
        }),
        ...[s.active, s.reverse].map((reversePropertyId) =>
          run("database.updateProperty", {
            id: NEW(1),
            config: {
              relation: { databaseId: s.clientsDb, twoWay: true, reversePropertyId },
            },
          }),
        ),
      ],
    },
    {
      name: "properties: a deleted one whose key was taken since, and two of one name",
      steps: [
        run("database.deleteProperty", { id: s.due }),
        run("database.addProperty", { databaseId: s.db, name: "Due", type: "text" }),
        run("database.restoreProperty", { id: s.due }),
        run("database.renameProperty", { id: s.estimate, name: "Due" }),
        run("database.writeRows", {
          databaseId: s.db,
          rows: [{ title: "x", values: { due: "y" } }],
        }),
        run("database.changeSchema", { databaseId: s.db, remove: ["Due"] }),
      ],
    },
    {
      name: "properties: a rollup of itself, and an automation over a relation to no collection",
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Part of",
          type: "relation",
          config: { relation: { databaseId: s.db } },
        }),
        run("database.updateProperty", {
          id: s.rollup,
          config: {
            rollup: {
              relationPropertyId: NEW(1),
              targetPropertyId: s.rollup,
              function: "count",
            },
          },
        }),
        run("database.delete", { id: s.clientsDb }),
        run("database.update", {
          id: s.db,
          automations: [
            automation(1, "Lost", { type: "pageAdded" }, [
              { type: "setValues", on: { relationPropertyId: "Client" }, values: { Active: true } },
            ]),
          ],
        }),
      ],
    },
    {
      name: "views: a row is not moved between groups of what is worked out",
      steps: [
        run("database.updateView", {
          id: s.board,
          config: { groupBy: { propertyId: "Double" } },
        }),
        run("database.moveRow", { rowId: s.write, viewId: s.board, group: "6" }),
      ],
    },
    {
      name: "options: one renamed and deleted in rows in the trash too, and undone",
      steps: [
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.goneRow],
          set: { [s.labels]: ["red"] },
          exact: true,
        }),
        run("database.updateOption", { propertyId: s.labels, optionId: s.red, name: "crimson" }),
        run("database.deleteOption", { propertyId: s.labels, optionId: s.red }),
        undo,
        undo,
      ],
    },
    {
      name: "unique ids: the next number counts rows in the trash, and one typed moves it on",
      mode: "hosted",
      steps: [
        run("database.deleteRows", { databaseId: s.db, rowIds: [s.template, s.plain] }),
        run("database.createRow", { databaseId: s.db, title: "Next" }),
        run("database.createRow", { databaseId: s.db, values: { [s.number]: 41 } }),
        run("database.duplicateRows", { databaseId: s.db, rowIds: [s.write] }),
        run("doc.move", { id: s.twinA, parentId: s.db }),
        run("doc.search", { workspaceId: WS, query: "tsk-41" }),
      ],
    },
    {
      name: "automations: one sets off another, none runs twice, and one undo takes all back",
      mode: "hosted",
      steps: [
        run("database.update", {
          id: s.db,
          automations: [
            automation(
              1,
              "Done has a day",
              { type: "valueChanged", propertyId: "Status", to: { op: "eq", value: "Done" } },
              [
                {
                  type: "setValues",
                  values: { Due: { today: true, amount: 1, unit: "week" }, Estimate: { add: 1 } },
                },
              ],
            ),
            automation(2, "A day labels", { type: "valueChanged", propertyId: "Due" }, [
              { type: "setValues", values: { Labels: ["dated"], Status: "Done" } },
              { type: "addPage", databaseId: s.clientsDb, title: "For {Name}", linkBack: "Tasks" },
            ]),
            automation(3, "New pages wait", { type: "pageAdded" }, [
              { type: "setValues", values: { Status: "Not started" } },
            ]),
          ],
        }),
        setStatus(s.write, "Done"),
        undo,
        redo,
        run("database.createRow", { databaseId: s.db, title: "New" }),
        setStatus(s.plain, "Done", { actor: { type: "system", id: "file-bridge" } }),
        run(
          "database.setValues",
          { databaseId: s.db, rowIds: [s.review], set: { [s.due]: "2027-05-01" } },
          { replay: true },
        ),
        run("database.pressButton", { propertyId: s.finish, rowId: s.plain }),
        undo,
      ],
    },
    {
      name: "automations: an action that no longer fits refuses the change that set it off",
      steps: [
        run("database.update", {
          id: s.db,
          automations: [
            automation(1, "Adds a client", { type: "pageAdded" }, [
              { type: "addPage", databaseId: s.clientsDb, title: "x" },
            ]),
          ],
        }),
        run("doc.delete", { id: s.clientsDb }),
        run("database.createRow", { databaseId: s.db, title: "Refused" }),
      ],
    },
    {
      name: "a database made a page and back, deleted, restored and purged with its rows",
      steps: [
        run("database.delete", { id: s.db }),
        run("doc.setProperties", { id: s.write, set: { Estimate: "free text now" } }),
        run("database.restore", { id: s.db }),
        run("doc.delete", { id: s.db }),
        run("database.get", { id: s.db }),
        run("database.restore", { id: s.db }),
        run("doc.restore", { id: s.db }),
        run("doc.delete", { id: s.db }),
        run("doc.purge", { id: s.db }),
        run("database.list", { workspaceId: WS }),
      ],
    },
    {
      name: "uploads: a hosted workspace queues each change once, with what it decided",
      mode: "hosted",
      steps: [
        page(1, "Queued", { markdown: "[[Atlas]]" }),
        run("doc.updateBody", { id: NEW(1), edits: [{ type: "append", newStr: "more" }] }),
        undo,
        run("doc.rename", { id: s.old, title: "refused" }),
        run("doc.create", { workspaceId: WS, title: "Agent's" }, agent),
        run("inbox.capture", { workspaceId: WS, markdown: "x", title: "Titled" }),
        run("doc.create", { workspaceId: WS, title: "Clipped" }, { scopes: ["inbox:write"] }),
        run("inbox.capture", { workspaceId: WS, markdown: "clip" }, { scopes: ["inbox:write"] }),
      ],
    },
    {
      name: "a change made by the file bridge: a page written, renamed and removed by another program",
      about:
        "What the bridge runs for a folder's changes, as its own actor and off the undo stack. Reading the folder itself is the bridge's.",
      steps: [
        ...(
          [
            [
              "doc.create",
              { workspaceId: WS, id: NEW(1), title: "From a file", markdown: "[[Atlas]]" },
            ],
            ["doc.updateBody", { id: NEW(1), markdown: "[[Journal]] now" }],
            ["doc.setProperties", { id: NEW(1), set: { tags: ["map"] } }],
            ["doc.rename", { id: NEW(1), title: "Renamed on disk" }],
            ["doc.move", { id: NEW(1), parentId: s.projects }],
            ["doc.delete", { id: NEW(1) }],
          ] as const
        ).map(([operation, input]) =>
          run(operation, input, { actor: { type: "system", id: "file-bridge" }, history: false }),
        ),
        undo,
      ],
    },
    {
      name: "an unknown operation, and a query where a change is asked for",
      steps: [
        run("doc.fly", {}),
        { do: "transaction", label: "Reads", operations: [call("doc.get", { id: s.atlas })] },
      ],
    },
  ];
}
