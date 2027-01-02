// Automations and buttons (LYD-501): rules a collection keeps, carried out as operations.
//
// Not a mechanism of their own. An automation is part of a collection's config; when an operation
// adds a page to the collection or changes a value of one of its pages, the runtime runs the
// automation's actions as further steps of that same operation (`database.setValues`,
// `database.createRow`): one transaction, one undo step, the same actor, logged and replayed like
// any step. A button property runs the same actions when it is pressed (`database.pressButton`).
//
// This module resolves rules as people and agents write them (properties by id, key or name) to
// what is stored, decides which automations a change sets off, and works out the operations an
// action stands for. The runtime (`runtime.ts`) queues and runs them.
import {
  checkValue,
  convertValue,
  isStoredType,
  isUuid,
  LydieError,
  MAX_AUTOMATIONS,
  operatorsFor,
  ownValue,
  withOptionNames,
} from "@lydie/contract";
import type {
  Automation,
  AutomationAction,
  AutomationInput,
  AutomationTrigger,
  AutomationValue,
  DatabaseProperty,
  Document,
  PropertyType,
  PropertyValue,
} from "@lydie/contract";

import type { DbRead } from "../ports.ts";
import { resolver } from "./refs.ts";
import { cellValue, matchCondition } from "./view.ts";
import type { RowDoc, ViewContext } from "./view.ts";

// How many automations deep a chain may go: a change an automation makes may set off others, and
// theirs others, up to this; past it the chain stops (recorded on the operation, not thrown).
export const MAX_AUTOMATION_DEPTH = 3;

// The key under which the runtime pins what automations did into an operation's logged input
// (outside the input schema). `by`: a step an automation or a button took. `ran`: the step's
// changes were offered to the collection's automations on the device that made it, so a replay
// of the log (the hosted core applying an upload) does not run them again: their steps are in
// the log. `stopped`: automations the step would have set off, past the depth limit.
export const AUTOMATION_KEY = "automation";

export type AutomationBy = { kind: "automation" | "button"; id: string; name: string };
export type AutomationMark = {
  by?: AutomationBy;
  ran?: true;
  stopped?: { id: string; name: string }[];
};

// What an operation reports when it adds a page to a collection or changes a page's values.
export type RowChange = {
  databaseId: string;
  rowId: string;
  // A page that joined the collection (created in it or moved into it).
  added?: boolean;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
};

export function automationMarkOf(input: unknown): AutomationMark | null {
  const mark = (input as Record<string, unknown> | null)?.[AUTOMATION_KEY];
  if (!mark || typeof mark !== "object") return null;
  const m = mark as Record<string, unknown>;
  const by = m.by as Record<string, unknown> | undefined;
  return {
    ...(by &&
    (by.kind === "automation" || by.kind === "button") &&
    typeof by.id === "string" &&
    typeof by.name === "string"
      ? { by: { kind: by.kind, id: by.id, name: by.name } }
      : {}),
    ...(m.ran === true ? { ran: true as const } : {}),
  };
}

type Prop = Pick<DatabaseProperty, "id" | "name" | "key" | "type" | "config" | "databaseId">;

// Properties of another collection, by its id (addPage, relations).
export type LoadProperties = (databaseId: string) => Promise<readonly Prop[] | null>;

// Types whose value can be copied from the page that set an action off.
const COPYABLE = new Set<PropertyType>([
  "title",
  "createdTime",
  "updatedTime",
  "createdBy",
  "updatedBy",
]);

function propertyFinder(properties: readonly Prop[]) {
  const find = resolver(properties as Prop[], "property");
  // An id passes through when the property is gone (an older config put back by undo): the
  // action skips it when it runs.
  return (ref: string): Prop | string => {
    if (isUuid(ref) && !properties.some((p) => p.id === ref)) return ref;
    return find(ref);
  };
}

function fail(message: string): never {
  throw new LydieError("invalid_input", message);
}

// One value an action writes into `target`, checked against its type.
function resolveValue(
  value: AutomationValue,
  target: Prop,
  source: (ref: string) => Prop | string,
): AutomationValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    const check = checkValue(target, value);
    if (!check.ok) fail(`${target.name}: ${check.message}`);
    return withOptionNames(target, check.value);
  }
  if ("now" in value || "today" in value) {
    if (target.type !== "date") fail(`${target.name}: only a date can be set to a day`);
    return value;
  }
  if ("me" in value) {
    if (target.type !== "person" && target.type !== "text") {
      fail(`${target.name}: only a person can be set to whoever made the change`);
    }
    return value;
  }
  if ("add" in value) {
    if (target.type !== "number") fail(`${target.name}: only a number can be added to`);
    return value;
  }
  const from = source(value.copy);
  if (typeof from !== "string" && !isStoredType(from.type) && !COPYABLE.has(from.type)) {
    fail(`${from.name} (${from.type}) has no value to copy`);
  }
  return { copy: typeof from === "string" ? from : from.id };
}

