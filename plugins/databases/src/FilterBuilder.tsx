/* oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/interactive-supports-focus, jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions -- filter groups are labelled groups of controls, not form fieldsets */
// The advanced filter: nested and/or groups of conditions, per-type operators, relative dates.
// Each edit changes the view's filter through `updateView` (personal until saved). The simple
// case, conditions joined by "and", is edited as chips (`ViewChips.tsx`).
import {
  addCondition,
  addGroup,
  canAddGroup,
  conditionValues,
  countConditions,
  defaultCondition,
  defaultValue,
  filterKind,
  filterOps,
  filterType,
  formatUniqueId,
  fromRoot,
  isRelativeDate,
  isUnchecked,
  needsValue,
  opLabel,
  optionsOf,
  parseDateText,
  parseNumberInput,
  parseUniqueId,
  RELATIVE_DATES,
  relativeLabel,
  removeAt,
  setCombinator,
  toRoot,
  updateCondition,
} from "@lydie/plugin-api/databases";
import type {
  DatabaseProperty,
  FilterCondition,
  FilterGroup,
  FilterNode,
  FilterScalar,
  FilterType,
  FilterValue,
  Path,
} from "@lydie/plugin-api/databases";
import {
  Button,
  Checkbox,
  CloseRegular,
  DatePicker,
  Select,
  SelectItem,
  TextField,
} from "@lydie/plugin-api/ui";
import { useState } from "react";
import type { ReactNode } from "react";

import { useViewContext } from "./context.tsx";
import { sameJson } from "./overlay.ts";
import { PersonValueButton } from "./PersonFilterValue.tsx";
import { RelationValueButton } from "./RelationFilterValue.tsx";

// Select keys cannot be empty; this one stands for "no option chosen".
const NO_OPTION = "__none";

export function FilterBuilder() {
  const { definition, view, updateView } = useViewContext();
  return (
    <FilterEditor
      properties={definition.properties}
      filter={view.config.filter}
      onChange={(filter, coalesce) =>
        updateView({ filter }, { label: "Change filter", ...(coalesce ? { coalesce } : {}) })
      }
    />
  );
}

export const conditionOn = (
  property: DatabaseProperty,
  properties: readonly DatabaseProperty[],
): FilterCondition =>
  defaultCondition({ id: property.id, type: filterType(property, { properties }) });

type Draft = {
  // The filter shown when it was last edited, and the one last given to `onChange`.
  base: FilterNode | null;
  sent: FilterNode | null;
  root: FilterGroup;
};

// Whether an edit left the condition it was made to without a value. The view then keeps the filter
// it has: dropping the condition would close the builder when only simple filters are left.
function isUnfinished(before: FilterGroup, after: FilterGroup): boolean {
  if (countConditions(after) < countConditions(before)) return false;
  const [was, is] = [before, after].map((root) => fromRoot(root, { complete: true }));
  return countConditions(is) < countConditions(was) || sameJson(was, is);
}

// The and/or editor over any database's properties: a view's filter, or the filter limiting a
// relation's choices (`PropertyMenu.tsx`).
export function FilterEditor({
  properties,
  filter: saved,
  onChange,
  className = "w-[680px] max-w-[90vw] p-3",
  empty = "No filters yet.",
}: {
  properties: readonly DatabaseProperty[];
  filter: FilterNode | null;
  onChange: (filter: FilterNode | null, coalesce?: string) => void;
  className?: string;
  empty?: string;
}) {
  // Edits build on the last edit, not on the filter shown: the next change can come before the
  // filter comes back (choose an operator, then type a value), and a condition without its value
  // is only here.
  const [draft, setDraft] = useState<Draft | null>(null);
  const current =
    draft && (sameJson(saved, draft.base) || sameJson(saved, draft.sent)) ? draft : null;
  const root = current?.root ?? toRoot(saved);
  const save = (next: FilterGroup, coalesce?: string) => {
    const sends = !isUnfinished(root, next);
    const filter = sends ? fromRoot(next, { complete: true }) : (current?.sent ?? saved);
    setDraft({ base: saved, sent: filter, root: next });
    if (sends) onChange(filter, coalesce);
  };
  const first = properties[0];
  return (
    <div className={`flex flex-col gap-2 ${className}`} data-testid="filter-builder">
      {root.children.length === 0 && <p className="text-xs text-gray-500">{empty}</p>}
      <GroupEditor
        group={root}
        path={[]}
        properties={properties}
        onChange={save}
        root={root}
        isRoot
      />
      {first && (
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size="sm"
            onPress={() => save(addCondition(root, [], conditionOn(first, properties)))}
          >
            + Add filter
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onPress={() => save(addGroup(root, [], conditionOn(first, properties)))}
          >
            + Add filter group
          </Button>
        </div>
      )}
    </div>
  );
}

