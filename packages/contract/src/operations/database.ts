import { z } from "zod";

import { ClipRules } from "../capture.ts";
import {
  AddedOptions,
  Automation,
  Database,
  DatabaseDefinition,
  DatabaseOwner,
  DatabaseProperty,
  DatabaseSource,
  DatabaseView,
  DefinitionInput,
  FilterNode,
  GroupKey,
  MAX_AUTOMATIONS,
  NewPropertyKey,
  PageLayouts,
  PropertyConfig,
  PropertyConfigAgentInput,
  PropertyConfigInput,
  PropertyKeyName,
  PropertyReference,
  PropertyType,
  SelectOption,
  ViewConfig,
  ViewConfigPatch,
  ViewResult,
  ViewType,
  ViewWindow,
} from "../database/entities.ts";
import { OwnedDatabaseState, OwnedPlan, OwnerKey } from "../database/owned.ts";
import { isTimeZone } from "../dates.ts";
import { defineOperation, defineQuery } from "../define.ts";
import {
  Document,
  PropertyValue,
  Rekeyed,
  SortKey,
  Timestamp,
  Title,
  Uuid,
  WorkspaceId,
} from "../entities.ts";
import { LinkTargets } from "./doc.ts";

// Databases (see database/entities.ts). Schema and view changes emit `database.changed`, which the
// file bridge uses to rewrite the `.base` file; row values are document properties and emit
// `doc.propertiesChanged` like any other property change.

const placement = {
  afterId: Uuid.optional().describe("Place directly after this sibling."),
  beforeId: Uuid.optional().describe("Place directly before this sibling."),
  sortKey: SortKey.optional().describe("Explicit fractional key (recorded so replays converge)."),
  siblings: Rekeyed.optional(),
};

// Settings that were valid once may not be now (a property they name is gone or has another type), and
// checking or completing them again would refuse the undo or put something else back.
const exact = z
  .boolean()
  .optional()
  .describe("Put the settings back as given, without checking or completing them. Undo uses it.");

const write = {
  scopes: ["docs:write"] as const,
  undo: "inverse" as const,
  emits: ["database.changed"] as const,
};

// A definition as an agent reads it: what names and settles things, without who made each part when, and
// without settings that are not set. Options keep their ids, so that a list of them can be written back.
export const DatabaseForAgents = z
  .object({
    database: z.object({ id: Uuid, config: z.record(z.string(), z.unknown()).optional() }),
    properties: z.array(
      z.object({
        id: Uuid,
        name: z.string(),
        type: PropertyType,
        key: z.string(),
        config: PropertyConfig.extend({
          options: z.array(SelectOption.omit({ formerNames: true })).optional(),
        }).optional(),
      }),
    ),
    views: z.array(
      z.object({ id: Uuid, name: z.string(), type: ViewType, config: ViewConfigPatch.optional() }),
    ),
  })
  .meta({ id: "DatabaseForAgents" });

const isUnset = (value: unknown) =>
  value === null || (typeof value === "object" && Object.keys(value).length === 0);

function configForAgents({ extra: _, ...config }: Record<string, unknown>) {
  const set = Object.entries(config).filter(([, v]) => v !== undefined && !isUnset(v));
  return set.length > 0 ? { config: Object.fromEntries(set) } : {};
}

export function definitionForAgents({ database, properties, views }: DatabaseDefinition) {
  return {
    database: { id: database.id, ...configForAgents(database.config) },
    properties: properties.map(({ id, name, type, key, config }) => ({
      id,
      name,
      type,
      key,
      ...configForAgents({
        ...config,
        options: config.options?.map(({ formerNames: _, ...option }) => option),
      }),
    })),
    views: views.map(({ id, name, type, config }) => ({
      id,
      name,
      type,
      ...configForAgents(config),
    })),
  };
}

const forAgents = { schema: DatabaseForAgents, of: definitionForAgents };

export const databaseCreate = defineOperation({
  id: "database.create",
  summary: "Create a database",
  description:
    "Creates a database: a document whose children are its rows. With documentId, turns an " +
    "existing document into a database (its children become rows). Starts with a title " +
    "property and one view.",
  input: z.object({
    workspaceId: WorkspaceId,
    id: Uuid.optional().describe("Client-minted id of the new database document."),
    documentId: Uuid.optional().describe("Turn this existing document into a database."),
    parentId: Uuid.nullable().default(null),
    title: Title.default("Untitled database"),
    teamspaceId: z
      .string()
      .min(1)
      .max(64)
      .nullable()
      .optional()
      .describe(
        "Hosted, top-level databases: the teamspace it goes into (null: the creator's private " +
          "section; absent: the default teamspace, which every member shares).",
      ),
    ...placement,
    viewType: ViewType.default("table"),
    titlePropertyId: Uuid.optional(),
    viewId: Uuid.optional(),
  }),
  recorded: ["siblings"],
  output: DatabaseDefinition,
  ...write,
  destructive: false,
  idempotent: false,
  emits: ["database.changed", "doc.created"],
  rest: { method: "POST", path: "/databases" },
  mcp: { name: "create_database", title: "Create database", answer: forAgents },
  cli: { command: ["db", "create"], args: ["title"] },
  ui: { commandPalette: { title: "New database", group: "Database" } },
});