function resolveValues(
  values: Record<string, AutomationValue>,
  targets: readonly Prop[],
  source: (ref: string) => Prop | string,
): Record<string, AutomationValue> {
  const find = propertyFinder(targets);
  const out: Record<string, AutomationValue> = {};
  for (const [ref, value] of Object.entries(values)) {
    const p = find(ref);
    if (typeof p === "string") {
      out[p] = value;
      continue;
    }
    if (!isStoredType(p.type) || p.type === "uniqueId") {
      fail(`${p.name} (${p.type}) cannot be set by an action`);
    }
    out[p.id] = resolveValue(value, p, source);
  }
  return out;
}

// Actions with every property named by its id and every value checked against its property: a
// button's (database.updateProperty) or an automation's (database.update). `properties`: the
// collection the actions run from.
export async function resolveActions(
  actions: readonly AutomationAction[],
  properties: readonly Prop[],
  load: LoadProperties,
): Promise<AutomationAction[]> {
  const source = propertyFinder(properties);
  const out: AutomationAction[] = [];
  for (const action of actions) {
    if (action.type === "setValues") {
      if (!action.on || action.on === "page") {
        out.push({ ...action, values: resolveValues(action.values, properties, source) });
        continue;
      }
      const relation = source(action.on.relationPropertyId);
      if (typeof relation === "string") {
        out.push(action);
        continue;
      }
      const target = relation.config.relation?.databaseId;
      if (relation.type !== "relation" || !target) {
        fail(`${relation.name} is not a relation: linked pages are reached through one`);
      }
      const targets = (await load(target)) ?? fail(`${relation.name} links to no collection`);
      out.push({
        ...action,
        on: { relationPropertyId: relation.id },
        values: resolveValues(action.values, targets, source),
      });
      continue;
    }
    const targets = (await load(action.databaseId)) ?? fail("No collection to add the page to");
    let linkBack = action.linkBack;
    if (linkBack !== undefined) {
      const p = propertyFinder(targets)(linkBack);
      if (typeof p !== "string") {
        const from = properties[0]?.databaseId;
        if (p.type !== "relation" || (from && p.config.relation?.databaseId !== from)) {
          fail(`${p.name} is not a relation to this collection`);
        }
        linkBack = p.id;
      }
    }
    out.push({
      ...action,
      ...(action.values ? { values: resolveValues(action.values, targets, source) } : {}),
      ...(linkBack !== undefined ? { linkBack } : {}),
    });
  }
  return out;
}

function resolveTrigger(
  { trigger, enabled }: AutomationInput,
  properties: readonly Prop[],
): AutomationTrigger {
  if (trigger.type === "pageAdded") return trigger;
  const p = propertyFinder(properties)(trigger.propertyId);
  if (typeof p === "string") return { ...trigger, propertyId: p };
  // One that is off may wait for what its property can no longer be (its type changed).
  if (enabled === false) return { ...trigger, propertyId: p.id };
  if (!isStoredType(p.type))
    fail(`${p.name} (${p.type}) is computed: it does not change by itself`);
  if (trigger.to && !operatorsFor(p.type).includes(trigger.to.op)) {
    fail(`${p.name}: "${trigger.to.op}" does not apply to a ${p.type}`);
  }
  if (trigger.to?.value !== undefined) {
    const to = { ...trigger.to, value: withOptionNames(p, trigger.to.value) };
    return { ...trigger, propertyId: p.id, to };
  }
  return { ...trigger, propertyId: p.id };
}

// A collection's automations as stored: ids for every reference, values checked.
export async function resolveAutomations(
  automations: readonly AutomationInput[],
  properties: readonly Prop[],
  load: LoadProperties,
): Promise<Automation[]> {
  if (automations.length > MAX_AUTOMATIONS) fail(`At most ${MAX_AUTOMATIONS} automations`);
  const ids = new Set<string>();
  const out: Automation[] = [];
  for (const a of automations) {
    if (ids.has(a.id)) fail(`Two automations have the id ${a.id}`);
    ids.add(a.id);
    try {
      out.push({
        id: a.id,
        name: a.name,
        enabled: a.enabled ?? true,
        trigger: resolveTrigger(a, properties),
        actions: await resolveActions(a.actions, properties, load),
      });
    } catch (error) {
      if (!(error instanceof LydieError)) throw error;
      throw new LydieError(error.code, `Automation "${a.name}": ${error.message}`, {
        ...(error.hint ? { hint: error.hint } : {}),
      });
    }
  }
  return out;
}

