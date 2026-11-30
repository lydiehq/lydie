// What a button or an automation does, edited (LYD-501): one component for both. A list of
// actions (set values on this page, set values on the pages it links to, add a page somewhere),
// each with its values: a value typed with the shared PropertyEditor, a day from today, whoever
// made the change, a value copied from the page, or a number added to.
import { useQuery, useWorkspace } from "@lydie/plugin-api";
import {
  EditorPopover,
  isEmptyValue,
  PropertyEditor,
  PropertyValueView,
  TypeIcon,
  useDatabase,
} from "@lydie/plugin-api/databases";
import type {
  AutomationAction,
  AutomationValue,
  DatabaseDefinition,
  DatabaseProperty,
  PropertyValue,
} from "@lydie/plugin-api/databases";
import {
  AddRegular,
  Button,
  CloseRegular,
  NumberField,
  Select,
  SelectItem,
  TextField,
} from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  ACTION_LABELS,
  actionKindOf,
  newAction,
  nextProperty,
  settable,
  VALUE_KIND_LABELS,
  valueKindOf,
  valueKindsFor,
  valueOfKind,
  withoutValue,
  withValue,
} from "./automation-model.ts";
import type { ActionKind, ValueKind } from "./automation-model.ts";

type Props = {
  actions: readonly AutomationAction[];
  onChange: (actions: AutomationAction[]) => void;
  // The collection the actions run from ("this page" is one of its pages).
  definition: DatabaseDefinition;
};