export const databaseUpdate = defineOperation({
  id: "database.update",
  summary: "Update database settings",
  description:
    "Sets the filter applied to every view, the row templates and the default one (used by the " +
    "app's New; null clears it; it must be one of the templates, and leaving it out of " +
    "templateIds clears it), the connector rows are synced " +
    "from (source; null disconnects, the rows stay) and the page layouts (which properties a " +
    "page pins, shows and hides, picked by a select or status value; null: every property " +
    "shown) and the automations (when a page is added or a value changes, set values or add a " +
    "page; run inside the operation that set them off, by whoever made it) and the types of web " +
    "clip that land here instead of the inbox (clips, with where each field goes).",
  input: z.object({
    id: Uuid,
    filter: FilterNode.nullable().optional(),
    templateIds: z.array(Uuid).optional(),
    defaultTemplateId: Uuid.nullable().optional(),
    source: DatabaseSource.nullable().optional(),
    pageLayouts: PageLayouts.nullable().optional(),
    automations: z
      .array(Automation)
      .max(MAX_AUTOMATIONS)
      .nullable()
      .optional()
      .describe("The collection's automations, all of them (null: none)."),
    clips: ClipRules.nullable()
      .optional()
      .describe("The types of web clip that land here instead of the inbox (null: none)."),
    exact,
  }),
  output: Database,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "PATCH", path: "/databases/{id}" },
  mcp: {
    none: "The database-wide filter, row templates, page layouts and automations are set in the app.",
  },
  cli: { command: ["db", "update"], args: ["id"] },
});

export const databaseDelete = defineOperation({
  id: "database.delete",
  summary: "Turn a database back into a page",
  description:
    "Removes the database (schema and views go to the trash with it); the document and its rows " +
    "stay as ordinary pages. To delete the document itself use doc.delete.",
  input: z.object({ id: Uuid }),
  output: Database,
  ...write,
  destructive: true,
  idempotent: true,
  rest: { method: "DELETE", path: "/databases/{id}" },
  mcp: { none: "Turning a database back into a page is done in the app." },
  cli: { command: ["db", "rm"], args: ["id"] },
});

export const databaseRestore = defineOperation({
  id: "database.restore",
  summary: "Restore a database",
  input: z.object({ id: Uuid }),
  output: Database,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/databases/{id}/restore" },
  mcp: { none: "Restoring is done in the app; undo_session reverts an agent's own changes." },
  cli: { command: ["db", "restore"], args: ["id"] },
});

export const databaseSetOwner = defineOperation({
  id: "database.setOwner",
  summary: "Set the plugin a database belongs to",
  description:
    "Marks a database as the one a plugin shows through a page of its own (owner: its plugin, " +
    "key, the properties it reads by role, and whether the page tree leaves it out), or makes " +
    "it an ordinary database again (null). While a database has an owner, the properties its " +
    "roles name cannot be deleted or change type, and it cannot be turned back into a page; " +
    "its rows, its other properties and its views stay free to change.",
  input: z.object({ id: Uuid, owner: DatabaseOwner.nullable() }),
  output: Database,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "PUT", path: "/databases/{id}/owner" },
  mcp: { none: "Which plugin a database belongs to is set by the plugin, in the app." },
  cli: { command: ["db", "owner"], args: ["id"] },
});

