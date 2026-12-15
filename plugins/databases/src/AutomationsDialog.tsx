// A collection's automations (LYD-501), and a button's actions: the overlay
// `databases.automations`, opened from the collection page's menu, from a property's menu ("Add
// automation when this changes") and from a button's settings. Each change is one
// `database.update { automations }` (or `database.updateProperty` for a button): one undo step.
// Collection-level, not view-level, so it is not on the views' toolbar.
import { useApp, useOps, useQuery, useWorkspace } from "@lydie/plugin-api";
import { buttonLabel, TypeIcon, useDatabase } from "@lydie/plugin-api/databases";
import type {
  Automation,
  AutomationAction,
  AutomationTrigger,
  DatabaseDefinition,
  DatabaseProperty,
  FilterOp,
} from "@lydie/plugin-api/databases";
import {
  AddRegular,
  Button,
  DeleteRegular,
  Dialog,
  FlashRegular,
  Heading,
  Modal,
  Select,
  SelectItem,
  Switch,
  TextField,
} from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { ActionsEditor, LiteralValue } from "./ActionsEditor.tsx";
import {
  automationText,
  buttonText,
  defaultName,
  newAutomation,
  problemOf,
  toFor,
  triggerOps,
  watchable,
  withAutomation,
  withoutAutomation,
} from "./automation-model.ts";
import type { Names } from "./automation-model.ts";

export type AutomationsProps = {
  databaseId: string;
  // Start a new automation on changes of this property.
  propertyId?: string;
  // Edit this button's actions instead.
  buttonId?: string;
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function AutomationsDialog({ close, props }: { close: () => void; props: unknown }) {
  const { databaseId, propertyId, buttonId } = props as AutomationsProps;
  const { definition } = useDatabase(databaseId);
  const workspace = useWorkspace();
  const { data: collections } = useQuery("database.list", { workspaceId: workspace.workspaceId });
  const titles = new Map(collections.map((c) => [c.id, c.title || "Untitled"]));
  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="xl">
      <Dialog
        aria-label={buttonId ? "Button" : "Automations"}
        className="flex max-h-[85vh] flex-col overflow-hidden"
      >
        {!definition ? (
          <p className="p-5 text-sm text-gray-500">Loading…</p>
        ) : (
          <WithCollections ids={referencedCollections(definition)} titles={titles}>
            {(names) =>
              buttonId ? (
                <ButtonEditor
                  definition={definition}
                  buttonId={buttonId}
                  names={names}
                  close={close}
                />
              ) : (
                <Automations
                  definition={definition}
                  names={names}
                  close={close}
                  {...(propertyId ? { propertyId } : {})}
                />
              )
            }
          </WithCollections>
        )}
      </Dialog>
    </Modal>
  );
}

// The other collections the sentences name: targets of relations and of "add a page".
function referencedCollections(definition: DatabaseDefinition): string[] {
  const ids = new Set<string>();
  for (const p of definition.properties) {
    if (p.config.relation?.databaseId) ids.add(p.config.relation.databaseId);
    for (const a of p.config.button?.actions ?? []) if (a.type === "addPage") ids.add(a.databaseId);
  }
  for (const automation of definition.database.config.automations ?? []) {
    for (const a of automation.actions) if (a.type === "addPage") ids.add(a.databaseId);
  }
  ids.delete(definition.database.id);
  return [...ids].sort();
}

// No default `new Map()` in the parameters: the React Compiler cannot compile that.
const NONE_FOUND: ReadonlyMap<string, DatabaseDefinition> = new Map();

// Loads each collection with its own live query (one component per collection), so the names
// stay current; then hands the sentences what they need.
function WithCollections({
  ids,
  titles,
  found = NONE_FOUND,
  children,
}: {
  ids: readonly string[];
  titles: ReadonlyMap<string, string>;
  found?: ReadonlyMap<string, DatabaseDefinition>;
  children: (names: Names & { titles: ReadonlyMap<string, string> }) => ReactNode;
}) {
  const [first, ...rest] = ids;
  const { definition } = useDatabase(first ?? null);
  if (first === undefined) {
    return (
      <>
        {children({
          titles,
          properties: [],
          collection: (id) => {
            // A collection picked while editing is not loaded yet: its title is enough to start.
            const title = titles.get(id);
            const d = found.get(id);
            if (d) return { title: title ?? "Untitled", properties: d.properties };
            return title === undefined ? null : { title, properties: [] };
          },
        })}
      </>
    );
  }
  const next = definition ? new Map(found).set(first, definition) : found;
  return (
    <WithCollections ids={rest} titles={titles} found={next}>
      {children}
    </WithCollections>
  );
}

