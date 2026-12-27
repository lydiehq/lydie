import type { SeedIds } from "./seeds.ts";
// What the fuzzer found that is not as it should be, each as small as it gets. The recordings
// (recordings/found/) hold what the core does today; fixing one changes its recording.
import type { Script } from "./stories.ts";

// `signature`: how the fuzzer names it (fuzz/compare.ts), so that it reports only what is new.
export type Finding = Script & { about: string; signature?: RegExp };

const NEW = (n: number) => `00000000-0000-7000-c000-${String(n).padStart(12, "0")}`;
const run = (operation: string, input: unknown) => ({ do: "execute", operation, input }) as const;
const undo = { do: "undo" } as const;
const redo = { do: "redo" } as const;

export function findings(s: SeedIds): Finding[] {
  return [
    {
      name: "purge-of-a-page-with-an-attachment",
      about:
        "A page in the trash that holds an attachment can not be deleted for good: doc.purge emits " +
        "attachment.purged, which its definition does not declare, and fails. trash.empty works.",
      signature: /^broken (doc\.purge|transaction) internal/,
      steps: [
        run("doc.delete", { id: s.atlas }),
        run("doc.purge", { id: s.atlas }),
        run("trash.empty", { workspaceId: "ws1" }),
      ],
    },
    {
      name: "placing-between-two-with-one-sort-key",
      about:
        "Two views or properties can get one sort key on two devices. Placing something right after " +
        "the first of them fails with an error of the key generator. Pages allow for it.",
      signature:
        /^broken (database\.(\w*View|\w*Property|changeViews|changeSchema|setDefinition)|transaction) thrown/,
      steps: [
        run("database.createView", {
          databaseId: s.clientsDb,
          id: NEW(1),
          name: "Second",
          type: "list",
          sortKey: "a0",
        }),
        run("database.duplicateView", { id: s.clientsView, newId: NEW(2) }),
        run("database.addProperty", {
          databaseId: s.clientsDb,
          id: NEW(3),
          name: "Same key",
          type: "text",
          sortKey: "a1",
        }),
        run("database.moveProperty", { id: s.reverse, afterId: s.active }),
      ],
    },
    {
      name: "definition-takes-another-databases-property",
      signature: /^broken database\.setDefinition /,
      about:
        "database.setDefinition with a property id of another database is meant to be refused " +
        "(`belongs to another database`), but the check only sees this database's rows: the store " +
        "fails on the duplicate id with an error of its own.",
      steps: [
        run("database.setDefinition", {
          id: s.sheet,
          definition: {
            config: { rows: "records" },
            properties: [{ id: s.active, name: "Name", type: "title", key: "name" }],
            views: [],
          },
        }),
      ],
    },
    {
      name: "undo-of-a-type-change-numbers-rows-anew",
      about:
        "Undoing the change of a uniqueId property to another type gives its rows new numbers " +
        "where one was missing, instead of the ones they had.",
      signature: /^(undo|redo) (database\.\w+|transaction) \.documents\.id\.properties\.ID/,
      steps: [
        run("doc.move", { id: s.plain, parentId: null }),
        run("database.changePropertyType", { id: s.number, type: "updatedBy" }),
        undo,
        run("doc.get", { id: s.template, includeBody: false }),
      ],
    },
    {
      name: "undo-refused-while-a-related-collection-is-gone",
      about:
        "A row is made with a relation to a collection that was turned back into a page. Undoing " +
        "that is refused and the step is lost, because it writes the other side's property.",
      signature:
        /^undo (database\.(createRow|setValues|writeRows|duplicateRows|updateProperty|deleteProperty|changeSchema|setDefinition|moveRow|pressButton)|doc\.\w+|transaction) refused/,
      steps: [
        run("database.delete", { id: s.clientsDb }),
        run("database.createRow", {
          databaseId: s.db,
          id: NEW(1),
          values: { [s.client]: [s.acme] },
        }),
        undo,
      ],
    },
    {
      name: "undo-refused-for-a-database-in-the-trash",
      about:
        "database.delete takes a database whose page is in the trash, but its undo " +
        "(database.restore) wants the page live. The same goes for its options and for favorite.remove.",
      signature:
        /^undo (database\.(delete|\w+Option|renameProperty|moveProperty|\w+View)|favorite\.remove) refused/,
      steps: [
        run("doc.delete", { id: s.clientsDb }),
        run("database.delete", { id: s.clientsDb }),
        undo,
      ],
    },
    {
      name: "undo-of-a-definition-changes-a-key",
      about:
        "A property changed to createdTime keeps its key; undoing a later database.setDefinition " +
        "gives it the key of its type.",
      signature: /^(undo|redo) \S+ \.properties\.id\.key/,
      steps: [
        run("database.changePropertyType", { id: s.labels, type: "createdTime" }),
        run("database.setDefinition", {
          id: s.db,
          definition: {
            config: {},
            properties: [{ id: s.title, name: "Name", type: "title", key: "name" }],
            views: [],
          },
        }),
        undo,
        run("database.get", { id: s.db }),
      ],
    },
    {
      name: "undo-of-a-definition-changes-a-button",
      about:
        "A button sets a property that later becomes a list. Undoing a database.setDefinition that " +
        "took the button away brings it back with that value written as a list.",
      signature: /^(undo|redo) \S+ \.properties\.id\.config\.button/,
      steps: [
        run("database.changePropertyType", { id: s.status, type: "files" }),
        run("database.setDefinition", {
          id: s.db,
          definition: {
            config: {},
            properties: [{ id: s.title, name: "Name", type: "title", key: "name" }],
            views: [],
          },
        }),
        undo,
      ],
    },
    {
      name: "undo-of-a-definition-keeps-a-name",
      about:
        "A deleted property comes back under another name with a database.setDefinition. Undoing " +
        "that and then the deletion leaves it with the new name.",
      signature: /^(undo|redo) \S+ \.properties\.id\.name/,
      steps: [
        run("database.deleteProperty", { id: s.due }),
        run("database.setDefinition", {
          id: s.db,
          definition: {
            config: {},
            properties: [
              { id: s.title, name: "Name", type: "title", key: "name" },
              { id: s.due, name: "Deadline", type: "date", key: "Due" },
            ],
            views: [],
          },
        }),
        undo,
        undo,
      ],
    },
    {
      name: "redo-of-an-option-renamed-to-one-an-automation-has",
      about:
        "An automation sets two options, and one is renamed to the other's name: it then names that " +
        "one twice. Doing it again after an undo names it once.",
      signature: /^redo \S+ \.databases\.id\.config\.automations/,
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
        run("database.updateOption", { propertyId: NEW(1), optionId: NEW(2), name: "new" }),
        undo,
        redo,
      ],
    },
    {
      name: "undo-forgets-a-property-set-to-null",
      about:
        "A property that is null becomes one that is not there once a change to it is undone " +
        "(or done again, for a relation).",
      signature: /^(undo|redo) \S+ \.documents\.id\.properties\.\S+ null/,
      steps: [
        run("doc.setProperties", { id: s.plain, set: { Labels: null } }),
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.plain],
          set: { [s.labels]: ["red"] },
        }),
        undo,
      ],
    },
    {
      name: "links-made-by-a-rename-stay-after-its-undo",
      about:
        "Renaming a page to a title that links wait for points them at it. Undoing the rename " +
        "leaves them there: [[Missing]] goes on leading to a page called Twin.",
      signature: /^(undo|redo) \S+ \.links/,
      steps: [
        run("doc.rename", { id: s.twinA, title: "Missing" }),
        undo,
        run("doc.outgoingLinks", { id: s.atlas }),
      ],
    },
    {
      name: "links-kept-through-a-rename-are-lost-by-an-undo",
      about:
        "A link keeps its page through a rename. Undoing a later edit of the text finds its page " +
        "by title again, so the link leads nowhere (or to another page of that title).",
      steps: [
        run("doc.rename", { id: s.atlas, title: "Map" }),
        run("doc.updateBody", { id: s.notes, markdown: "plain" }),
        undo,
        run("doc.outgoingLinks", { id: s.notes }),
      ],
    },
    {
      name: "links-of-a-relation-keep-its-old-key",
      about:
        "Renaming a relation's key moves the rows' values but not their links' `sourceProperty`, " +
        "which stays the old key until each row is next written.",
      steps: [
        run("database.updateProperty", { id: s.reverse, key: "Jobs" }),
        run("doc.outgoingLinks", { id: s.acme }),
      ],
    },
    {
      name: "links-of-a-relation-stay-with-a-row-moved-out",
      about:
        "A row moved out of its database has no relations any more, but its links stay until its " +
        "text is next saved. Undoing that save does not bring them back.",
      steps: [
        run("doc.move", { id: s.acme, parentId: null }),
        run("doc.outgoingLinks", { id: s.acme }),
        run("doc.updateBody", { id: s.acme, markdown: "plain" }),
        run("doc.outgoingLinks", { id: s.acme }),
        undo,
        redo,
      ],
    },
    {
      name: "links-to-a-row-deleted-and-restored-in-one-step",
      about:
        "One database.writeRows deletes a row and writes a value to a page linked to it. After " +
        "its undo the row and the value are back, and the link leads nowhere.",
      steps: [
        run("database.writeRows", {
          databaseId: s.db,
          rows: [
            { id: s.write, delete: true },
            { id: s.plain, values: { Client: [s.acme] } },
          ],
        }),
        undo,
        run("doc.outgoingLinks", { id: s.acme }),
        run("doc.get", { id: s.acme, includeBody: false }),
      ],
    },
    {
      name: "a-relation-set-and-unset-in-one-call",
      about:
        "database.setValues with one relation in both `set` and `unset` clears the row's own value " +
        "and still writes the other page's side of it.",
      signature:
        /^(undo|redo) \S+ \.documents\.id\.properties\.(Tasks|Client|Sub-items|Parent item)$/,
      steps: [
        run("database.setValues", {
          databaseId: s.clientsDb,
          rowIds: [s.acme],
          set: { [s.reverse]: [s.plain] },
          unset: [s.reverse],
        }),
        run("doc.get", { id: s.plain, includeBody: false }),
        run("doc.get", { id: s.acme, includeBody: false }),
      ],
    },
    {
      name: "redo-of-deleting-the-last-status-option",
      about:
        "Deleting a status property's only option leaves none; doing it again after an undo brings " +
        "the three default options instead.",
      signature: /^redo (database\.\w+|transaction) \.properties\.id\.config\.options/,
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "State",
          type: "status",
          config: { options: [{ id: NEW(2), name: "blue", color: "blue" }] },
        }),
        run("database.deleteOption", { propertyId: NEW(1), optionId: NEW(2) }),
        undo,
        redo,
      ],
    },
    {
      name: "undo-of-aiming-a-relation-elsewhere-adds-a-property",
      about:
        "A two-way relation aimed at another collection gets no reverse property there. Undoing " +
        "the next change of its aim makes one, which was never there before.",
      signature: /^(undo|redo) \S+ \.properties\.id\.config\.relation/,
      steps: [
        run("database.updateProperty", {
          id: s.reverse,
          config: { relation: { databaseId: s.sheet, twoWay: true } },
        }),
        run("database.updateProperty", {
          id: s.reverse,
          config: { relation: { databaseId: s.clientsDb } },
        }),
        undo,
      ],
    },
    {
      name: "undo-refused-over-an-automation-that-no-longer-fits",
      about:
        "An automation watches a property that later becomes a computed type. Any change to the " +
        "database's settings can then not be undone: putting the old settings back checks them anew.",
      signature: /^(undo|redo) database\.update refused/,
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
        run("database.update", { id: s.db, filter: null }),
        run("database.update", { id: s.db, templateIds: [] }),
        undo,
      ],
    },
    {
      name: "undo-refused-over-the-order-of-key-and-type",
      about:
        "A formula may share its key with another property. Changing its type gives it a key of " +
        "its own, and undo puts the old key back before the old type, which is refused.",
      signature: /^undo database\.(changePropertyType|changeSchema) refused/,
      steps: [
        run("database.addProperty", {
          databaseId: s.db,
          id: NEW(1),
          name: "Client",
          type: "formula",
          config: { expression: "1" },
        }),
        run("database.changePropertyType", { id: NEW(1), type: "url" }),
        undo,
      ],
    },
    {
      name: "stores-differ-over-a-quote-in-a-key",
      about:
        "SQLite's JSON paths leave a double quote out of a key, so a property whose key has one is " +
        "never read: every new row gets the unique id 1, and filters see no value. Recorded as the " +
        "in-memory ports have it.",
      steps: [
        run("database.updateProperty", { id: s.number, key: 'q"q' }),
        run("database.createRow", { databaseId: s.db, id: NEW(1) }),
      ],
    },
    {
      name: "stores-differ-over-an-empty-checkbox",
      about:
        "A checkbox nobody has touched is empty to runView, the reference, and never empty to the " +
        "store's SQL. Recorded as runView has it.",
      steps: [
        run("database.query", {
          databaseId: s.clientsDb,
          today: "2027-01-05",
          view: {
            config: { filter: { type: "condition", propertyId: s.active, op: "isEmpty" } },
          },
        }),
      ],
    },
    {
      name: "stores-differ-over-a-number-that-contains",
      about:
        "`contains` with a number, on a number property: runView looks for the digits, and the " +
        "store's SQL finds nothing. Recorded as runView has it.",
      steps: [
        run("database.query", {
          databaseId: s.db,
          today: "2027-01-05",
          view: {
            config: {
              filter: { type: "condition", propertyId: s.estimate, op: "contains", value: 3 },
            },
          },
        }),
      ],
    },
    {
      name: "stores-differ-over-the-group-of-a-large-number",
      about:
        "Rows grouped by a number of 1e21 or more: the group is called 1e+21 by runView and " +
        "1.0e+21 by the store's SQL. Recorded as runView has it.",
      steps: [
        run("database.setValues", {
          databaseId: s.db,
          rowIds: [s.plain],
          set: { [s.estimate]: 1e21 },
        }),
        run("database.query", {
          databaseId: s.db,
          today: "2027-01-05",
          view: { config: { groupBy: { propertyId: s.estimate } } },
        }),
      ],
    },
  ];
}