export const databaseEnsureOwned = defineOperation({
  id: "database.ensureOwned",
  summary: "Find or create a plugin's database",
  description:
    "Returns the database a plugin keeps for the caller in a workspace, found by its owner and " +
    "never by its title. It is private to the caller: another member's is never returned, nor one " +
    "outside the caller's private section. Creates it there from the plan when there is none, and adds a planned property back when its role has lost it. One that is in the " +
    "trash is returned as trashed and nothing is created: restore it with doc.restore.",
  input: z.object({ workspaceId: WorkspaceId, owner: OwnerKey, plan: OwnedPlan }),
  output: z.object({ state: OwnedDatabaseState, definition: DatabaseDefinition }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/workspaces/{workspaceId}/owned-databases" },
  mcp: { none: "A plugin's database is made by the plugin's own tools." },
  cli: { command: ["db", "ensure-owned"], args: ["workspaceId"] },
});

export const databaseSetDefinition = defineOperation({
  id: "database.setDefinition",
  summary: "Replace a database's schema and views",
  description:
    "Applies a whole definition (what fromBase reads from a .base file): properties and views " +
    "with a known id are updated, new ones created, live ones missing from it deleted. Row " +
    "values are not touched, except by a relation it adds or makes two-way (as " +
    "database.addProperty).",
  input: z.object({
    id: Uuid,
    definition: DefinitionInput,
    restore: z
      .object({
        sortKeys: z.record(Uuid, SortKey),
        trashed: DefinitionInput.pick({ properties: true, views: true }),
      })
      .optional()
      .describe(
        "The definition is an earlier one: put it back as given, without checking or completing " +
          "it, with the sort keys its parts had and what was in the trash. Undo uses it.",
      ),
  }),
  output: DatabaseDefinition,
  ...write,
  emits: ["database.changed", "doc.propertiesChanged"],
  destructive: true,
  idempotent: true,
  rest: { method: "PUT", path: "/databases/{id}/definition" },
  mcp: {
    none: "Replaces a whole definition, for the file bridge; agents use change_database_schema and change_database_views.",
  },
  cli: { command: ["db", "define"], args: ["id"] },
});

export const databaseGet = defineQuery({
  id: "database.get",
  summary: "Get a database",
  description: "Returns a database's settings, live properties and views, in order.",
  input: z.object({ id: Uuid }),
  output: DatabaseDefinition,
  scopes: ["docs:read"],
  rest: { method: "GET", path: "/databases/{id}" },
  mcp: {
    name: "get_database",
    title: "Get database",
    answer: forAgents,
  },
  cli: { command: ["db", "get"], args: ["id"] },
});

export const databaseListTemplates = defineQuery({
  id: "database.listTemplates",
  summary: "List row templates",
  description:
    "The database's row templates (config.templateIds), in order, live ones only. Templates are " +
    "left out of views, counts and relation pickers; pass one as createRow's templateId.",
  input: z.object({ databaseId: Uuid }),
  output: z.object({ templates: z.array(Document) }),
  scopes: ["docs:read"],
  rest: { method: "GET", path: "/databases/{databaseId}/templates" },
  mcp: { none: "Row templates are used in the app." },
  cli: { command: ["db", "templates"], args: ["databaseId"] },
});

export const DatabaseSummary = Database.extend({
  title: z.string(),
  parentId: Uuid.nullable(),
}).meta({ id: "DatabaseSummary" });

export const databaseList = defineQuery({
  id: "database.list",
  summary: "List databases",
  description: "Lists the live databases of a workspace (database documents not in the trash).",
  input: z.object({ workspaceId: WorkspaceId }),
  output: z.object({ databases: z.array(DatabaseSummary) }),
  scopes: ["docs:read"],
  rest: { method: "GET", path: "/workspaces/{workspaceId}/databases" },
  mcp: { name: "list_databases", title: "List databases" },
  cli: { command: ["db", "ls"], args: ["workspaceId"] },
});

export const databaseQuery = defineQuery({
  id: "database.query",
  summary: "Query a database",
  description:
    "Returns one window of rows, with the total and group counts: every row, unless viewId (a " +
    "saved view) or view (an ad-hoc one; both: view overrides) filters, sorts or groups them. " +
    "Properties in filters, sorts and groups are named by id, key or name. Page with window " +
    "(offset, limit; hasMore says whether rows remain). uniqueId values are numbers (shown as " +
    'prefix-number, e.g. LYD-12); filters take 12 or "LYD-12".',
  input: z.object({
    databaseId: Uuid,
    viewId: z.string().min(1).optional().describe("A saved view's id or name."),
    view: z
      .object({ type: ViewType.default("table"), config: ViewConfigPatch.default({}) })
      .optional(),
    window: ViewWindow.default({ offset: 0, limit: 100 }),
    today: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The caller's local date for relative date filters. Default: the server's."),
    timeZone: z
      .string()
      .refine(isTimeZone, "Not an IANA time zone")
      .optional()
      .describe(
        "The caller's IANA time zone, e.g. Europe/Copenhagen: the days created and updated times " +
          "are filtered and grouped by. Default: UTC, or a folder's own device's.",
      ),
  }),
  output: ViewResult,
  scopes: ["docs:read"],
  rest: { method: "POST", path: "/databases/{databaseId}/query" },
  mcp: { name: "query_database", title: "Query database" },
  cli: { command: ["db", "query"], args: ["databaseId"] },
});

export const databaseAddProperty = defineOperation({
  id: "database.addProperty",
  summary: "Add a database property",
  description:
    "Adds a property. key defaults to the name (the frontmatter key in a folder). A relation " +
    "turns values rows already hold under its key that are [[links]] to pages of the related " +
    "database into those pages. A two-way relation also adds the synced property on the " +
    "related database (config.relation.reversePropertyId is its id) and fills both sides with " +
    "every link either side holds. A uniqueId (config.prefix, e.g. LYD) numbers " +
    'the existing rows in creation order; its key may not be "id".',
  input: z.object({
    databaseId: Uuid,
    id: Uuid.optional(),
    name: z.string().trim().min(1).max(200),
    type: PropertyType,
    key: NewPropertyKey.optional(),
    config: PropertyConfigInput.default({}),
    reverseName: z.string().trim().min(1).max(200).optional().describe("Two-way relations."),
    ...placement,
  }),
  recorded: ["siblings"],
  output: DatabaseProperty,
  ...write,
  emits: ["database.changed", "doc.propertiesChanged"],
  destructive: false,
  idempotent: false,
  rest: { method: "POST", path: "/databases/{databaseId}/properties" },
  mcp: { none: "change_database_schema adds properties." },
  cli: { command: ["db", "prop", "add"], args: ["databaseId", "name", "type"] },
});

export const databaseRenameProperty = defineOperation({
  id: "database.renameProperty",
  summary: "Rename a database property",
  description:
    "Changes the display name only; the frontmatter key and row values stay (use " +
    "database.updateProperty with key to rename the key).",
  input: z.object({ id: Uuid, name: z.string().trim().min(1).max(200) }),
  output: DatabaseProperty,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-properties/{id}/rename" },
  mcp: { none: "change_database_schema renames properties." },
  cli: { command: ["db", "prop", "rename"], args: ["id", "name"] },
});

export const databaseUpdateProperty = defineOperation({
  id: "database.updateProperty",
  summary: "Update a database property",
  description:
    "Replaces the property's configuration and/or its key. A new key moves every row's value " +
    "to it (one undo step). Making a relation two-way creates the synced property on the " +
    "related database, or takes config.relation.reversePropertyId (a relation of that " +
    "database to this one) as it, and fills both sides with every link either side holds.",
  input: z.object({
    id: Uuid,
    key: NewPropertyKey.optional(),
    config: PropertyConfigInput.optional(),
    exact,
  }),
  output: DatabaseProperty,
  ...write,
  destructive: false,
  idempotent: true,
  emits: ["database.changed", "doc.propertiesChanged"],
  rest: { method: "PATCH", path: "/database-properties/{id}" },
  mcp: { none: "change_database_schema changes properties." },
  cli: { command: ["db", "prop", "update"], args: ["id"] },
});

export const databaseChangePropertyType = defineOperation({
  id: "database.changePropertyType",
  summary: "Change a property's type",
  description:
    "Changes the type and converts every row's value (see the conversion table in the docs). " +
    "convert: false keeps the values as they are.",
  input: z.object({
    id: Uuid,
    type: PropertyType,
    config: PropertyConfigInput.optional(),
    convert: z.boolean().default(true),
    exact,
    key: PropertyKeyName.optional().describe("With exact: the key it had."),
  }),
  output: z.object({ property: DatabaseProperty, converted: z.number().int().min(0) }),
  ...write,
  destructive: false,
  idempotent: true,
  emits: ["database.changed", "doc.propertiesChanged"],
  rest: { method: "POST", path: "/database-properties/{id}/type" },
  mcp: { none: "change_database_schema changes a property's type." },
  cli: { command: ["db", "prop", "type"], args: ["id", "type"] },
});

export const databaseMoveProperty = defineOperation({
  id: "database.moveProperty",
  summary: "Reorder a database property",
  input: z.object({ id: Uuid, ...placement }),
  recorded: ["siblings"],
  output: DatabaseProperty,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-properties/{id}/move" },
  mcp: { none: "Order is changed in the app." },
  cli: { command: ["db", "prop", "mv"], args: ["id"] },
});

export const databaseDeleteProperty = defineOperation({
  id: "database.deleteProperty",
  summary: "Delete a database property",
  description:
    "Moves the property to the trash. Row values stay in the documents' properties, so " +
    "restoring it brings them back. Deleting one side of a two-way relation makes the other " +
    "side one-way.",
  input: z.object({ id: Uuid }),
  output: DatabaseProperty,
  ...write,
  destructive: true,
  idempotent: true,
  rest: { method: "DELETE", path: "/database-properties/{id}" },
  mcp: { none: "change_database_schema removes properties." },
  cli: { command: ["db", "prop", "rm"], args: ["id"] },
});

export const databaseRestoreProperty = defineOperation({
  id: "database.restoreProperty",
  summary: "Restore a database property",
  description:
    "Brings a deleted property back. Restoring one side of a two-way relation pairs it again: " +
    "both sides then hold every link either side holds.",
  input: z.object({ id: Uuid }),
  output: DatabaseProperty,
  ...write,
  emits: ["database.changed", "doc.propertiesChanged"],
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-properties/{id}/restore" },
  mcp: { none: "Restoring is done in the app; undo_session reverts an agent's own changes." },
  cli: { command: ["db", "prop", "restore"], args: ["id"] },
});

const OptionInput = SelectOption.extend({ id: Uuid.optional() });

export const databaseAddOption = defineOperation({
  id: "database.addOption",
  summary: "Add a select option",
  input: z.object({
    propertyId: Uuid,
    option: OptionInput,
    index: z.number().int().min(0).optional().describe("Default: last."),
  }),
  output: DatabaseProperty,
  ...write,
  destructive: false,
  idempotent: false,
  rest: { method: "POST", path: "/database-properties/{propertyId}/options" },
  mcp: {
    none: "change_database_schema sets a property's options; write_database_rows adds new ones.",
  },
  cli: { command: ["db", "option", "add"], args: ["propertyId"] },
});

export const databaseUpdateOption = defineOperation({
  id: "database.updateOption",
  summary: "Rename or recolour a select option",
  description:
    "Rows store the option's name, so renaming rewrites the rows that use it (one undo step).",
  input: z.object({
    propertyId: Uuid,
    optionId: Uuid,
    name: z.string().trim().min(1).max(200).optional(),
    color: SelectOption.shape.color.optional(),
    group: SelectOption.shape.group,
  }),
  output: z.object({ property: DatabaseProperty, rewritten: z.number().int().min(0) }),
  ...write,
  destructive: false,
  idempotent: true,
  emits: ["database.changed", "doc.propertiesChanged"],
  rest: { method: "PATCH", path: "/database-properties/{propertyId}/options/{optionId}" },
  mcp: { none: "change_database_schema sets a property's options." },
  cli: { command: ["db", "option", "update"], args: ["propertyId", "optionId"] },
});

export const databaseMoveOption = defineOperation({
  id: "database.moveOption",
  summary: "Reorder a select option",
  input: z.object({ propertyId: Uuid, optionId: Uuid, index: z.number().int().min(0) }),
  output: DatabaseProperty,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-properties/{propertyId}/options/{optionId}/move" },
  mcp: { none: "Order is changed in the app." },
  cli: { command: ["db", "option", "mv"], args: ["propertyId", "optionId", "index"] },
});

export const databaseDeleteOption = defineOperation({
  id: "database.deleteOption",
  summary: "Delete a select option",
  description: "Removes the option and clears it from every row that uses it (one undo step).",
  input: z.object({ propertyId: Uuid, optionId: Uuid }),
  output: z.object({ property: DatabaseProperty, rewritten: z.number().int().min(0) }),
  ...write,
  destructive: true,
  idempotent: true,
  emits: ["database.changed", "doc.propertiesChanged"],
  rest: { method: "DELETE", path: "/database-properties/{propertyId}/options/{optionId}" },
  mcp: { none: "change_database_schema sets a property's options." },
  cli: { command: ["db", "option", "rm"], args: ["propertyId", "optionId"] },
});

export const databaseCreateView = defineOperation({
  id: "database.createView",
  summary: "Create a database view",
  input: z.object({
    databaseId: Uuid,
    id: Uuid.optional(),
    name: z.string().trim().min(1).max(200),
    type: ViewType,
    config: ViewConfig.default(ViewConfig.parse({})),
    ...placement,
  }),
  recorded: ["siblings"],
  output: DatabaseView,
  ...write,
  destructive: false,
  idempotent: false,
  rest: { method: "POST", path: "/databases/{databaseId}/views" },
  mcp: { none: "change_database_views adds views." },
  cli: { command: ["db", "view", "add"], args: ["databaseId", "name", "type"] },
});

export const databaseRenameView = defineOperation({
  id: "database.renameView",
  summary: "Rename a database view",
  input: z.object({ id: Uuid, name: z.string().trim().min(1).max(200) }),
  output: DatabaseView,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-views/{id}/rename" },
  mcp: { none: "change_database_views renames views." },
  cli: { command: ["db", "view", "rename"], args: ["id", "name"] },
});

export const databaseDuplicateView = defineOperation({
  id: "database.duplicateView",
  summary: "Duplicate a database view",
  description: "Copies a view right after itself. The name defaults to “<name> copy”.",
  input: z.object({
    id: Uuid,
    newId: Uuid.optional(),
    name: z.string().trim().min(1).max(200).optional(),
    sortKey: SortKey.optional(),
    siblings: Rekeyed.optional(),
  }),
  recorded: ["siblings"],
  output: DatabaseView,
  ...write,
  destructive: false,
  idempotent: false,
  rest: { method: "POST", path: "/database-views/{id}/duplicate" },
  mcp: { none: "change_database_views adds views." },
  cli: { command: ["db", "view", "dup"], args: ["id"] },
});

export const databaseMoveView = defineOperation({
  id: "database.moveView",
  summary: "Reorder a database view",
  description: "The first view opens by default (and is what a plain embed shows).",
  input: z.object({ id: Uuid, ...placement }),
  recorded: ["siblings"],
  output: DatabaseView,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-views/{id}/move" },
  mcp: { none: "Order is changed in the app." },
  cli: { command: ["db", "view", "mv"], args: ["id"] },
});

export const databaseUpdateView = defineOperation({
  id: "database.updateView",
  summary: "Update a database view",
  description:
    "Changes the view's type and/or replaces the given top-level config fields (filter, sorts, " +
    "groupBy, subGroupBy, columns, limit, summaries, layout); fields not given stay.",
  input: z.object({
    id: Uuid,
    type: ViewType.optional(),
    config: ViewConfigPatch.default({}),
  }),
  output: DatabaseView,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "PATCH", path: "/database-views/{id}" },
  mcp: { none: "change_database_views changes views." },
  cli: { command: ["db", "view", "update"], args: ["id"] },
});