// ---- The list

function Automations({
  definition,
  names: others,
  propertyId,
  close,
}: {
  definition: DatabaseDefinition;
  names: Known;
  propertyId?: string;
  close: () => void;
}) {
  const app = useApp();
  const ops = useOps();
  const names = namesWith(definition, others);
  const all = definition.database.config.automations ?? [];
  const [editing, setEditing] = useState<Automation | null>(() =>
    propertyId ? newAutomation(app.backend.newId(), definition.properties, propertyId) : null,
  );
  const [error, setError] = useState<string | null>(null);
  // The list as last written here, until the definition shows a newer one: a change made before
  // the last one has come back starts from it, so two quick toggles both land.
  const written = useRef<{ from: Automation[]; list: Automation[] } | null>(null);
  const save = (change: (list: Automation[]) => Automation[], label: string) => {
    const base = written.current?.from === all ? written.current.list : all;
    const automations = change(base);
    const entry = { from: all, list: automations };
    written.current = entry;
    return ops.database
      .update({ id: definition.database.id, automations }, { scope: app.historyScope(), label })
      .catch((error: unknown) => {
        if (written.current === entry) written.current = null;
        throw error;
      });
  };

  if (editing) {
    return (
      <AutomationEditor
        definition={definition}
        names={names}
        initial={editing}
        isNew={!all.some((a) => a.id === editing.id)}
        onCancel={() => (propertyId && all.length === 0 ? close() : setEditing(null))}
        onSave={(automation) =>
          save((list) => withAutomation(list, automation), "Edit automation").then(() =>
            setEditing(null),
          )
        }
      />
    );
  }
  return (
    <>
      <Header
        title="Automations"
        description={`When a page of ${names.title} is added or changes, set values or add pages. They run as part of the change, for whoever made it, and undo with it.`}
      />
      <div className="flex min-h-0 flex-col gap-1 overflow-y-auto px-3 pb-2">
        {all.length === 0 && (
          <p className="px-2 py-6 text-center text-sm text-gray-500">
            No automations yet. For example: when Status changes to Done, set Completed to today.
          </p>
        )}
        {all.map((automation) => (
          <div
            key={automation.id}
            data-testid="automation"
            className="group flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-gray-950/3"
          >
            <Switch
              aria-label={`${automation.name} on`}
              className="mt-0.5"
              isSelected={automation.enabled}
              onChange={(enabled) =>
                void save(
                  (list) => withAutomation(list, { ...automation, enabled }),
                  enabled ? "Turn on automation" : "Turn off automation",
                ).catch((e: unknown) => setError(errorText(e)))
              }
            />
            <button
              type="button"
              // A row that opens the editor: its text wraps, which a Button would not.
              className="flex min-w-0 grow flex-col text-left outline-none focus-visible:underline"
              onClick={() => setEditing(automation)}
            >
              <span
                className={`text-sm font-medium ${automation.enabled ? "text-gray-900" : "text-gray-500"}`}
              >
                {automation.name}
              </span>
              <span className="text-xs text-gray-600" data-testid="automation-summary">
                {automationText(automation, names)}
              </span>
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Delete ${automation.name}`}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
              onPress={() =>
                void save(
                  (list) => withoutAutomation(list, automation.id),
                  "Delete automation",
                ).catch((e: unknown) => setError(errorText(e)))
              }
            >
              <DeleteRegular />
            </Button>
          </div>
        ))}
      </div>
      <Footer error={error}>
        <Button variant="secondary" onPress={close}>
          Done
        </Button>
        <Button
          onPress={() => setEditing(newAutomation(app.backend.newId(), definition.properties))}
        >
          <AddRegular data-icon="inline-start" />
          New automation
        </Button>
      </Footer>
    </>
  );
}

type Known = Names & { titles: ReadonlyMap<string, string> };

// The names of this collection plus the others.
function namesWith(definition: DatabaseDefinition, others: Known): Names & { title: string } {
  const title = others.titles.get(definition.database.id) ?? "this collection";
  return {
    title,
    properties: definition.properties,
    collection: (id) =>
      id === definition.database.id
        ? { title, properties: definition.properties }
        : others.collection(id),
  };
}

// ---- One automation

function AutomationEditor({
  definition,
  names,
  initial,
  isNew,
  onCancel,
  onSave,
}: {
  definition: DatabaseDefinition;
  names: Names;
  initial: Automation;
  isNew: boolean;
  onCancel: () => void;
  onSave: (automation: Automation) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = problemOf(draft.actions, names, { needsAction: true });
  const submit = () => {
    setBusy(true);
    setError(null);
    const name = draft.name.trim() || defaultName(draft, names);
    onSave({ ...draft, name }).then(
      () => setBusy(false),
      (e: unknown) => {
        setError(errorText(e));
        setBusy(false);
      },
    );
  };
  return (
    <>
      <Header title={isNew ? "New automation" : "Edit automation"} />
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-3">
        <TextField
          label="Name"
          placeholder={defaultName(draft, names)}
          value={draft.name}
          onChange={(name) => setDraft({ ...draft, name })}
        />
        <section className="flex flex-col gap-2" aria-label="When">
          <h3 className="text-xs font-medium text-gray-900">When</h3>
          <TriggerEditor
            trigger={draft.trigger}
            properties={definition.properties}
            onChange={(trigger) => setDraft({ ...draft, trigger })}
          />
        </section>
        <section className="flex flex-col gap-2" aria-label="Then">
          <h3 className="text-xs font-medium text-gray-900">Then</h3>
          <ActionsEditor
            actions={draft.actions}
            definition={definition}
            onChange={(actions) => setDraft({ ...draft, actions })}
          />
        </section>
        <p
          className="rounded-lg bg-gray-950/3 px-3 py-2 text-sm text-gray-700"
          data-testid="automation-preview"
        >
          {automationText(draft, names)}.
        </p>
      </div>
      <Footer error={error ?? problem}>
        <Button variant="secondary" onPress={onCancel}>
          Cancel
        </Button>
        <Button isDisabled={problem !== null} isPending={busy} onPress={submit}>
          {isNew ? "Create automation" : "Save"}
        </Button>
      </Footer>
    </>
  );
}

const TRIGGER_OP_LABELS: Partial<Record<FilterOp, string>> = {
  eq: "changes to",
  neq: "changes to anything but",
  contains: "changes to include",
  gt: "changes to more than",
  gte: "changes to at least",
  lt: "changes to less than",
  lte: "changes to at most",
  isEmpty: "is cleared",
  isNotEmpty: "is filled in",
};

function TriggerEditor({
  trigger,
  properties,
  onChange,
}: {
  trigger: AutomationTrigger;
  properties: readonly DatabaseProperty[];
  onChange: (trigger: AutomationTrigger) => void;
}) {
  const watched = properties.filter(watchable);
  const p =
    trigger.type === "valueChanged" ? properties.find((x) => x.id === trigger.propertyId) : null;
  const ops = p ? triggerOps(p.type).filter((op) => op in TRIGGER_OP_LABELS) : [];
  const to = trigger.type === "valueChanged" ? trigger.to : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Select
        aria-label="When"
        size="sm"
        className="w-44"
        selectedKey={trigger.type === "pageAdded" ? "pageAdded" : (p?.id ?? null)}
        placeholder="(deleted property)"
        onSelectionChange={(key) => {
          if (key === "pageAdded") return onChange({ type: "pageAdded" });
          const next = properties.find((x) => x.id === key);
          if (next) onChange({ type: "valueChanged", propertyId: next.id, ...toFor(next) });
        }}
      >
        <SelectItem id="pageAdded">A page is added</SelectItem>
        {watched.map((x) => (
          <SelectItem key={x.id} id={x.id} textValue={x.name}>
            <span className="flex items-center gap-1.5">
              <TypeIcon type={x.type} aria-hidden className="size-3.5 text-gray-500" />
              {x.name}
            </span>
          </SelectItem>
        ))}
      </Select>
      {trigger.type === "valueChanged" && p && (
        <>
          <Select
            aria-label="Changes"
            size="sm"
            className="w-48"
            selectedKey={to?.op ?? "any"}
            onSelectionChange={(key) => {
              const { to: _previous, ...rest } = trigger;
              if (key === "any") return onChange(rest);
              const op = key as FilterOp;
              const value =
                op === "isEmpty" || op === "isNotEmpty"
                  ? {}
                  : { value: to?.value ?? toFor(p).to?.value ?? null };
              onChange({ ...rest, to: { op, ...value } });
            }}
          >
            <SelectItem id="any">changes</SelectItem>
            {ops.map((op) => (
              <SelectItem key={op} id={op}>
                {TRIGGER_OP_LABELS[op]!}
              </SelectItem>
            ))}
          </Select>
          {to && to.op !== "isEmpty" && to.op !== "isNotEmpty" && (
            <div className="flex min-w-40 grow">
              <LiteralValue
                property={p}
                value={
                  Array.isArray(to.value)
                    ? (to.value.filter((v) => typeof v === "string") as string[])
                    : typeof to.value === "object" && to.value !== null
                      ? null
                      : (to.value ?? null)
                }
                label="Changes to"
                onChange={(value) => onChange({ ...trigger, to: { ...to, value } })}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---- A button's actions

function ButtonEditor({
  definition,
  buttonId,
  names: others,
  close,
}: {
  definition: DatabaseDefinition;
  buttonId: string;
  names: Known;
  close: () => void;
}) {
  const app = useApp();
  const ops = useOps();
  const property = definition.properties.find((p) => p.id === buttonId);
  const names = namesWith(definition, others);
  const [label, setLabel] = useState(property?.config.button?.label ?? "");
  const [actions, setActions] = useState<AutomationAction[]>(
    property?.config.button?.actions ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!property) {
    return <Header title="Button" description="This button was deleted." />;
  }
  const problem = problemOf(actions, names, { needsAction: false });
  const submit = () => {
    setBusy(true);
    setError(null);
    const button = { ...(label.trim() ? { label: label.trim() } : {}), actions };
    ops.database
      .updateProperty(
        { id: property.id, config: { ...property.config, button } },
        { scope: app.historyScope(), label: "Edit button" },
      )
      .then(close, (e: unknown) => {
        setError(errorText(e));
        setBusy(false);
      });
  };
  return (
    <>
      <Header
        title={`Button: ${property.name}`}
        icon={<FlashRegular className="size-4 text-gray-500" />}
        description="Pressing it on a page runs these actions on that page, as one change you can undo. Automations its changes set off run too."
      />
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-3">
        <TextField
          label="Label"
          placeholder={buttonLabel(property)}
          value={label}
          onChange={setLabel}
        />
        <section className="flex flex-col gap-2" aria-label="Actions">
          <h3 className="text-xs font-medium text-gray-900">When pressed</h3>
          <ActionsEditor actions={actions} definition={definition} onChange={setActions} />
        </section>
        <p className="rounded-lg bg-gray-950/3 px-3 py-2 text-sm text-gray-700">
          {buttonText(actions, names)}.
        </p>
      </div>
      <Footer error={error ?? problem}>
        <Button variant="secondary" onPress={close}>
          Cancel
        </Button>
        <Button isDisabled={problem !== null} isPending={busy} onPress={submit}>
          Save
        </Button>
      </Footer>
    </>
  );
}

// ---- Frame

function Header({
  title,
  description,
  icon,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 px-5 pt-5 pb-3">
      <Heading slot="title" className="flex items-center gap-2 text-base font-medium text-gray-900">
        {icon}
        {title}
      </Heading>
      {description && <p className="text-sm text-gray-600">{description}</p>}
    </div>
  );
}

function Footer({ error, children }: { error: string | null; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-t border-gray-950/6 px-5 py-3">
      <p className="grow text-sm text-gray-600" role={error ? "status" : undefined}>
        {error}
      </p>
      {children}
    </div>
  );
}