// Whether a change sets an automation off.
export function triggers(
  automation: Automation,
  change: RowChange,
  properties: readonly DatabaseProperty[],
  ctx: Pick<ViewContext, "me" | "now" | "today">,
): boolean {
  const trigger = automation.trigger;
  if (trigger.type === "pageAdded") return change.added === true;
  const p = properties.find((x) => x.id === trigger.propertyId);
  if (!p || !isStoredType(p.type)) return false;
  if (
    JSON.stringify(ownValue(change.before, p.key) ?? null) ===
    JSON.stringify(ownValue(change.after, p.key) ?? null)
  ) {
    return false;
  }
  if (!trigger.to) return true;
  const row: RowDoc = {
    id: change.rowId,
    title: "",
    sortKey: "",
    properties: change.after,
    createdAt: "",
    updatedAt: "",
  };
  // Every linked page counts as live here: a change is matched by what it stored.
  const links = p.type === "relation" ? cellValue(row, p) : null;
  return matchCondition(row, p, trigger.to.op, trigger.to.value, {
    ...ctx,
    properties,
    related: new Map(Array.isArray(links) ? links.map((id: string) => [id, row]) : []),
    targets: new Map(),
  });
}

export type ActionContext = {
  tx: DbRead;
  // When it runs (the transaction's timestamp): what { now } and { today } read, as the device's
  // local date and time.
  now: string;
  // The person behind the change, for { me }.
  me: string | null;
  // Runs a step of the operation (logged, journaled, undone with it).
  exec(op: string, input: unknown): Promise<unknown>;
};