export function ActionsEditor({ actions, onChange, definition }: Props) {
  const source = definition.properties;
  const set = (i: number, action: AutomationAction) =>
    onChange(actions.map((a, j) => (j === i ? action : a)));
  return (
    <div className="flex flex-col gap-2" data-testid="actions-editor">
      {actions.map((action, i) => (
        <div
          // Actions have no id; their place is their identity while editing.
          // oxlint-disable-next-line react/no-array-index-key
          key={i}
          className="flex flex-col gap-2 rounded-lg border border-gray-950/8 p-2.5"
          data-testid="action"
        >
          <div className="flex items-center gap-2">
            <Select
              aria-label="Action"
              size="sm"
              className="grow"
              selectedKey={actionKindOf(action)}
              onSelectionChange={(key) => {
                if (key === actionKindOf(action)) return;
                set(i, newAction(key as ActionKind, source, definition.database.id));
              }}
            >
              {(Object.keys(ACTION_LABELS) as ActionKind[]).map((kind) => (
                <SelectItem key={kind} id={kind}>
                  {ACTION_LABELS[kind]}
                </SelectItem>
              ))}
            </Select>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Remove action"
              onPress={() => onChange(actions.filter((_, j) => j !== i))}
            >
              <CloseRegular />
            </Button>
          </div>
          <ActionFields action={action} definition={definition} onChange={(a) => set(i, a)} />
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        onPress={() => onChange([...actions, newAction("setPage", source, definition.database.id)])}
      >
        <AddRegular data-icon="inline-start" />
        Add action
      </Button>
    </div>
  );
}

function ActionFields({
  action,
  definition,
  onChange,
}: {
  action: AutomationAction;
  definition: DatabaseDefinition;
  onChange: (action: AutomationAction) => void;
}) {
  const source = definition.properties;
  if (action.type === "addPage") {
    return <AddPageFields action={action} definition={definition} onChange={onChange} />;
  }
  const on = action.on;
  if (!on || on === "page") {
    return (
      <ValuesEditor
        values={action.values}
        targets={source}
        source={source}
        onChange={(values) => onChange({ ...action, values })}
      />
    );
  }
  const relations = source.filter((p) => p.type === "relation");
  const relation = relations.find((p) => p.id === on.relationPropertyId);
  return (
    <>
      <Field label="Pages in">
        <Select
          aria-label="Linked pages in"
          size="sm"
          placeholder="Pick a relation"
          selectedKey={relation?.id ?? null}
          onSelectionChange={(key) =>
            onChange({ ...action, on: { relationPropertyId: String(key) }, values: {} })
          }
        >
          {relations.map((p) => (
            <SelectItem key={p.id} id={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {relations.length === 0 && (
        <p className="text-xs text-gray-500">This collection has no relation to other pages yet.</p>
      )}
      {relation?.config.relation && (
        <TargetValues
          databaseId={relation.config.relation.databaseId}
          values={action.values}
          source={source}
          onChange={(values) => onChange({ ...action, values })}
        />
      )}
    </>
  );
}

// Values of another collection's properties (linked pages, a page added there).
function TargetValues({
  databaseId,
  values,
  source,
  onChange,
}: {
  databaseId: string;
  values: Readonly<Record<string, AutomationValue>>;
  source: readonly DatabaseProperty[];
  onChange: (values: Record<string, AutomationValue>) => void;
}) {
  const { definition } = useDatabase(databaseId);
  if (!definition) return null;
  return (
    <ValuesEditor
      values={values}
      targets={definition.properties}
      source={source}
      onChange={onChange}
      optional
    />
  );
}

function AddPageFields({
  action,
  definition,
  onChange,
}: {
  action: Extract<AutomationAction, { type: "addPage" }>;
  definition: DatabaseDefinition;
  onChange: (action: AutomationAction) => void;
}) {
  const workspace = useWorkspace();
  const { data: collections } = useQuery("database.list", { workspaceId: workspace.workspaceId });
  const { definition: target } = useDatabase(action.databaseId || null);
  const links = (target?.properties ?? []).filter(
    (p) => p.type === "relation" && p.config.relation?.databaseId === definition.database.id,
  );
  return (
    <>
      <Field label="To">
        <Select
          aria-label="Collection to add the page to"
          size="sm"
          placeholder="Pick a collection"
          selectedKey={action.databaseId || null}
          onSelectionChange={(key) =>
            onChange({ type: "addPage", databaseId: String(key), title: action.title ?? "" })
          }
        >
          {collections.map((c) => (
            <SelectItem key={c.id} id={c.id}>
              {c.id === definition.database.id
                ? `${c.title || "Untitled"} (this one)`
                : c.title || "Untitled"}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <Field label="Title">
        <TextField
          aria-label="Title of the new page"
          size="sm"
          placeholder="Untitled; {Name} puts in a value of the page"
          value={action.title ?? ""}
          onChange={(title) => onChange({ ...action, title })}
        />
      </Field>
      {target && (
        <>
          <Field label="Link back">
            <Select
              aria-label="Link back through"
              size="sm"
              selectedKey={action.linkBack ?? "none"}
              onSelectionChange={(key) => {
                const { linkBack: _previous, ...rest } = action;
                onChange(key === "none" ? rest : { ...rest, linkBack: String(key) });
              }}
            >
              <SelectItem id="none">Not linked</SelectItem>
              {links.map((p) => (
                <SelectItem key={p.id} id={p.id}>
                  {`In ${p.name}`}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <ValuesEditor
            values={action.values ?? {}}
            targets={target.properties.filter((p) => p.id !== action.linkBack)}
            source={definition.properties}
            onChange={(values) => onChange({ ...action, values })}
            optional
          />
        </>
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2">
      <span className="text-xs text-gray-600">{label}</span>
      {children}
    </div>
  );
}

// "Set <property> to <value>" lines, one per property, and a way to add one.
export function ValuesEditor({
  values,
  targets,
  source,
  onChange,
  optional = false,
}: {
  values: Readonly<Record<string, AutomationValue>>;
  // Properties of the pages written to.
  targets: readonly DatabaseProperty[];
  // Properties of the page the action runs for (copied values).
  source: readonly DatabaseProperty[];
  onChange: (values: Record<string, AutomationValue>) => void;
  // A page added elsewhere may set nothing.
  optional?: boolean;
}) {
  const next = nextProperty(values, targets);
  const entries = Object.entries(values);
  return (
    <div className="flex flex-col gap-1.5">
      {entries.map(([id, value]) => {
        const p = targets.find((x) => x.id === id);
        return (
          <div key={id} className="flex flex-col gap-1.5" data-testid="action-value">
            <div className="flex items-center gap-1.5">
              <Select
                aria-label="Property to set"
                size="sm"
                className="min-w-0 flex-1"
                selectedKey={p ? id : null}
                placeholder="(deleted property)"
                onSelectionChange={(key) => {
                  const to = targets.find((x) => x.id === key);
                  if (!to || key === id) return;
                  const rest = withoutValue(values, id);
                  onChange(withValue(rest, to.id, valueOfKind("value", to, source)));
                }}
              >
                {targets
                  .filter((x) => settable(x) && (x.id === id || !(x.id in values)))
                  .map((x) => (
                    <SelectItem key={x.id} id={x.id} textValue={x.name}>
                      <span className="flex items-center gap-1.5">
                        <TypeIcon type={x.type} aria-hidden className="size-3.5 text-gray-500" />
                        {x.name}
                      </span>
                    </SelectItem>
                  ))}
              </Select>
              {p && (
                <KindSelect
                  property={p}
                  value={value}
                  source={source}
                  onChange={(v) => onChange(withValue(values, id, v))}
                />
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Remove value"
                onPress={() => onChange(withoutValue(values, id))}
              >
                <CloseRegular />
              </Button>
            </div>
            {p && (
              <ValueInput
                property={p}
                value={value}
                source={source}
                onChange={(v) => onChange(withValue(values, id, v))}
              />
            )}
          </div>
        );
      })}
      {next && (
        <Button
          variant="ghost"
          size="xs"
          className="self-start"
          onPress={() => onChange(withValue(values, next.id, valueOfKind("value", next, source)))}
        >
          <AddRegular data-icon="inline-start" />
          {entries.length === 0 && optional ? "Set a property" : "Set another property"}
        </Button>
      )}
    </div>
  );
}

type ValueProps = {
  property: DatabaseProperty;
  value: AutomationValue;
  source: readonly DatabaseProperty[];
  onChange: (value: AutomationValue) => void;
};

// How the value is set: as typed, a day from today, copied from the page…
function KindSelect({ property, value, source, onChange }: ValueProps) {
  const kind = valueKindOf(value);
  const kinds = valueKindsFor(property.type);
  return (
    <Select
      aria-label={`How ${property.name} is set`}
      size="sm"
      className="min-w-0 flex-1"
      selectedKey={kinds.includes(kind) ? kind : "value"}
      onSelectionChange={(key) => {
        if (key !== kind) onChange(valueOfKind(key as ValueKind, property, source));
      }}
    >
      {kinds.map((k) => (
        <SelectItem key={k} id={k}>
          {VALUE_KIND_LABELS[k]}
        </SelectItem>
      ))}
    </Select>
  );
}

// The value itself, under the line that says how it is set (nothing for "now" or "empty").
function ValueInput({ property, value, source, onChange }: ValueProps) {
  const kind = valueKindOf(value);
  if (kind === "value") {
    return (
      <div className="flex pr-7.5">
        <LiteralValue
          property={property}
          value={value as PropertyValue}
          label={`${property.name} value`}
          onChange={onChange}
        />
      </div>
    );
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if ("today" in value) {
    return (
      <div className="flex items-center gap-1.5 pr-7.5">
        <NumberField
          aria-label="How far from today"
          className="w-24"
          value={value.amount ?? 0}
          onChange={(amount) =>
            onChange({ ...value, amount: Number.isFinite(amount) ? Math.round(amount) : 0 })
          }
        />
        <Select
          aria-label="Unit"
          size="sm"
          className="w-32"
          selectedKey={value.unit ?? "day"}
          onSelectionChange={(unit) =>
            onChange({ ...value, unit: unit as "day" | "week" | "month" | "year" })
          }
        >
          <SelectItem id="day">days from today</SelectItem>
          <SelectItem id="week">weeks from today</SelectItem>
          <SelectItem id="month">months from today</SelectItem>
          <SelectItem id="year">years from today</SelectItem>
        </Select>
      </div>
    );
  }
  if ("add" in value) {
    return (
      <div className="flex pr-7.5">
        <NumberField
          aria-label={`Add to ${property.name}`}
          className="w-24"
          value={value.add}
          onChange={(add) => onChange({ add: Number.isFinite(add) ? add : 0 })}
        />
      </div>
    );
  }
  if ("copy" in value) {
    return (
      <div className="flex pr-7.5">
        <Select
          aria-label="Copied from"
          size="sm"
          className="min-w-0 flex-1"
          placeholder="Pick a property"
          selectedKey={value.copy || null}
          onSelectionChange={(key) => onChange({ copy: String(key) })}
        >
          {source
            .filter((p) => p.type !== "formula" && p.type !== "rollup" && p.type !== "button")
            .map((p) => (
              <SelectItem key={p.id} id={p.id} textValue={p.name}>
                {`Its ${p.name}`}
              </SelectItem>
            ))}
        </Select>
      </div>
    );
  }
  return null;
}

// A value typed in with the shared editor, over a field that shows it.
export function LiteralValue({
  property,
  value,
  label,
  onChange,
}: {
  property: DatabaseProperty;
  value: PropertyValue | undefined;
  label: string;
  onChange: (value: PropertyValue) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [cover, setCover] = useState<number | null>(null);
  return (
    <>
      <Button
        ref={anchor}
        variant="secondary"
        size="sm"
        aria-label={label}
        className="min-w-0 grow justify-start font-normal"
        onPress={() => setCover(anchor.current?.offsetHeight ?? 28)}
      >
        {isEmptyValue(value) && property.type !== "checkbox" ? (
          <span className="text-gray-400">Empty</span>
        ) : (
          <PropertyValueView property={property} value={value ?? null} />
        )}
      </Button>
      {cover !== null && (
        <EditorPopover anchor={anchor} label={label} cover={cover} onClose={() => setCover(null)}>
          <PropertyEditor
            property={property}
            value={value ?? null}
            onChange={onChange}
            onClose={() => setCover(null)}
          />
        </EditorPopover>
      )}
    </>
  );
}