function GroupEditor({
  group,
  path,
  properties,
  onChange,
  root,
  isRoot = false,
}: {
  group: FilterGroup;
  path: Path;
  properties: readonly DatabaseProperty[];
  onChange: (root: FilterGroup, coalesce?: string) => void;
  root: FilterGroup;
  isRoot?: boolean;
}) {
  const first = properties[0];
  const isNot = group.combinator === "not";
  return (
    <div
      role="group"
      aria-label={isRoot ? "Filters" : "Filter group"}
      className={`flex flex-col gap-1.5 ${isRoot ? "" : "rounded-md border border-gray-950/8 bg-gray-50 p-2"}`}
    >
      {group.children.map((child, i) => {
        const childPath = [...path, i];
        return (
          <div key={i} className="flex items-start gap-2">
            <div className="flex h-7.5 w-14 shrink-0 items-center justify-end text-xs text-gray-500">
              {i === 0 ? (
                isNot ? (
                  "None of"
                ) : (
                  "Where"
                )
              ) : i === 1 && group.combinator !== "not" ? (
                <Combinator
                  value={group.combinator}
                  onChange={(combinator) => onChange(setCombinator(root, path, combinator))}
                />
              ) : group.combinator === "and" ? (
                "And"
              ) : (
                "Or"
              )}
            </div>
            <div className="min-w-0 flex-1">
              <NodeEditor
                node={child}
                path={childPath}
                properties={properties}
                onChange={onChange}
                root={root}
              />
            </div>
          </div>
        );
      })}
      {!isRoot && first && (
        <div className="flex gap-1 pl-16">
          <Button
            variant="ghost"
            size="xs"
            onPress={() => onChange(addCondition(root, path, conditionOn(first, properties)))}
          >
            + Add filter rule
          </Button>
          {canAddGroup(path) && (
            <Button
              variant="ghost"
              size="xs"
              onPress={() => onChange(addGroup(root, path, conditionOn(first, properties)))}
            >
              + Add nested group
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// "And" / "Or" between a group's rules: the xs ghost Select, as the 56px column fits no field.
function Combinator({
  value,
  onChange,
}: {
  value: "and" | "or";
  onChange: (value: "and" | "or") => void;
}) {
  return (
    <Select
      variant="ghost"
      size="xs"
      aria-label="Combine with"
      className="-mr-1.5 items-end"
      selectedKey={value}
      onSelectionChange={(key) => onChange(key === "or" ? "or" : "and")}
    >
      <SelectItem id="and">And</SelectItem>
      <SelectItem id="or">Or</SelectItem>
    </Select>
  );
}

function NodeEditor({
  node,
  path,
  properties,
  onChange,
  root,
}: {
  node: FilterNode;
  path: Path;
  properties: readonly DatabaseProperty[];
  onChange: (root: FilterGroup, coalesce?: string) => void;
  root: FilterGroup;
}) {
  const remove = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Remove filter"
      onPress={() => onChange(removeAt(root, path))}
      className="text-gray-500"
    >
      <CloseRegular aria-hidden />
    </Button>
  );
  if (node.type === "group") {
    return (
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <GroupEditor
            group={node}
            path={path}
            properties={properties}
            onChange={onChange}
            root={root}
          />
        </div>
        {remove}
      </div>
    );
  }
  if (node.type === "expression") {
    return (
      <div className="flex items-center gap-1">
        <code className="min-w-0 flex-1 truncate rounded bg-gray-100 px-1.5 py-0.5 text-xs">
          {node.expression}
        </code>
        {remove}
      </div>
    );
  }
  return (
    <ConditionEditor
      condition={node}
      properties={properties}
      onChange={(patch, coalesce) => onChange(updateCondition(root, path, patch), coalesce)}
      remove={remove}
      coalesceKey={`filter:${path.join(".")}`}
    />
  );
}

function ConditionEditor({
  condition,
  properties,
  onChange,
  remove,
  coalesceKey,
}: {
  condition: FilterCondition;
  properties: readonly DatabaseProperty[];
  onChange: (patch: Partial<Omit<FilterCondition, "type">>, coalesce?: string) => void;
  remove: ReactNode;
  coalesceKey: string;
}) {
  const property = properties.find((p) => p.id === condition.propertyId);
  const type = property ? filterType(property, { properties }) : null;
  // An operator the type is not offered, as one saved before the type was known, stays a choice.
  const ops = type ? [...new Set([...filterOps(type), condition.op])] : [];
  return (
    <div className="flex items-start gap-1" data-testid="filter-condition">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Select
          size="sm"
          aria-label="Property"
          selectedKey={condition.propertyId}
          onSelectionChange={(key) => {
            const next = properties.find((p) => p.id === key);
            if (!next) return;
            const fresh = conditionOn(next, properties);
            onChange({ propertyId: next.id, op: fresh.op, value: fresh.value });
          }}
        >
          {[
            ...(property
              ? []
              : [
                  <SelectItem key={condition.propertyId} id={condition.propertyId}>
                    Deleted property
                  </SelectItem>,
                ]),
            ...properties.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            )),
          ]}
        </Select>
        {type && (
          <Select
            size="sm"
            aria-label="Condition"
            selectedKey={condition.op}
            onSelectionChange={(key) => {
              const op = key as FilterCondition["op"];
              const keep =
                Array.isArray(condition.value) ===
                (op === "in" || op === "notIn" || op === "between");
              onChange({ op, value: keep ? condition.value : defaultValue(type, op) });
            }}
          >
            {ops.map((op) => (
              <SelectItem key={op} id={op}>
                {opLabel(op, type)}
              </SelectItem>
            ))}
          </Select>
        )}
        {property && type && needsValue(condition.op) && (
          <ValueInput
            key={property.id}
            property={property}
            type={type}
            condition={condition}
            onChange={(value, typing) => onChange({ value }, typing ? coalesceKey : undefined)}
          />
        )}
      </div>
      {remove}
    </div>
  );
}

export function ValueInput({
  property,
  type,
  condition,
  onChange,
  label = "Value",
}: {
  property: DatabaseProperty;
  // What the property is filtered as (`filterType`).
  type: FilterType;
  condition: FilterCondition;
  onChange: (value: FilterValue, typing?: boolean) => void;
  label?: string;
}) {
  const value = condition.value;
  const kind = filterKind(type);
  if (condition.op === "between") {
    const [from = "", to = ""] = Array.isArray(value) ? value : [];
    const one = (at: FilterScalar): FilterCondition => ({ ...condition, op: "eq", value: at });
    const scalar = (v: FilterValue) => (Array.isArray(v) ? v[0] : v) ?? "";
    return (
      <span className="flex items-center gap-1">
        <ValueInput
          label="From"
          property={property}
          type={type}
          condition={one(from)}
          onChange={(v, typing) => onChange([scalar(v), to], typing)}
        />
        and
        <ValueInput
          label="To"
          property={property}
          type={type}
          condition={one(to)}
          onChange={(v, typing) => onChange([from, scalar(v)], typing)}
        />
      </span>
    );
  }
  if (kind === "checkbox") {
    return (
      <Select
        size="sm"
        aria-label="Value"
        selectedKey={isUnchecked(value) ? "false" : "true"}
        onSelectionChange={(key) => onChange(key === "true")}
      >
        <SelectItem id="true">Checked</SelectItem>
        <SelectItem id="false">Unchecked</SelectItem>
      </Select>
    );
  }
  if (kind === "options") {
    const options = optionsOf(property);
    const multiple = condition.op === "in" || condition.op === "notIn";
    if (multiple) {
      const selected = Array.isArray(value) ? value.map(String) : [];
      return (
        <span className="flex flex-wrap gap-x-3 gap-y-1 py-1" role="group" aria-label="Values">
          {options.map((o) => (
            <Checkbox
              key={o.id}
              isSelected={selected.includes(o.name)}
              onChange={(checked) =>
                onChange(checked ? [...selected, o.name] : selected.filter((n) => n !== o.name))
              }
            >
              {o.name}
            </Checkbox>
          ))}
        </span>
      );
    }
    return (
      <Select
        size="sm"
        aria-label="Value"
        selectedKey={typeof value === "string" && value ? value : NO_OPTION}
        onSelectionChange={(key) => onChange(key === null || key === NO_OPTION ? "" : String(key))}
      >
        {[
          <SelectItem key={NO_OPTION} id={NO_OPTION}>
            Select an option
          </SelectItem>,
          ...options.map((o) => (
            <SelectItem key={o.id} id={o.name}>
              {o.name}
            </SelectItem>
          )),
        ]}
      </Select>
    );
  }
  if (kind === "pages") {
    const multiple = condition.op === "in" || condition.op === "notIn";
    const ids = (Array.isArray(value) ? value : [value]).filter(
      (v): v is string => typeof v === "string" && v !== "",
    );
    return (
      <RelationValueButton
        property={property}
        ids={ids}
        multiple={multiple}
        onChange={(next) => onChange(multiple ? next : (next[0] ?? ""))}
      />
    );
  }
  if (kind === "people") {
    const multiple = condition.op === "in" || condition.op === "notIn";
    return (
      <PersonValueButton
        values={conditionValues(condition)}
        multiple={multiple}
        onChange={(next) => onChange(multiple ? next : (next[0] ?? ""))}
      />
    );
  }
  if (kind === "date") {
    return <DateValue value={value} onChange={onChange} />;
  }
  if (type === "uniqueId") {
    // Typed as the IDs read ("LYD-12") or as the number.
    const prefix = property.config.prefix;
    return (
      <TextField
        size="sm"
        aria-label={label}
        placeholder={prefix ? `${prefix}-1` : "1"}
        defaultValue={typeof value === "number" ? formatUniqueId(value, prefix) : ""}
        onChange={(text) => onChange(parseUniqueId(text, prefix), true)}
        className="w-24"
      />
    );
  }
  if (kind === "number") {
    return <NumberValue label={label} value={value} onChange={onChange} />;
  }
  return <TextValue label={label} value={value} onChange={onChange} />;
}

// A text field, not NumberField: the filter follows every keystroke, and NumberField only reports a
// value once the field loses focus.
function NumberValue({
  label,
  value,
  onChange,
}: {
  label: string;
  value: FilterValue | undefined;
  onChange: (value: FilterValue, typing?: boolean) => void;
}) {
  const [text, setText] = useState(
    typeof value === "number" || typeof value === "string" ? String(value) : "",
  );
  return (
    <TextField
      size="sm"
      aria-label={label}
      inputMode="decimal"
      value={text}
      onChange={(next) => {
        setText(next);
        onChange(parseNumberInput(next), true);
      }}
      isInvalid={text.trim() !== "" && parseNumberInput(text) === null}
      errorMessage="Not a number"
      className="w-24"
    />
  );
}

function TextValue({
  label = "Value",
  value,
  onChange,
}: {
  label?: string;
  value: FilterValue | undefined;
  onChange: (value: FilterValue, typing?: boolean) => void;
}) {
  return (
    <TextField
      size="sm"
      aria-label={label}
      placeholder="Value"
      defaultValue={typeof value === "string" || typeof value === "number" ? String(value) : ""}
      onChange={(text) => onChange(text, true)}
      className="w-40"
    />
  );
}

// An exact date or a relative one (today, a week ago, …).
function DateValue({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (value: FilterValue) => void;
}) {
  const relative = isRelativeDate(value) ? value : null;
  const mode = relative
    ? String(RELATIVE_DATES.findIndex((r) => relativeLabel(r.value) === relativeLabel(relative)))
    : "exact";
  return (
    <span className="flex items-center gap-1">
      <Select
        size="sm"
        aria-label="Date"
        selectedKey={mode === "-1" ? "exact" : mode}
        onSelectionChange={(key) => {
          const v = String(key);
          if (v === "exact") onChange(typeof value === "string" ? value : "");
          else onChange(RELATIVE_DATES[Number(v)]!.value);
        }}
      >
        {[
          ...RELATIVE_DATES.map((r, i) => (
            <SelectItem key={r.label} id={String(i)}>
              {r.label}
            </SelectItem>
          )),
          <SelectItem key="exact" id="exact">
            Exact date
          </SelectItem>,
        ]}
      </Select>
      {!relative && (
        <DatePicker
          size="sm"
          aria-label="Exact date"
          value={typeof value === "string" ? (parseDateText(value)?.slice(0, 10) ?? null) : null}
          onChange={(iso) => onChange(iso ?? "")}
          className="w-36"
        />
      )}
    </span>
  );
}
