// What is tried of every operation on the seed `workspace`: inputs it takes, each undone and done
// again, and inputs it refuses. What the definitions themselves refuse is made in refusals.ts.
import { ViewConfig } from "@lydie/contract";
import type { DatabaseProperty, DatabaseView, OperationId } from "@lydie/contract";

import type { As, Call } from "./recording.ts";
import { AGENT, OTHER_WS, WS } from "./seeds.ts";
import type { WorkspaceSeed } from "./seeds.ts";

export type Tried = {
  // Run before the first input.
  before?: (Call & { as?: As })[];
  takes: unknown[];
  // Refused for what the workspace holds.
  refuses?: unknown[];
};

export const UNKNOWN = "00000000-0000-7000-8000-ffffffffffff";
const NEW = (n: number) => `00000000-0000-7000-b000-${String(n).padStart(12, "0")}`;
const SHA = "c".repeat(64);
const upload = { filename: "a.pdf", contentType: "application/pdf", size: 3, sha256: SHA };

export function operationTrials({
  ids: s,
  definition,
  seed,
}: WorkspaceSeed): Record<OperationId, Tried> {
  const firstVersion = seed.state.versions.find((v) => v.documentId === s.notes)!.id;
  const property = ({ id, name, type, key, config }: DatabaseProperty) => ({
    id,
    name,
    type,
    key,
    config,
  });
  const view = ({ id, name, type, config }: DatabaseView) => ({ id, name, type, config });
  const stored = {
    config: definition.database.config,
    properties: definition.properties.map(property),
    views: definition.views.map(view),
  };
  const automation = (more: object) => ({
    id: NEW(900),
    name: "Estimate when done",
    trigger: { type: "valueChanged", propertyId: "Status", to: { op: "eq", value: "Done" } },
    actions: [{ type: "setValues", values: { Estimate: { add: 1 } } }],
    ...more,
  });
  const removeTitleTwin = { ...stored.properties[0]!, id: NEW(901) };

  return {
    "doc.create": {
      takes: [
        { workspaceId: WS },
        {
          workspaceId: WS,
          id: NEW(1),
          parentId: s.projects,
          title: "Missing",
          properties: { status: "new", see: "[[Journal]]" },
          markdown: "Back to [[Atlas]]. ^here\n",
          afterId: s.atlas,
        },
        { workspaceId: WS, title: "Before the twin", beforeId: s.twinA },
        { workspaceId: WS, title: "Row by hand", parentId: s.db, properties: { Client: [s.acme] } },
        { workspaceId: WS, title: "Placed", sortKey: "a5V", teamspaceId: "t1" },
      ],
      refuses: [
        { workspaceId: WS, id: s.atlas },
        { workspaceId: WS, parentId: s.old },
        { workspaceId: WS, parentId: s.elsewhere },
        { workspaceId: WS, afterId: s.atlas },
        { workspaceId: WS, parentId: s.projects, afterId: s.roadmap, beforeId: s.atlas },
      ],
    },
    "doc.rename": {
      takes: [
        { id: s.roadmap, title: "Missing" },
        { id: s.atlas, title: "Atlas" },
        { id: s.review, title: "  Reviewed  " },
      ],
      refuses: [{ id: s.old, title: "x" }],
    },
    "doc.move": {
      takes: [
        { id: s.atlas, parentId: null },
        { id: s.notes, parentId: s.projects, beforeId: s.roadmap },
        { id: s.roadmap, parentId: s.projects, beforeId: s.notes },
        { id: s.journal, parentId: null, afterId: s.twinA },
        { id: s.journal, parentId: null, sortKey: "Zz" },
        { id: s.plain, parentId: null },
      ],
      refuses: [
        { id: s.projects, parentId: s.projects },
        { id: s.projects, parentId: s.notes },
        { id: s.journal, parentId: s.elsewhere },
        { id: s.journal, parentId: s.old },
        { id: s.old, parentId: null },
        { id: s.journal, parentId: null, beforeId: s.atlas },
      ],
    },
    "doc.delete": {
      takes: [{ id: s.projects }, { id: s.old }, { id: s.db }],
    },
    "doc.restore": {
      takes: [{ id: s.old }, { id: s.goneEarlier }, { id: s.goneRow }, { id: s.journal }],
    },
    "doc.purge": {
      takes: [{ id: s.oldChild }, { id: s.old }, { id: UNKNOWN }],
      refuses: [{ id: s.atlas }],
    },
    "doc.setProperties": {
      takes: [
        { id: s.atlas, set: { status: "done", rating: 5, on: true, none: null }, unset: ["tags"] },
        { id: s.journal, set: { about: ["[[Roadmap]]", "[[Nowhere]]"] } },
        { id: s.write, set: { Client: [s.bolt] } },
        { id: s.roadmap },
      ],
      refuses: [{ id: s.old, set: { a: 1 } }],
    },
    "doc.deletePropertyValue": {
      takes: [
        { workspaceId: WS, key: "tags", value: "map" },
        { workspaceId: WS, key: "tags", value: "nobody has it" },
        { workspaceId: WS, key: "Labels", value: "red" },
      ],
    },
    "doc.update": {
      takes: [
        {
          id: s.atlas,
          title: "Atlas 2027",
          properties: { status: "done" },
          unset: ["aliases"],
          edits: [{ oldStr: "[[Roadmap]]", newStr: "[[Journal]]" }],
        },
        { id: s.write, properties: { Estimate: 8, labels: ["green"] }, unset: ["Client"] },
        { id: s.roadmap, markdown: "Now with text\n" },
      ],
      refuses: [
        { id: s.atlas, markdown: "x", expectedVersion: "stale" },
        { id: s.write, properties: { Nope: 1 } },
        { id: s.old, title: "x" },
      ],
    },
    "doc.updateBody": {
      takes: [
        { id: s.roadmap, markdown: "# Road\n\n[[Atlas]] and [[Later]] ^one\n" },
        {
          id: s.atlas,
          edits: [
            { type: "insertAfter", oldStr: "# Atlas", newStr: " of 2027" },
            { type: "insertBefore", oldStr: "Goals", newStr: "The " },
            { type: "prepend", newStr: "First." },
            { type: "append", newStr: "Last [[Journal]]." },
            { oldStr: "e", newStr: "E", replaceAll: true },
          ],
        },
        { id: s.notes, markdown: "Under [[Atlas]], rewritten.\n" },
      ],
      refuses: [
        { id: s.atlas, edits: [{ oldStr: "nowhere in it", newStr: "x" }] },
        { id: s.journal, edits: [{ oldStr: "t", newStr: "x" }] },
        { id: s.atlas, markdown: "x", expectedVersion: "stale" },
        { id: s.old, markdown: "x" },
      ],
    },
    "doc.get": {
      takes: [{ id: s.atlas }, { id: s.atlas, includeBody: false }, { id: s.old }, { id: s.twinA }],
      refuses: [{ id: UNKNOWN }],
    },
    "doc.listTree": {
      takes: [
        { workspaceId: WS },
        { workspaceId: WS, includeDeleted: true },
        { workspaceId: WS, rootId: s.projects },
        { workspaceId: "nobody" },
        { workspaceId: WS, limit: 2 },
        { workspaceId: WS, limit: 2, cursor: "o2" },
      ],
      refuses: [{ workspaceId: WS, cursor: "not one" }],
    },
    "doc.listChildren": {
      takes: [
        { workspaceId: WS },
        { workspaceId: WS, parentId: s.db, includeDeleted: true },
        { workspaceId: WS, parentId: s.notes },
      ],
    },
    "doc.search": {
      takes: [
        { workspaceId: WS, query: "atlas" },
        { workspaceId: WS, query: "goals ye" },
        { workspaceId: WS, query: "TSK-1", limit: 1 },
        { workspaceId: WS, query: "Jurnal" },
        { workspaceId: WS, query: "nothing like it" },
        { workspaceId: WS, query: "atlas", cursor: "o1" },
      ],
      refuses: [{ workspaceId: WS, query: "atlas", cursor: "not one" }],
    },
    "doc.backlinks": { takes: [{ id: s.atlas }, { id: s.acme }, { id: s.twinA }] },
    "doc.blockBacklinks": {
      takes: [
        { id: s.atlas, blockId: "goals" },
        { id: s.atlas, blockId: "none" },
      ],
    },
    "doc.outgoingLinks": { takes: [{ id: s.atlas }, { id: s.journal }, { id: s.write }] },
    "doc.unlinkedMentions": { takes: [{ id: s.roadmap }, { id: s.atlas }, { id: s.twinA }] },
    "doc.unresolvedLinks": { takes: [{ workspaceId: WS }, { workspaceId: OTHER_WS }] },
    "doc.listVersions": { takes: [{ id: s.notes }, { id: s.notes, limit: 1 }, { id: s.twinA }] },
    "doc.getVersion": {
      takes: [{ id: s.notes, versionId: firstVersion }],
      refuses: [{ id: s.notes, versionId: "none" }],
    },
    "doc.restoreVersion": {
      takes: [{ id: s.notes, versionId: firstVersion }],
      refuses: [
        { id: s.notes, versionId: "none" },
        { id: s.old, versionId: "none" },
      ],
    },
    "trash.list": { takes: [{ workspaceId: WS }, { workspaceId: WS, limit: 2 }] },
    "trash.empty": { takes: [{ workspaceId: WS }, { workspaceId: WS }] },
    "attachment.create": {
      takes: [
        { workspaceId: WS, ...upload },
        { workspaceId: WS, id: NEW(2), documentId: s.atlas, ...upload, filename: " b.pdf " },
      ],
      refuses: [
        { workspaceId: WS, id: s.picture, ...upload },
        { workspaceId: WS, documentId: s.elsewhere, ...upload },
        { workspaceId: WS, documentId: s.old, ...upload },
      ],
    },
    "attachment.delete": { takes: [{ id: s.picture }, { id: s.goneFile }] },
    "attachment.restore": { takes: [{ id: s.goneFile }, { id: s.picture }] },
    "attachment.purge": {
      takes: [{ id: s.goneFile }, { id: UNKNOWN }],
      refuses: [{ id: s.picture }],
    },
    "attachment.get": { takes: [{ id: s.picture }, { id: s.goneFile }] },
    "attachment.list": {
      takes: [
        { workspaceId: WS },
        { workspaceId: WS, includeDeleted: true },
        { workspaceId: WS, documentId: s.atlas },
      ],
    },
    "thread.create": {
      takes: [
        { documentId: s.atlas, body: "About the page" },
        { documentId: s.atlas, id: NEW(3), kind: "comment", body: "Which?", quote: "Goals" },
        { documentId: s.atlas, body: "As given", quote: "not in the text", exact: true },
        { documentId: s.journal, body: "Near", quote: "atlas", prefix: "The ", suffix: " is" },
      ],
      refuses: [
        { documentId: s.atlas, body: "x", quote: "not in the text" },
        { documentId: s.atlas, id: s.note, body: "x" },
        { documentId: s.old, body: "x" },
      ],
    },
    "thread.reply": {
      takes: [
        { threadId: s.note, body: "By us" },
        { threadId: s.others, id: NEW(4), body: "Agreed" },
      ],
      refuses: [
        { threadId: s.goneThread, body: "x" },
        { threadId: s.reply, body: "x" },
        { threadId: s.note, id: s.reply, body: "x" },
      ],
    },
    "thread.edit": {
      takes: [
        { id: s.note, body: "Agreed in January" },
        { id: s.reply, body: "By whom exactly?" },
        { id: s.note, body: "Agreed in January" },
      ],
      refuses: [
        { id: s.others, body: "x" },
        { id: s.goneThread, body: "x" },
      ],
    },
    "thread.setAnchor": {
      takes: [
        { id: s.note, anchor: { quote: "Roadmap" } },
        { id: s.note, anchor: null },
      ],
      refuses: [
        { id: s.goneThread, anchor: null },
        { id: s.reply, anchor: null },
      ],
    },
    "thread.resolve": {
      takes: [{ id: s.note }, { id: s.note, resolved: false }, { id: s.others, resolved: false }],
      refuses: [{ id: s.goneThread }, { id: s.reply }],
    },
    "thread.delete": { takes: [{ id: s.reply }, { id: s.note }, { id: s.goneThread }] },
    "thread.restore": { takes: [{ id: s.goneThread }, { id: s.note }] },
    "thread.list": {
      takes: [
        { documentId: s.atlas },
        { documentId: s.atlas, state: "all", kind: "comment" },
        { documentId: s.journal, state: "resolved" },
      ],
    },
    "favorite.add": {
      takes: [{ documentId: s.roadmap }, { documentId: s.atlas }, { documentId: s.db, id: NEW(5) }],
      refuses: [{ documentId: s.old }],
    },
    "favorite.remove": { takes: [{ documentId: s.atlas }, { documentId: s.roadmap }] },
    "favorite.list": { takes: [{ workspaceId: WS }, { workspaceId: OTHER_WS }] },
    "history.listSessions": { takes: [{}, { workspaceId: OTHER_WS, limit: 1 }] },
    "history.listBySession": { takes: [{ sessionId: "none" }] },
    "history.undoSession": {
      before: [
        {
          operation: "doc.rename",
          input: { id: s.roadmap, title: "Road" },
          as: { actor: AGENT, session: "mcp-1", stack: "agent" },
        },
      ],
      takes: [{ sessionId: "mcp-1" }],
      refuses: [{ sessionId: "none" }],
    },
    "activity.list": {
      before: [
        { operation: "doc.rename", input: { id: s.roadmap, title: "Road" } },
        { operation: "doc.delete", input: { id: s.journal } },
        { operation: "attachment.delete", input: { id: s.loose } },
      ],
      takes: [
        { workspaceId: WS },
        { workspaceId: WS, limit: 1 },
        { workspaceId: WS, types: ["doc.renamed"], actors: ["u1"], search: "ROAD" },
        { workspaceId: WS, targetId: s.journal, sessionId: "none" },
      ],
      refuses: [{ workspaceId: WS, cursor: "not one" }],
    },
    "database.create": {
      takes: [
        { workspaceId: WS },
        { workspaceId: WS, documentId: s.projects, viewType: "list" },
        { workspaceId: WS, documentId: s.wasDb },
        {
          workspaceId: WS,
          id: NEW(6),
          parentId: s.atlas,
          title: "Ledger",
          titlePropertyId: NEW(7),
          viewId: NEW(8),
          beforeId: s.notes,
        },
      ],
      refuses: [
        { workspaceId: WS, documentId: s.db },
        { workspaceId: WS, documentId: s.elsewhere },
        { workspaceId: WS, documentId: s.old },
        { workspaceId: WS, id: s.atlas },
        { workspaceId: WS, parentId: s.elsewhere },
      ],
    },
    "database.update": {
      takes: [
        {
          id: s.db,
          filter: { type: "condition", propertyId: "Estimate", op: "isNotEmpty" },
          templateIds: [s.template, s.plain],
          defaultTemplateId: s.plain,
          source: { connector: "letterboxd", settings: { username: "dave" } },
          pageLayouts: {
            by: "Status",
            layouts: [{ id: NEW(18), name: "Done", match: ["Done"], pinned: ["Due"] }],
          },
          automations: [automation({})],
          clips: [{ type: "recipe", fields: { Calories: null } }, { type: "video" }],
        },
        { id: s.db, templateIds: [] },
        {
          id: s.db,
          filter: null,
          source: null,
          automations: null,
          pageLayouts: null,
          clips: null,
        },
      ],
      refuses: [
        { id: s.db, clips: [{ type: "recipe", fields: { Servings: NEW(902) } }] },
        { id: s.db, pageLayouts: { by: "Due", layouts: [] } },
        { id: s.db, defaultTemplateId: s.write },
        { id: s.wasDb, filter: null },
        {
          id: s.db,
          automations: [
            automation({ actions: [{ type: "setValues", values: { Double: { add: 1 } } }] }),
          ],
        },
        {
          id: s.db,
          automations: [
            automation({ actions: [{ type: "setValues", values: { Status: { add: 1 } } }] }),
          ],
        },
        ...[
          { trigger: { type: "valueChanged", propertyId: "Nope" } },
          { trigger: { type: "valueChanged", propertyId: "Double" } },
          {
            trigger: {
              type: "valueChanged",
              propertyId: "Due",
              to: { op: "contains", value: "x" },
            },
          },
          ...[
            { type: "setValues", values: { ID: 4 } },
            { type: "setValues", values: { Due: "soon" } },
            { type: "setValues", values: { Estimate: { today: true } } },
            { type: "setValues", values: { Estimate: { me: true } } },
            { type: "setValues", values: { Estimate: { copy: "Finish" } } },
            { type: "setValues", on: { relationPropertyId: "Status" }, values: {} },
            { type: "addPage", databaseId: s.wasDb },
            { type: "addPage", databaseId: s.clientsDb, linkBack: "Active" },
          ].map((action) => ({ actions: [action] })),
        ].map((more) => ({ id: s.db, automations: [automation(more)] })),
        { id: s.db, automations: [automation({}), automation({})] },
      ],
    },
    "database.delete": { takes: [{ id: s.db }, { id: s.wasDb }] },
    "database.restore": {
      takes: [{ id: s.wasDb }, { id: s.db }],
      refuses: [{ id: s.atlas }],
    },
    "database.setOwner": {
      takes: [
        { id: s.db, owner: { plugin: "tasks", key: "tasks", roles: { status: s.status } } },
        { id: s.db, owner: null },
      ],
      refuses: [{ id: s.db, owner: { plugin: "tasks", key: "tasks", roles: { due: UNKNOWN } } }],
    },
    "database.ensureOwned": {
      takes: [
        {
          workspaceId: WS,
          owner: { plugin: "tasks", key: "tasks" },
          plan: {
            title: "Tasks",
            properties: [
              { role: "status", name: "Status", type: "status" },
              { role: "due", name: "Due", type: "date" },
            ],
          },
        },
      ],
    },
    "database.setDefinition": {
      takes: [
        { id: s.db, definition: stored },
        {
          id: s.db,
          definition: {
            ...stored,
            properties: [
              ...stored.properties
                .filter((p) => p.id !== s.labels && p.id !== s.rollup)
                .map((p) => ({ ...p, name: p.name.toUpperCase() }))
                .reverse(),
              { id: NEW(9), name: "Notes", type: "text", key: "notes" },
            ],
            views: [
              { id: NEW(10), name: "Everything", type: "table", config: ViewConfig.parse({}) },
              ...stored.views.slice(0, 1),
            ],
          },
        },
      ],
      refuses: [
        { id: s.db, definition: { ...stored, properties: stored.properties.slice(1) } },
        {
          id: s.db,
          definition: { ...stored, properties: [...stored.properties, removeTitleTwin] },
        },
        {
          id: s.db,
          definition: {
            ...stored,
            properties: [
              ...stored.properties,
              { id: NEW(11), name: "Again", type: "text", key: "Status" },
            ],
          },
        },
      ],
    },
    "database.get": { takes: [{ id: s.db }, { id: s.clientsDb }], refuses: [{ id: s.wasDb }] },
    "database.listTemplates": { takes: [{ databaseId: s.db }, { databaseId: s.clientsDb }] },
    "database.list": { takes: [{ workspaceId: WS }, { workspaceId: OTHER_WS }] },
    "database.query": {
      takes: [
        { databaseId: s.db, viewId: s.board, today: "2027-01-05" },
        { databaseId: s.db, viewId: s.table, today: "2027-01-05" },
        {
          databaseId: s.db,
          today: "2027-01-05",
          config: {
            filter: {
              type: "group",
              combinator: "or",
              children: [
                { type: "condition", propertyId: "Labels", op: "contains", value: "red" },
                { type: "expression", expression: "Double > 5" },
              ],
            },
            sorts: [{ propertyId: "Estimate" }, { propertyId: "Name", direction: "desc" }],
            groupBy: { propertyId: "Labels" },
            summaries: { Estimate: "Sum", Labels: "Filled" },
          },
        },
        { databaseId: s.clientsDb, today: "2027-01-05" },
        { databaseId: s.db, today: "2027-01-05", config: { sorts: [{ propertyId: "Nope" }] } },
      ],
      refuses: [{ databaseId: s.wasDb }, { databaseId: s.db, viewId: UNKNOWN }],
    },
    "database.addProperty": {
      takes: [
        { databaseId: s.db, name: "Status", type: "text", afterId: s.status },
        { databaseId: s.clientsDb, name: "Number", type: "uniqueId", config: { prefix: "CL" } },
        {
          databaseId: s.db,
          name: "Blocked by",
          type: "relation",
          config: { relation: { databaseId: s.db, twoWay: true } },
          reverseName: "Blocks",
        },
        { databaseId: s.db, id: NEW(12), name: "Made", type: "createdTime", beforeId: s.status },
        {
          databaseId: s.db,
          name: "Total",
          type: "rollup",
          config: {
            rollup: { relationPropertyId: s.client, targetPropertyId: s.active, function: "count" },
          },
        },
      ],
      refuses: [
        { databaseId: s.db, name: "Second", type: "title" },
        { databaseId: s.db, id: s.status, name: "x", type: "text" },
        { databaseId: s.db, name: "x", type: "text", key: "Status" },
        { databaseId: s.db, name: "x", type: "uniqueId", key: "id" },
        { databaseId: s.db, name: "x", type: "relation" },
        {
          databaseId: s.db,
          name: "x",
          type: "relation",
          config: { relation: { databaseId: s.wasDb } },
        },
        { databaseId: s.db, name: "x", type: "rollup" },
        {
          databaseId: s.db,
          name: "x",
          type: "rollup",
          config: {
            rollup: { relationPropertyId: s.status, targetPropertyId: s.active, function: "count" },
          },
        },
        {
          databaseId: s.db,
          name: "x",
          type: "rollup",
          config: {
            rollup: { relationPropertyId: s.client, targetPropertyId: s.status, function: "count" },
          },
        },
        { databaseId: s.db, name: "x", type: "formula", config: { expression: "1 +" } },
        {
          databaseId: s.db,
          name: "x",
          type: "select",
          config: { options: [{ name: "a" }, { name: "a" }] },
        },
        { databaseId: s.db, name: "x", type: "text", afterId: s.active },
      ],
    },
    "database.renameProperty": {
      takes: [
        { id: s.status, name: "State" },
        { id: s.title, name: "Task" },
        { id: s.status, name: "State" },
      ],
      refuses: [{ id: s.removed, name: "x" }],
    },
    "database.updateProperty": {
      takes: [
        { id: s.estimate, key: "hours", config: { numberFormat: "commas", decimals: 1 } },
        { id: s.double, key: "Twice", config: { expression: "Estimate * 3" } },
        { id: s.number, config: { prefix: "JOB" } },
        { id: s.client, config: { relation: { databaseId: s.clientsDb, limit: "one" } } },
      ],
      refuses: [
        { id: s.estimate, key: "Status" },
        { id: s.number, key: "id" },
        { id: s.estimate, key: "Priority" },
        { id: s.rollup, key: "Double" },
        { id: s.removed, key: "x" },
        {
          id: s.rollup,
          config: {
            rollup: { relationPropertyId: s.client, targetPropertyId: s.rollup, function: "count" },
          },
        },
      ],
    },
    "database.changePropertyType": {
      takes: [
        { id: s.labels, type: "text" },
        { id: s.estimate, type: "select" },
        { id: s.status, type: "checkbox", convert: false },
        { id: s.client, type: "text" },
      ],
      refuses: [
        { id: s.title, type: "text" },
        { id: s.status, type: "title" },
      ],
    },
    "database.moveProperty": {
      takes: [
        { id: s.due, beforeId: s.status },
        { id: s.status, afterId: s.finish },
        { id: s.estimate, sortKey: "Zz" },
      ],
      refuses: [{ id: s.due, afterId: s.active }],
    },
    "database.deleteProperty": {
      takes: [{ id: s.estimate }, { id: s.client }, { id: s.removed }],
      refuses: [{ id: s.title }],
    },
    "database.restoreProperty": {
      before: [{ operation: "database.deleteProperty", input: { id: s.client } }],
      takes: [{ id: s.removed }, { id: s.client }, { id: s.status }],
    },
    "database.addOption": {
      takes: [
        { propertyId: s.labels, option: { name: "green", color: "green" }, index: 0 },
        { propertyId: s.status, option: { id: NEW(13), name: "Parked", group: "todo" } },
      ],
      refuses: [
        { propertyId: s.labels, option: { name: "red" } },
        { propertyId: s.estimate, option: { name: "x" } },
      ],
    },
    "database.updateOption": {
      takes: [
        { propertyId: s.labels, optionId: s.red, name: "crimson", color: "pink" },
        { propertyId: s.labels, optionId: s.blue, color: "purple" },
      ],
      refuses: [
        { propertyId: s.labels, optionId: UNKNOWN, name: "x" },
        { propertyId: s.labels, optionId: s.red, name: "blue" },
      ],
    },
    "database.moveOption": {
      takes: [
        { propertyId: s.labels, optionId: s.blue, index: 0 },
        { propertyId: s.labels, optionId: s.blue, index: 9 },
        { propertyId: s.labels, optionId: s.blue, index: 1 },
      ],
      refuses: [{ propertyId: s.labels, optionId: UNKNOWN, index: 0 }],
    },
    "database.deleteOption": {
      takes: [{ propertyId: s.labels, optionId: s.red }],
      refuses: [{ propertyId: s.labels, optionId: UNKNOWN }],
    },
    "database.createView": {
      takes: [
        { databaseId: s.db, name: "Plain", type: "list" },
        {
          databaseId: s.db,
          id: NEW(14),
          name: "Dates",
          type: "calendar",
          config: { layout: { calendarPropertyId: "Due" }, groupBy: { propertyId: "Status" } },
          beforeId: s.board,
        },
      ],
      refuses: [
        { databaseId: s.db, id: s.board, name: "x", type: "table" },
        { databaseId: s.db, name: "x", type: "table", afterId: s.clientsView },
        { databaseId: s.db, name: "x", type: "table", config: { groupBy: { propertyId: "Nope" } } },
      ],
    },
    "database.renameView": {
      takes: [{ id: s.board, name: "Kanban" }],
      refuses: [{ id: s.goneView, name: "x" }],
    },
    "database.duplicateView": {
      takes: [{ id: s.board }, { id: s.table, newId: NEW(15), name: "Again", sortKey: "Zz" }],
      refuses: [{ id: s.board, newId: s.table }],
    },
    "database.moveView": {
      takes: [{ id: s.table, beforeId: s.board }],
      refuses: [{ id: s.table, afterId: s.clientsView }],
    },
    "database.updateView": {
      takes: [
        {
          id: s.board,
          type: "table",
          config: { sorts: [{ propertyId: "Due", direction: "desc" }], groupBy: null, limit: 5 },
        },
        { id: s.table, config: { columns: [{ propertyId: "Labels", visible: false, width: 90 }] } },
        { id: s.table },
      ],
      refuses: [{ id: s.table, config: { summaries: { Nope: "Sum" } } }],
    },
    "database.deleteView": {
      takes: [{ id: s.board }, { id: s.goneView }],
      refuses: [{ id: s.clientsView }],
    },
    "database.restoreView": { takes: [{ id: s.goneView }, { id: s.board }] },
    "database.createRow": {
      takes: [
        { databaseId: s.db },
        {
          databaseId: s.db,
          id: NEW(16),
          title: "From the template",
          templateId: s.template,
          viewId: s.board,
          group: "Done",
          values: { [s.client]: [s.bolt], [s.labels]: ["new label"] },
          afterId: s.write,
        },
        { databaseId: s.db, title: "Filtered", viewId: s.table, beforeId: s.write },
        { databaseId: s.db, title: "Numbered", values: { [s.number]: "TSK-40" } },
      ],
      refuses: [
        { databaseId: s.db, values: { [s.estimate]: "many" } },
        { databaseId: s.db, values: { [s.double]: 4 } },
        { databaseId: s.db, values: { [s.active]: true } },
        { databaseId: s.db, templateId: s.old },
        { databaseId: s.db, id: s.write },
      ],
    },
    "database.setValues": {
      takes: [
        {
          databaseId: s.db,
          rowIds: [s.write, s.review],
          set: { [s.client]: [s.bolt], [s.labels]: ["green", "red"], [s.due]: "2027-03-01" },
          unset: [s.estimate],
        },
        {
          databaseId: s.clientsDb,
          updates: [
            { rowId: s.acme, set: { [s.reverse]: [s.plain] } },
            { rowId: s.bolt, unset: [s.active] },
          ],
        },
        { databaseId: s.db, rowIds: [s.goneRow], set: { [s.estimate]: "kept" }, exact: true },
        { databaseId: s.db, rowIds: [] },
      ],
      refuses: [
        { databaseId: s.db, rowIds: [s.goneRow], set: { [s.estimate]: 1 } },
        { databaseId: s.db, rowIds: [s.acme], set: { [s.estimate]: 1 } },
        { databaseId: s.db, rowIds: [s.write], set: { [s.double]: 1 } },
        { databaseId: s.db, rowIds: [s.write], set: { [s.due]: "soon" } },
        { databaseId: s.db, rowIds: [s.write], unset: [s.removed] },
      ],
    },
    "database.pressButton": {
      takes: [
        { propertyId: s.finish, rowId: s.write },
        { propertyId: s.finish, rowId: s.plain },
      ],
      refuses: [
        { propertyId: s.status, rowId: s.write },
        { propertyId: s.finish, rowId: s.acme },
        { propertyId: s.finish, rowId: s.goneRow },
      ],
    },
    "database.moveRow": {
      takes: [
        { rowId: s.review, viewId: s.board, beforeId: s.write, group: "Not started" },
        { rowId: s.write, afterId: s.plain },
        { rowId: s.plain, viewId: s.board, group: null },
      ],
      refuses: [
        { rowId: s.twinA },
        { rowId: s.atlas },
        { rowId: s.write, afterId: s.acme },
        { rowId: s.goneRow },
      ],
    },
    "database.duplicateRows": {
      takes: [
        { databaseId: s.db, rowIds: [s.write, s.review] },
        { databaseId: s.db, rowIds: [s.plain], ids: [NEW(17)] },
      ],
      refuses: [
        { databaseId: s.db, rowIds: [s.acme] },
        { databaseId: s.db, rowIds: [s.goneRow] },
      ],
    },
    "database.deleteRows": {
      takes: [{ databaseId: s.db, rowIds: [s.write, s.goneRow] }],
      refuses: [{ databaseId: s.db, rowIds: [s.write, s.acme] }],
    },
    "database.restoreRows": {
      takes: [{ databaseId: s.db, rowIds: [s.goneRow, s.write] }],
      refuses: [{ databaseId: s.db, rowIds: [s.acme] }],
    },
    "database.writeRows": {
      takes: [
        {
          databaseId: s.db,
          rows: [
            { title: "New", values: { Estimate: 5, labels: ["blue"], Client: [s.acme] } },
            { id: "TSK-1", title: "Write more", values: { estimate: 8 }, unset: ["Labels"] },
            { id: s.review, markdown: "Looks *fine*.\n" },
            { id: s.plain, delete: true },
          ],
        },
      ],
      refuses: [
        { databaseId: s.db, rows: [{ delete: true }] },
        { databaseId: s.db, rows: [{ id: s.acme, title: "x" }] },
        { databaseId: s.db, rows: [{ id: "TSK-99", title: "x" }] },
        { databaseId: s.db, rows: [{ title: "x", values: { Nope: 1 } }] },
        {
          databaseId: s.db,
          rows: [{ title: "kept out too" }, { id: s.write, values: { Due: 3 } }],
        },
      ],
    },
    "database.changeSchema": {
      takes: [
        {
          databaseId: s.db,
          add: [{ name: "Owner", type: "text" }],
          update: [
            { property: "Estimate", name: "Points", key: "points" },
            { property: s.due, type: "text" },
            { property: "labels", config: { options: [{ name: "red" }, { name: "teal" }] } },
          ],
          remove: ["Finish"],
        },
      ],
      refuses: [
        { databaseId: s.db, remove: ["Nope"] },
        {
          databaseId: s.db,
          add: [
            { name: "Kept out", type: "text" },
            { name: "x", type: "title" },
          ],
        },
        { databaseId: s.db, remove: ["Name"] },
      ],
    },
    "database.changeViews": {
      takes: [
        {
          databaseId: s.db,
          add: [{ name: "Every", type: "list", config: { sorts: [{ propertyId: "Due" }] } }],
          update: [{ view: "all", name: "Big", type: "board", config: { limit: 10 } }],
          remove: [s.board],
        },
      ],
      refuses: [
        { databaseId: s.db, remove: ["Nope"] },
        {
          databaseId: s.db,
          update: [{ view: "All", config: { groupBy: { propertyId: "Nope" } } }],
        },
        { databaseId: s.clientsDb, remove: [s.clientsView] },
      ],
    },
    "workspace.rename": {
      takes: [
        { workspaceId: WS, name: "Atelier", slug: "atelier" },
        { workspaceId: OTHER_WS, name: "Papers" },
        { workspaceId: OTHER_WS, name: "Papers" },
      ],
      refuses: [
        { workspaceId: "nobody", name: "x" },
        { workspaceId: OTHER_WS, slug: "papers" },
      ],
    },
    "workspace.export": { takes: [{ workspaceId: WS }, { workspaceId: OTHER_WS }] },
    "template.install": {
      takes: [
        { workspaceId: WS, template: "reading-list" },
        { workspaceId: WS, template: "reading-list", parentId: s.atlas },
      ],
      refuses: [
        { workspaceId: WS, template: "reading-list", parentId: s.elsewhere },
        { workspaceId: WS, template: "reading-list", parentId: s.old },
      ],
    },
    "inbox.capture": {
      takes: [
        { workspaceId: WS, markdown: "first thought", time: "09:05" },
        { workspaceId: WS, markdown: "two\nlines", url: "https://example.com/a" },
        {
          workspaceId: WS,
          markdown: "The article",
          title: "An article",
          url: "https://example.com/b",
          type: "article",
          properties: { Site: "example.com", Author: "Kim" },
          attachments: [upload],
        },
        { workspaceId: WS, markdown: "A note", title: "Plain", inbox: "journal" },
        { workspaceId: WS, markdown: "Kept", title: "In the inbox", type: "recipe", route: false },
      ],
    },
    "inbox.destinations": { takes: [{ workspaceId: WS }] },
  };
}