export const databaseDeleteView = defineOperation({
  id: "database.deleteView",
  summary: "Delete a database view",
  input: z.object({ id: Uuid }),
  output: DatabaseView,
  ...write,
  destructive: true,
  idempotent: true,
  rest: { method: "DELETE", path: "/database-views/{id}" },
  mcp: { none: "change_database_views removes views." },
  cli: { command: ["db", "view", "rm"], args: ["id"] },
});

export const databaseRestoreView = defineOperation({
  id: "database.restoreView",
  summary: "Restore a database view",
  input: z.object({ id: Uuid }),
  output: DatabaseView,
  ...write,
  destructive: false,
  idempotent: true,
  rest: { method: "POST", path: "/database-views/{id}/restore" },
  mcp: { none: "Restoring is done in the app; undo_session reverts an agent's own changes." },
  cli: { command: ["db", "view", "restore"], args: ["id"] },
});

// Rows (rows are documents; these run doc.* operations and database.setValues)

// Values by property id. Each type's encoding is in the docs (`docs` of @lydie/contract,
// "Database values"); relation values are document ids, person values user ids.
export const RowValues = z.record(Uuid, PropertyValue);

export const databaseCreateRow = defineOperation({
  id: "database.createRow",
  summary: "Create a database row",
  description:
    "Creates a row (a document under the database). Values implied by the view's filter and by " +
    "the group (group/subGroup keys) are filled in, as in Notion; values override them. With " +
    "templateId, the template's properties and body are copied first. uniqueId properties get " +
    'the next number unless values gives one (12 or "LYD-12").',
  input: z.object({
    databaseId: Uuid,
    id: Uuid.optional(),
    title: Title.default("Untitled"),
    values: RowValues.default({}),
    viewId: Uuid.optional(),
    group: GroupKey.optional(),
    subGroup: GroupKey.optional(),
    templateId: Uuid.optional(),
    afterId: Uuid.optional(),
    beforeId: Uuid.optional(),
  }),
  output: Document,
  scopes: ["docs:write"],
  destructive: false,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/rows" },
  mcp: { none: "write_database_rows creates rows." },
  cli: { command: ["db", "row", "add"], args: ["databaseId", "title"] },
  ui: { commandPalette: { title: "New row", group: "Database" } },
});

