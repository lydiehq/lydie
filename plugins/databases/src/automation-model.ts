// Automations and buttons as people read and edit them (LYD-501): the sentence each one is
// ("When Status changes to Done, set Completed to today") and the small edits the editor makes.
// Pure, so it is tested without a DOM. What runs them is @lydie/runtime; here a rule is data.
import { cutText } from "@lydie/plugin-api";
import { formatDate, isStoredType, operatorsFor } from "@lydie/plugin-api/databases";
import type {
  Automation,
  AutomationAction,
  AutomationTrigger,
  AutomationValue,
  DatabaseProperty,
  FilterOp,
  FilterValue,
  PropertyType,
  PropertyValue,
} from "@lydie/plugin-api/databases";

type Prop = Pick<DatabaseProperty, "id" | "name" | "type" | "config">;

// What a sentence needs to name things: the collection the rule belongs to, and others by id.
export type Names = {
  properties: readonly Prop[];
  collection: (id: string) => { title: string; properties: readonly Prop[] } | null;
};

const MISSING = "(deleted property)";
const nameOf = (properties: readonly Prop[], id: string) =>
  properties.find((p) => p.id === id)?.name ?? MISSING;

const list = (items: readonly string[], joiner = "and") =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${joiner} ${items.at(-1)}`;

function literalText(value: PropertyValue, type: PropertyType | undefined): string {
  if (value === null) return "empty";
  if (typeof value === "boolean") return value ? "checked" : "unchecked";
  if (Array.isArray(value)) {
    if (type === "relation" || type === "person") {
      return value.length === 1
        ? type === "person"
          ? "a person"
          : "a page"
        : `${value.length} ${type === "person" ? "people" : "pages"}`;
    }
    return list(value, "and");
  }
  if (type === "date" && typeof value === "string") return formatDate(value);
  return String(value);
}

const UNITS: Record<string, [string, string]> = {
  day: ["day", "days"],
  week: ["week", "weeks"],
  month: ["month", "months"],
  year: ["year", "years"],
};

// A value as words: "Done", "today", "3 days from today", "whoever made the change".
export function valueText(
  value: AutomationValue,
  target: Prop | undefined,
  source: readonly Prop[],
): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return literalText(value, target?.type);
  }
  if ("now" in value) return target?.config.includeTime ? "now" : "today";
  if ("today" in value) {
    const n = value.amount ?? 0;
    if (n === 0) return "today";
    const [one, many] = UNITS[value.unit ?? "day"]!;
    const span = `${Math.abs(n)} ${Math.abs(n) === 1 ? one : many}`;
    return n > 0 ? `${span} from today` : `${span} before today`;
  }
  if ("me" in value) return "whoever made the change";
  if ("add" in value) return value.add >= 0 ? `+${value.add}` : String(value.add);
  return `its ${nameOf(source, value.copy)}`;
}

function setText(
  values: Readonly<Record<string, AutomationValue>>,
  targets: readonly Prop[],
  source: readonly Prop[],
): string {
  const parts = Object.entries(values).map(([id, value]) => {
    const p = targets.find((x) => x.id === id);
    const name = p?.name ?? MISSING;
    if (value !== null && typeof value === "object" && !Array.isArray(value) && "add" in value) {
      return value.add >= 0 ? `add ${value.add} to ${name}` : `take ${-value.add} from ${name}`;
    }
    if (value === null || (Array.isArray(value) && value.length === 0)) return `clear ${name}`;
    return `set ${name} to ${valueText(value, p, source)}`;
  });
  return parts.length > 0 ? list(parts) : "change nothing yet";
}

export function actionText(action: AutomationAction, names: Names): string {
  if (action.type === "setValues") {
    const on = action.on;
    if (!on || on === "page") return setText(action.values, names.properties, names.properties);
    const relation = names.properties.find((p) => p.id === on.relationPropertyId);
    const target = relation?.config.relation?.databaseId;
    const targets = (target && names.collection(target)?.properties) || [];
    const sentence = setText(action.values, targets, names.properties);
    return `${sentence} on the pages in ${relation?.name ?? MISSING}`;
  }
  const collection = names.collection(action.databaseId);
  const where = collection ? collection.title || "Untitled" : "(deleted collection)";
  const title = action.title?.trim();
  let sentence = `add a page${title ? ` “${title}”` : ""} to ${where}`;
  const values = Object.keys(action.values ?? {}).length;
  if (values > 0) {
    const targets = collection?.properties ?? [];
    const parts = Object.entries(action.values ?? {}).map(([id, value]) => {
      const p = targets.find((x) => x.id === id);
      return `${p?.name ?? MISSING} set to ${valueText(value, p, names.properties)}`;
    });
    sentence += ` with ${list(parts)}`;
  }
  if (action.linkBack) {
    sentence += `, linked in ${nameOf(collection?.properties ?? [], action.linkBack)}`;
  }
  return sentence;
}

const OP_WORDS: Partial<Record<FilterOp, string>> = {
  eq: "to",
  neq: "to anything but",
  in: "to",
  notIn: "to anything but",
  contains: "to include",
  notContains: "to leave out",
  gt: "to more than",
  gte: "to at least",
  lt: "to less than",
  lte: "to at most",
  startsWith: "to start with",
  endsWith: "to end with",
};

function filterValueText(value: FilterValue | undefined, p: Prop | undefined): string {
  const items = value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
  const words = items.map((v) =>
    typeof v === "object" && v !== null
      ? "me" in v
        ? "me"
        : "thisPage" in v
          ? "this page"
          : v.relative
      : literalText(v as PropertyValue, p?.type),
  );
  return list(words, "or");
}

export function triggerText(trigger: AutomationTrigger, properties: readonly Prop[]): string {
  if (trigger.type === "pageAdded") return "When a page is added";
  const p = properties.find((x) => x.id === trigger.propertyId);
  const name = p?.name ?? MISSING;
  const to = trigger.to;
  if (!to) return `When ${name} changes`;
  if (to.op === "isEmpty") return `When ${name} is cleared`;
  if (to.op === "isNotEmpty") return `When ${name} is filled in`;
  if (p?.type === "checkbox" && to.op === "eq") {
    return `When ${name} is ${to.value === true ? "checked" : "unchecked"}`;
  }
  return `When ${name} changes ${OP_WORDS[to.op] ?? to.op} ${filterValueText(to.value, p)}`;
}

// "When Status changes to Done, set Completed to today, then add a page to Log".
export function automationText(
  automation: Pick<Automation, "trigger" | "actions">,
  names: Names,
): string {
  const actions = automation.actions.map((a) => actionText(a, names));
  return `${triggerText(automation.trigger, names.properties)}, ${actions.length > 0 ? actions.join(", then ") : "do nothing yet"}`;
}

// A button's sentence: "Set Status to Done, then add a page to Log".
export function buttonText(actions: readonly AutomationAction[], names: Names): string {
  if (actions.length === 0) return "Does nothing yet";
  const text = actions.map((a) => actionText(a, names)).join(", then ");
  return text[0]!.toUpperCase() + text.slice(1);
}

// ---- Editing

// Properties an action can write: stored, and not a unique id (those are numbered).
export const settable = (p: Prop) => isStoredType(p.type) && p.type !== "uniqueId";

// Properties whose changes can set an automation off.
export const watchable = (p: Prop) => isStoredType(p.type);

// The kinds of value an action can write into a property, in the order the picker lists them.
export type ValueKind = "value" | "clear" | "today" | "now" | "me" | "copy" | "add";

export const VALUE_KIND_LABELS: Record<ValueKind, string> = {
  value: "A value",
  clear: "Empty",
  today: "Relative to today",
  now: "Now",
  me: "Whoever made the change",
  copy: "A value of the page",
  add: "Add to it",
};

export function valueKindsFor(type: PropertyType): ValueKind[] {
  const kinds: ValueKind[] = ["value", "clear"];
  if (type === "date") kinds.push("today", "now");
  if (type === "person" || type === "text") kinds.push("me");
  if (type === "number") kinds.push("add");
  kinds.push("copy");
  return kinds;
}

export function valueKindOf(value: AutomationValue): ValueKind {
  if (value === null || (Array.isArray(value) && value.length === 0)) return "clear";
  if (typeof value !== "object" || Array.isArray(value)) return "value";
  if ("today" in value) return "today";
  if ("now" in value) return "now";
  if ("me" in value) return "me";
  if ("add" in value) return "add";
  return "copy";
}

// A first value of a kind for a property (the editor then refines it).
export function valueOfKind(kind: ValueKind, p: Prop, source: readonly Prop[]): AutomationValue {
  switch (kind) {
    case "clear":
      return null;
    case "today":
      return { today: true };
    case "now":
      return { now: true };
    case "me":
      return { me: true };
    case "add":
      return { add: 1 };
    case "copy":
      return { copy: (source.find((s) => s.type === p.type) ?? source[0])?.id ?? "" };
    case "value":
      return firstValue(p);
  }
}

// A sensible value to start from: the first option, checked, 0, "".
export function firstValue(p: Prop): PropertyValue {
  switch (p.type) {
    case "select":
    case "status":
      return (
        p.config.options?.find((o) => o.group === "complete")?.name ??
        p.config.options?.[0]?.name ??
        ""
      );
    case "multiSelect":
      return p.config.options?.[0] ? [p.config.options[0].name] : [];
    case "checkbox":
      return true;
    case "number":
      return 0;
    default:
      return "";
  }
}

export function withValue(
  values: Readonly<Record<string, AutomationValue>>,
  id: string,
  value: AutomationValue,
): Record<string, AutomationValue> {
  return { ...values, [id]: value };
}

export function withoutValue(
  values: Readonly<Record<string, AutomationValue>>,
  id: string,
): Record<string, AutomationValue> {
  const { [id]: _removed, ...rest } = values;
  return rest;
}

// The next property to add to an action's values: the first settable one it does not set yet.
export function nextProperty(
  values: Readonly<Record<string, AutomationValue>>,
  targets: readonly Prop[],
): Prop | null {
  return targets.find((p) => settable(p) && !(p.id in values)) ?? null;
}

export type ActionKind = "setPage" | "setLinked" | "addPage";

export const ACTION_LABELS: Record<ActionKind, string> = {
  setPage: "Set values on this page",
  setLinked: "Set values on linked pages",
  addPage: "Add a page",
};

export const actionKindOf = (a: AutomationAction): ActionKind =>
  a.type === "addPage" ? "addPage" : !a.on || a.on === "page" ? "setPage" : "setLinked";

// A new action of a kind, from the collection it runs in.
export function newAction(
  kind: ActionKind,
  properties: readonly Prop[],
  databaseId: string,
): AutomationAction {
  if (kind === "addPage") return { type: "addPage", databaseId, title: "" };
  if (kind === "setLinked") {
    const relation = properties.find((p) => p.type === "relation");
    return {
      type: "setValues",
      on: { relationPropertyId: relation?.id ?? "" },
      values: {},
    };
  }
  const first = properties.find(settable);
  return { type: "setValues", values: first ? { [first.id]: firstValue(first) } : {} };
}

// The trigger a new automation starts with: a status (or select) changing, else a page added.
export function newTrigger(properties: readonly Prop[], propertyId?: string): AutomationTrigger {
  const p =
    (propertyId ? properties.find((x) => x.id === propertyId) : undefined) ??
    properties.find((x) => x.type === "status") ??
    properties.find((x) => x.type === "select");
  if (!p || !watchable(p)) return { type: "pageAdded" };
  return { type: "valueChanged", propertyId: p.id, ...toFor(p) };
}

// The value a "changes to" condition starts with for a property.
export function toFor(p: Prop): { to?: { op: FilterOp; value?: FilterValue } } {
  if (p.type === "checkbox") return { to: { op: "eq", value: true } };
  if (p.type === "select" || p.type === "status") {
    const value = firstValue(p);
    return typeof value === "string" && value ? { to: { op: "eq", value } } : {};
  }
  return {};
}

// Operators a "changes to" condition offers for a type ("changes" alone is no condition).
export function triggerOps(type: PropertyType): FilterOp[] {
  return operatorsFor(type).filter((op) => op !== "between");
}

export function newAutomation(
  id: string,
  properties: readonly Prop[],
  propertyId?: string,
): Automation {
  const trigger = newTrigger(properties, propertyId);
  return {
    id,
    name: "",
    enabled: true,
    trigger,
    actions: [newAction("setPage", properties, "")],
  };
}

// The name an automation gets when it is saved without one: its sentence, shortened.
export function defaultName(automation: Pick<Automation, "trigger" | "actions">, names: Names) {
  const text = automationText(automation, names);
  return text.length > 80 ? `${cutText(text, 79)}…` : text;
}

// What stops an automation (or a button) from being saved, as one sentence; null when it can be.
export function problemOf(
  actions: readonly AutomationAction[],
  names: Names,
  options: { needsAction: boolean },
): string | null {
  if (options.needsAction && actions.length === 0) return "Add at least one action.";
  for (const action of actions) {
    if (action.type === "addPage") {
      if (!action.databaseId) return "Pick the collection a page is added to.";
      continue;
    }
    if (action.on && action.on !== "page" && !action.on.relationPropertyId) {
      return "Pick the relation whose pages are changed.";
    }
    if (Object.keys(action.values).length === 0) return "Pick a property to set.";
    for (const value of Object.values(action.values)) {
      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        "copy" in value &&
        !value.copy
      ) {
        return "Pick the property a value is copied from.";
      }
    }
  }
  return null;
}

// The collection's automations with one replaced (or added), one removed, or one switched.
export function withAutomation(all: readonly Automation[], next: Automation): Automation[] {
  return all.some((a) => a.id === next.id)
    ? all.map((a) => (a.id === next.id ? next : a))
    : [...all, next];
}

export const withoutAutomation = (all: readonly Automation[], id: string) =>
  all.filter((a) => a.id !== id);