export type ActionSource = { properties: readonly DatabaseProperty[]; row: Document };

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTime = (d: Date) => `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function shifted(base: Date, amount: number, unit: "day" | "week" | "month" | "year"): Date {
  const d = new Date(base);
  if (unit === "day" || unit === "week") {
    d.setDate(d.getDate() + amount * (unit === "week" ? 7 : 1));
    return d;
  }
  // As `addMonths`, in the device's time.
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + amount * (unit === "year" ? 12 : 1));
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d;
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];

// The value of a property of the page that set the action off.
function sourceValue(
  source: ActionSource,
  id: string,
): { value: PropertyValue; type: PropertyType } | null {
  const p = source.properties.find((x) => x.id === id);
  if (!p) return null;
  const row = source.row;
  switch (p.type) {
    case "title":
      return { value: row.title, type: "text" };
    case "createdTime":
      return { value: row.createdAt, type: "date" };
    case "updatedTime":
      return { value: row.updatedAt, type: "date" };
    case "createdBy":
    case "updatedBy": {
      // A person's ref is their id; an agent's ends with the person it acts for.
      const ref = (p.type === "createdBy" ? row.createdBy : row.updatedBy) ?? null;
      const user = !ref
        ? null
        : ref.startsWith("agent:")
          ? (ref.split(":").at(-1) ?? null)
          : ref.startsWith("system:")
            ? null
            : ref;
      return { value: user ? [user] : null, type: "person" };
    }
  }
  if (!isStoredType(p.type)) return null;
  return { value: (ownValue(row.properties, p.key) ?? null) as PropertyValue, type: p.type };
}

// What an action writes into `p` on `target` (null: clear it). undefined: leave it alone.
function valueFor(
  spec: AutomationValue,
  p: DatabaseProperty,
  target: Document | null,
  source: ActionSource,
  ctx: ActionContext,
): PropertyValue | undefined {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) return spec;
  const now = new Date(ctx.now);
  if ("now" in spec) return p.config.includeTime ? localDateTime(now) : localDate(now);
  if ("today" in spec) return localDate(shifted(now, spec.amount ?? 0, spec.unit ?? "day"));
  if ("me" in spec) {
    if (!ctx.me) return undefined;
    return p.type === "person" ? [ctx.me] : ctx.me;
  }
  if ("add" in spec) {
    const current = Number(ownValue(target?.properties, p.key) ?? 0);
    return (Number.isFinite(current) ? current : 0) + spec.add;
  }
  const copied = sourceValue(source, spec.copy);
  if (!copied) return undefined;
  if (copied.type === p.type) return copied.value;
  return convertValue(copied.value, copied.type, p.type);
}

function valuesFor(
  values: Record<string, AutomationValue>,
  properties: readonly DatabaseProperty[],
  target: Document | null,
  source: ActionSource,
  ctx: ActionContext,
): { set: Record<string, PropertyValue>; unset: string[] } {
  const set: Record<string, PropertyValue> = {};
  const unset: string[] = [];
  for (const [id, spec] of Object.entries(values)) {
    // A property deleted since the rule was written is left out.
    const p = properties.find((x) => x.id === id);
    if (!p || !isStoredType(p.type) || p.type === "uniqueId") continue;
    const value = valueFor(spec, p, target, source, ctx);
    if (value === undefined) continue;
    const current = ownValue(target?.properties, p.key) ?? null;
    if (JSON.stringify(value) === JSON.stringify(current)) continue;
    if (value === null || (Array.isArray(value) && value.length === 0)) {
      if (target && Object.hasOwn(target.properties, p.key)) unset.push(id);
    } else set[id] = value;
  }
  return { set, unset };
}

// "Follow up: {Name}" with the page's values put in.
export function titleFrom(template: string, source: ActionSource): string {
  return template.replace(/\{([^{}]+)\}/g, (whole, ref: string) => {
    const lower = ref.trim().toLowerCase();
    const p =
      source.properties.find((x) => x.name.toLowerCase() === lower) ??
      source.properties.find((x) => x.key.toLowerCase() === lower);
    if (!p) return whole;
    const v = sourceValue(source, p.id)?.value;
    if (v === null || v === undefined) return "";
    return Array.isArray(v) ? v.join(", ") : String(v);
  });
}

async function liveRows(tx: DbRead, ids: readonly string[], databaseId: string) {
  const unique = [...new Set(ids)];
  const docs = tx.docs.getMany
    ? await tx.docs.getMany(unique)
    : (await Promise.all(unique.map((id) => tx.docs.get(id)))).filter((d) => d !== null);
  return docs.filter((d): d is Document => !!d && !d.deletedAt && d.parentId === databaseId);
}

async function liveCollection(
  tx: DbRead,
  id: string,
  workspaceId: string,
): Promise<DatabaseProperty[] | null> {
  const database = await tx.databases?.get(id);
  if (!database || database.deletedAt || database.workspaceId !== workspaceId) return null;
  const doc = await tx.docs.get(id);
  if (!doc || doc.deletedAt) return null;
  return tx.databases!.properties(id);
}

// Runs actions for one page as steps of the current operation. What they refer to that is gone
// (a deleted property, a collection in the trash) is skipped; values are checked by the steps.
export async function runActions(
  actions: readonly AutomationAction[],
  source: ActionSource,
  ctx: ActionContext,
): Promise<{ changed: string[]; created: string[] }> {
  const changed = new Set<string>();
  const created: string[] = [];
  for (const action of actions) {
    if (action.type === "setValues") {
      let databaseId = source.row.parentId!;
      let properties = source.properties;
      let targets: Document[];
      if (action.on && action.on !== "page") {
        const { relationPropertyId } = action.on;
        const relation = source.properties.find((p) => p.id === relationPropertyId);
        const target = relation?.type === "relation" ? relation.config.relation?.databaseId : null;
        const loaded = target ? await liveCollection(ctx.tx, target, source.row.workspaceId) : null;
        if (!relation || !target || !loaded) continue;
        databaseId = target;
        properties = loaded;
        targets = await liveRows(
          ctx.tx,
          listOf(ownValue(source.row.properties, relation.key)),
          target,
        );
      } else {
        // Earlier actions may have changed the page.
        targets = (await liveRows(ctx.tx, [source.row.id], databaseId)).slice(0, 1);
      }
      const updates = targets
        .map((row) => ({
          rowId: row.id,
          ...valuesFor(action.values, properties, row, source, ctx),
        }))
        .filter((u) => Object.keys(u.set).length > 0 || u.unset.length > 0);
      if (updates.length === 0) continue;
      await ctx.exec("database.setValues", { databaseId, updates });
      for (const u of updates) changed.add(u.rowId);
      continue;
    }
    const properties = await liveCollection(ctx.tx, action.databaseId, source.row.workspaceId);
    if (!properties) continue;
    const { set } = valuesFor(action.values ?? {}, properties, null, source, ctx);
    const link = action.linkBack
      ? properties.find((p) => p.id === action.linkBack && p.type === "relation")
      : undefined;
    if (link) set[link.id] = [...new Set([...listOf(set[link.id]), source.row.id])];
    const row = (await ctx.exec("database.createRow", {
      databaseId: action.databaseId,
      ...(action.title !== undefined
        ? { title: titleFrom(action.title, source) || "Untitled" }
        : {}),
      values: set,
    })) as Document;
    created.push(row.id);
  }
  return { changed: [...changed], created };
}

// A collection's enabled automations, from its config.
export function enabledAutomations(config: { automations?: Automation[] | undefined }) {
  return (config.automations ?? []).filter((a) => a.enabled !== false);
}