const RowUpdate = z.object({
  rowId: Uuid,
  set: RowValues.default({}),
  unset: z.array(Uuid).default([]),
  linkTargets: LinkTargets.optional(),
});

export const databaseSetValues = defineOperation({
  id: "database.setValues",
  summary: "Set row values",
  description:
    "Sets property values on one or many rows in one step: rowIds with set/unset applies the " +
    "same values to every row; updates gives each row its own. Values are checked against the " +
    "property type. An option is found by its name whatever the case and outer spaces, or by a name " +
    "it had before; a name no option has becomes one (addedOptions). A two-way relation's other side gets " +
    "the links added and loses the ones removed, and a page this writes that the other side " +
    "lacks is added there too (writing the same value repairs it). " +
    'uniqueId values are positive whole numbers: pass 12 or "LYD-12".',
  input: z
    .object({
      databaseId: Uuid,
      rowIds: z.array(Uuid).max(10_000).optional(),
      set: RowValues.default({}),
      unset: z.array(Uuid).default([]),
      updates: z.array(RowUpdate).max(10_000).optional(),
      exact: z
        .boolean()
        .default(false)
        .describe(
          "Write the values as given: no type checks, no new options, no two-way relation " +
            "updates. Undo uses it to restore earlier values exactly.",
        ),
      newOptions: z
        .record(Uuid, z.array(SelectOption))
        .optional()
        .describe("Options this call adds (recorded by the client so replays mint the same ids)."),
    })
    .refine((v) => (v.rowIds === undefined) !== (v.updates === undefined), {
      message: "Pass exactly one of `rowIds` or `updates`",
    }),
  output: z.object({ updated: z.array(Uuid), addedOptions: AddedOptions }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  emits: ["doc.propertiesChanged", "database.changed"],
  rest: { method: "PATCH", path: "/databases/{databaseId}/rows" },
  mcp: { none: "write_database_rows sets row values." },
  cli: { command: ["db", "row", "set"], args: ["databaseId"] },
});

export const databasePressButton = defineOperation({
  id: "database.pressButton",
  summary: "Press a button",
  description:
    "Runs a button property's actions on one row, in one step: values set on the row or the rows " +
    "it links to, rows added in a database. Automations those changes set off run too.",
  input: z.object({
    propertyId: Uuid.describe("The button property."),
    rowId: Uuid.describe("The row it is pressed on."),
  }),
  output: z.object({
    changed: z.array(Uuid).describe("Rows whose values changed."),
    created: z.array(Uuid).describe("Rows added."),
  }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/database-rows/{rowId}/press" },
  mcp: { none: "Buttons are pressed in the app; write_database_rows sets the same values." },
  cli: { command: ["db", "row", "press"], args: ["rowId", "propertyId"] },
});

export const databaseMoveRow = defineOperation({
  id: "database.moveRow",
  summary: "Move a database row",
  description:
    "Places a row after/before another (the manual order every unsorted view shows) and, with " +
    "group/subGroup and a grouped viewId, moves it to that group by setting the grouped property.",
  input: z.object({
    rowId: Uuid,
    viewId: Uuid.optional(),
    afterId: Uuid.optional(),
    beforeId: Uuid.optional(),
    group: GroupKey.optional(),
    subGroup: GroupKey.optional(),
    fromGroup: GroupKey.optional().describe("The group it was in (list-valued groups)."),
    fromSubGroup: GroupKey.optional(),
  }),
  output: Document,
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/database-rows/{rowId}/move" },
  mcp: { none: "Order is changed in the app." },
  cli: { command: ["db", "row", "mv"], args: ["rowId"] },
});

export const databaseDuplicateRows = defineOperation({
  id: "database.duplicateRows",
  summary: "Duplicate database rows",
  description: "Copies rows (title, values and body), each right after its original.",
  input: z.object({
    databaseId: Uuid,
    rowIds: z.array(Uuid).min(1).max(1000),
    ids: z.array(Uuid).optional().describe("Client-minted ids for the copies, in order."),
  }),
  output: z.object({ rows: z.array(Document) }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/rows/duplicate" },
  mcp: { none: "write_database_rows creates rows." },
  cli: { command: ["db", "row", "dup"], args: ["databaseId"] },
});

export const databaseDeleteRows = defineOperation({
  id: "database.deleteRows",
  summary: "Delete database rows",
  description: "Moves rows to the trash (as doc.delete). Relations to them hide until restored.",
  input: z.object({ databaseId: Uuid, rowIds: z.array(Uuid).min(1).max(10_000) }),
  output: z.object({ deletedIds: z.array(Uuid), deletedAt: Timestamp.nullable() }),
  scopes: ["docs:write"],
  destructive: true,
  idempotent: true,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/rows/delete" },
  mcp: { none: "write_database_rows deletes rows." },
  cli: { command: ["db", "row", "rm"], args: ["databaseId"] },
});

export const databaseRestoreRows = defineOperation({
  id: "database.restoreRows",
  summary: "Restore database rows",
  input: z.object({ databaseId: Uuid, rowIds: z.array(Uuid).min(1).max(10_000) }),
  output: z.object({ restoredIds: z.array(Uuid) }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/rows/restore" },
  mcp: { none: "Restoring is done in the app; undo_session reverts an agent's own changes." },
  cli: { command: ["db", "row", "restore"], args: ["databaseId"] },
});

// Agent-level tools: each runs the fine-grained operations above in one step (composite), so
// undo, history and events are theirs. Properties and views are named by id, key or name.

const PropertyRef = PropertyReference;
const ViewRef = z
  .string()
  .min(1)
  .meta({ id: "ViewRef", description: "A view's id or name (case-insensitive)." });
const RowRef = z
  .string()
  .min(1)
  .max(64)
  .meta({ id: "RowRef", description: 'A row\'s id or unique id ("LYD-12").' });

export const WrittenRow = z.object({
  id: Uuid,
  title: z.string(),
  uniqueId: z.string().nullable().describe('e.g. "LYD-12"; null without a uniqueId property.'),
  action: z.enum(["created", "updated", "deleted"]),
});
export type WrittenRow = z.infer<typeof WrittenRow>;

export const DatabaseOutline = z
  .object({
    id: Uuid,
    properties: z.array(
      z.object({ id: Uuid, name: z.string(), type: PropertyType, key: z.string() }),
    ),
    views: z.array(z.object({ id: Uuid, name: z.string(), type: ViewType })),
  })
  .meta({ id: "DatabaseOutline", description: "A database's properties and views, in order." });
export type DatabaseOutline = z.infer<typeof DatabaseOutline>;

export const databaseWriteRows = defineOperation({
  id: "database.writeRows",
  summary: "Write database rows",
  description:
    "Creates, updates and deletes rows in one step. A row without id is created; with id it is " +
    "updated (title renames it); delete: true moves it to the trash. values are keyed by property " +
    "id, frontmatter key or name; relation values are row ids; select values are option names " +
    '(any case; new names become options: addedOptions); uniqueId values are numbers (pass 12 or "LYD-12"; new rows ' +
    "get the next number). unset clears properties. markdown sets the row's page content.",
  input: z.object({
    databaseId: Uuid,
    rows: z
      .array(
        z.object({
          id: RowRef.optional().describe("An existing row to update or delete."),
          title: Title.optional(),
          values: z.record(z.string(), PropertyValue).default({}),
          unset: z.array(PropertyRef).default([]),
          markdown: z.string().optional().describe("The row's body; replaces the current one."),
          delete: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(1000),
  }),
  output: z.object({
    rows: z.array(WrittenRow).describe("One per input row, in order."),
    addedOptions: AddedOptions,
  }),
  scopes: ["docs:write"],
  destructive: true,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/rows/write" },
  mcp: { name: "write_database_rows", title: "Write database rows", outputSchema: true },
  cli: { command: ["db", "rows", "write"], args: ["databaseId"] },
});

export const databaseChangeSchema = defineOperation({
  id: "database.changeSchema",
  summary: "Change a database's properties",
  description:
    "Adds, changes and removes properties in one step. update can rename (name), change the type " +
    "(values are converted), the frontmatter key or the config (options, relation, number " +
    "format, formula expression; a button's actions are set in the app). Removed properties " +
    "keep their values in the rows.",
  input: z.object({
    databaseId: Uuid,
    add: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          type: PropertyType,
          key: NewPropertyKey.optional(),
          config: PropertyConfigAgentInput.optional(),
        }),
      )
      .default([]),
    update: z
      .array(
        z.object({
          property: PropertyRef,
          name: z.string().trim().min(1).max(200).optional(),
          type: PropertyType.optional(),
          key: NewPropertyKey.optional(),
          config: PropertyConfigAgentInput.optional(),
        }),
      )
      .default([]),
    remove: z.array(PropertyRef).default([]),
  }),
  output: DatabaseOutline.extend({
    renamedOptions: z
      .array(z.object({ property: z.string(), from: z.string(), to: z.string() }))
      .optional()
      .describe("Options that got another name, in rows and filters too. Absent when none did."),
  }).meta({ id: "ChangedSchema", description: "A database's properties and views, in order." }),
  scopes: ["docs:write"],
  destructive: true,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/schema" },
  mcp: { name: "change_database_schema", title: "Change database properties" },
  cli: { command: ["db", "schema"], args: ["databaseId"] },
});

export const databaseChangeViews = defineOperation({
  id: "database.changeViews",
  summary: "Change a database's views",
  description:
    "Adds, changes and removes views in one step. config is merged into the view's config " +
    "(filter, sorts, groupBy, columns, …; properties by id, key or name); see get_database for " +
    "the current values.",
  input: z.object({
    databaseId: Uuid,
    add: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          type: ViewType,
          config: ViewConfigPatch.optional(),
        }),
      )
      .default([]),
    update: z
      .array(
        z.object({
          view: ViewRef,
          name: z.string().trim().min(1).max(200).optional(),
          type: ViewType.optional(),
          config: ViewConfigPatch.optional(),
        }),
      )
      .default([]),
    remove: z.array(ViewRef).default([]),
  }),
  output: DatabaseOutline,
  scopes: ["docs:write"],
  destructive: true,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/databases/{databaseId}/views/change" },
  mcp: { name: "change_database_views", title: "Change database views" },
  cli: { command: ["db", "views"], args: ["databaseId"] },
});
