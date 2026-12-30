// A property's settings (from a column header or a card): name, type with its configuration
// (options, relation target, rollup, formula, number format), and the view actions on it.
import {
  useApp,
  useInlineEdit,
  useOps,
  useQuery,
  useQuerySelect,
  useTab,
  useWorkspace,
} from "@lydie/plugin-api";
import {
  ADDABLE_TYPES,
  addCondition,
  allColumns,
  canGroupBy,
  countConditions,
  formatsNumbers,
  fromRoot,
  isStoredType,
  numberConfig,
  OptionList,
  parseExpression,
  ROLLUP_FUNCTIONS,
  sortable,
  toRoot,
  TYPE_LABELS,
  TypeIcon,
  useDatabase,
  withColumn,
} from "@lydie/plugin-api/databases";
import type {
  DatabaseProperty,
  FilterNode,
  PropertyConfig,
  PropertyType,
  RollupFunction,
} from "@lydie/plugin-api/databases";
import {
  Button,
  DownRegular,
  SearchField,
  Select,
  SelectItem,
  Switch,
  TextArea,
  TextField,
  UpRegular,
} from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";

import { useViewContext } from "./context.tsx";
import { conditionOn, FilterEditor } from "./FilterBuilder.tsx";
import {
  insertItem,
  referenceItems,
  relationExample,
  searchReference,
} from "./formula-reference.ts";
import type { ReferenceItem } from "./formula-reference.ts";
import { notifyError } from "./notify.ts";
import { MenuButtonItem, PanelSection, PopoverButton } from "./ui.tsx";

const TYPE_GROUPS: readonly { title: string; types: readonly PropertyType[] }[] = [
  {
    title: "Basic",
    types: ["text", "number", "select", "multiSelect", "status", "date", "checkbox", "person"],
  },
  { title: "Links and files", types: ["url", "email", "phone", "files"] },
  { title: "From other pages", types: ["relation", "rollup", "formula"] },
  {
    title: "Automatic",
    types: ["uniqueId", "createdTime", "updatedTime", "createdBy", "updatedBy"],
  },
  { title: "Actions", types: ["button"] },
];

// Every type at a glance, two to a row; arrow keys move between them.
export function TypePicker({
  value,
  onPick,
}: {
  value: PropertyType | null;
  onPick: (type: PropertyType) => void;
}) {
  const listed = new Set(TYPE_GROUPS.flatMap((g) => g.types));
  const groups = [
    ...TYPE_GROUPS,
    // A type added to the contract later still shows.
    { title: "Other", types: ADDABLE_TYPES.filter((t) => !listed.has(t)) },
  ];
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys move between the type buttons inside
    <fieldset
      aria-label="Property type"
      className="flex min-w-0 flex-col gap-1"
      onKeyDown={(event) => {
        const step = { ArrowDown: 2, ArrowUp: -2, ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-type]")];
        const next = items[items.indexOf(document.activeElement as HTMLElement) + step];
        if (!next) return;
        event.preventDefault();
        next.focus();
      }}
    >
      {groups.map(
        (group) =>
          group.types.length > 0 && (
            <div key={group.title}>
              <p className="px-1.5 pt-1 pb-0.5 text-xs font-medium text-gray-500">{group.title}</p>
              <div className="grid grid-cols-2 gap-x-1">
                {group.types.map((type) => (
                  <Button
                    key={type}
                    variant="ghost"
                    data-type={type}
                    data-current={value === type || undefined}
                    aria-pressed={value === type}
                    aria-label={TYPE_LABELS[type]}
                    onPress={() => onPick(type)}
                    className="justify-start px-1.5 font-normal text-gray-800 data-current:font-medium"
                  >
                    <TypeIcon type={type} aria-hidden className="size-3.5 text-gray-500" />
                    <span className="truncate">{TYPE_LABELS[type]}</span>
                  </Button>
                ))}
              </div>
            </div>
          ),
      )}
    </fieldset>
  );
}

export function PropertyMenu({
  property,
  close,
}: {
  property: DatabaseProperty;
  close: () => void;
}) {
  const ops = useOps();
  const app = useApp();
  const { definition, view, updateView } = useViewContext();
  const isTitle = property.type === "title";
  const fail = (title: string) => notifyError(app, title);
  const name = useInlineEdit({
    value: property.name,
    commit: (draft) => {
      const next = draft.trim();
      if (next && next !== property.name)
        return ops.database
          .renameProperty({ id: property.id, name: next })
          .catch(fail("Could not rename"));
    },
  });
  const columns = allColumns(definition, view);
  return (
    <div className="flex w-72 flex-col" data-testid="property-menu">
      <div className="p-2">
        <TextField
          aria-label="Property name"
          value={name.draft}
          onChange={(text) => {
            if (!name.editing) name.start();
            name.setDraft(text);
          }}
          onBlur={() => void name.finish()}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              void name.finish();
              close();
            }
          }}
        />
      </div>
      {!isTitle && (
        <PanelSection title="Type">
          <TypeSettings property={property} close={close} />
        </PanelSection>
      )}
      <PanelSection>
        {sortable(property.type) && (
          <>
            <MenuButtonItem
              onPress={() => {
                close();
                updateView(
                  {
                    sorts: [
                      { propertyId: property.id, direction: "asc" },
                      ...view.config.sorts.filter((s) => s.propertyId !== property.id),
                    ],
                  },
                  { label: "Sort" },
                );
              }}
            >
              ↑ Sort ascending
            </MenuButtonItem>
            <MenuButtonItem
              onPress={() => {
                close();
                updateView(
                  {
                    sorts: [
                      { propertyId: property.id, direction: "desc" },
                      ...view.config.sorts.filter((s) => s.propertyId !== property.id),
                    ],
                  },
                  { label: "Sort" },
                );
              }}
            >
              ↓ Sort descending
            </MenuButtonItem>
          </>
        )}
        {view.config.sorts.some((s) => s.propertyId === property.id) && (
          <MenuButtonItem
            onPress={() => {
              close();
              updateView(
                { sorts: view.config.sorts.filter((s) => s.propertyId !== property.id) },
                { label: "Remove sort" },
              );
            }}
          >
            Remove sort
          </MenuButtonItem>
        )}
        <MenuButtonItem
          onPress={() => {
            close();
            updateView(
              {
                filter: fromRoot(
                  addCondition(
                    toRoot(view.config.filter),
                    [],
                    conditionOn(property, definition.properties),
                  ),
                ),
              },
              { label: "Add filter" },
            );
          }}
        >
          Filter by this
        </MenuButtonItem>
        {isStoredType(property.type) && (
          <MenuButtonItem
            onPress={() => {
              close();
              app.overlays.open("databases.automations", {
                databaseId: property.databaseId,
                propertyId: property.id,
              });
            }}
          >
            Add automation when this changes
          </MenuButtonItem>
        )}
        {canGroupBy(property) && (
          <MenuButtonItem
            onPress={() => {
              close();
              updateView(
                { groupBy: { propertyId: property.id, direction: "asc" } },
                { label: "Group" },
              );
            }}
          >
            Group by this
          </MenuButtonItem>
        )}
        {!isTitle && (
          <MenuButtonItem
            onPress={() => {
              close();
              updateView(
                { columns: withColumn(columns, property.id, { visible: false }) },
                { label: "Hide property" },
              );
            }}
          >
            Hide in view
          </MenuButtonItem>
        )}
      </PanelSection>
      {!isTitle && (
        <PanelSection>
          <MenuButtonItem
            danger
            onPress={() => {
              close();
              void ops.database
                .deleteProperty({ id: property.id })
                .catch(fail("Could not delete the property"));
            }}
          >
            Delete property
          </MenuButtonItem>
        </PanelSection>
      )}
    </div>
  );
}

function TypeSettings({ property, close }: { property: DatabaseProperty; close: () => void }) {
  const ops = useOps();
  const app = useApp();
  const fail = notifyError(app, "Could not change the property");
  const changeType = (type: PropertyType, config?: PropertyConfig) =>
    void ops.database
      .changePropertyType({ id: property.id, type, ...(config ? { config } : {}) })
      .catch(fail);
  const updateConfig = (config: PropertyConfig) =>
    void ops.database.updateProperty({ id: property.id, config }).catch(fail);
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="flex flex-col gap-2 px-2 pb-1">
      <Button
        variant="secondary"
        aria-expanded={choosing}
        onPress={() => setChoosing(!choosing)}
        className="w-full justify-start font-normal"
      >
        <TypeIcon type={property.type} aria-hidden className="size-3.5 text-gray-500" />
        <span className="grow text-left">{TYPE_LABELS[property.type]}</span>
        {choosing ? (
          <UpRegular aria-hidden className="text-gray-500" />
        ) : (
          <DownRegular aria-hidden className="text-gray-500" />
        )}
      </Button>
      {choosing && (
        <TypePicker
          value={property.type}
          onPick={(type) => {
            setChoosing(false);
            if (type === property.type) return;
            // Relations and rollups need a target first; pick it below.
            if (type === "relation" || type === "rollup") changeType(type, {});
            else changeType(type);
          }}
        />
      )}
      {(property.type === "select" ||
        property.type === "multiSelect" ||
        property.type === "status") && (
        <div className="-mx-2">
          <OptionList property={property} />
        </div>
      )}
      {property.type === "rollup" && <RollupSettings property={property} onChange={updateConfig} />}
      {property.type === "formula" && <FormulaEditor property={property} onSave={updateConfig} />}
      {formatsNumbers(property.type) && (
        <Select
          aria-label="Number format"
          selectedKey={numberConfig(property).numberFormat ?? "number"}
          onSelectionChange={(key) =>
            updateConfig({
              ...property.config,
              numberFormat: key as PropertyConfig["numberFormat"],
            })
          }
        >
          <SelectItem id="number">Number</SelectItem>
          <SelectItem id="integer">Integer</SelectItem>
          <SelectItem id="commas">Number with commas</SelectItem>
          <SelectItem id="percent">Percent</SelectItem>
          <SelectItem id="currency">Currency</SelectItem>
        </Select>
      )}
      {property.type === "relation" && (
        <RelationSettings
          property={property}
          onChange={(config) => changeType("relation", config)}
        />
      )}
      {property.type === "uniqueId" && (
        <PrefixInput
          key={property.config.prefix ?? ""}
          property={property}
          onSave={updateConfig}
          onInvalid={() =>
            app.notify({
              title: "Could not change the prefix",
              description: "Use letters and digits, starting with a letter (up to 16).",
              kind: "error",
            })
          }
        />
      )}
      {property.type === "button" && (
        <>
          <p className="text-xs text-gray-600" data-testid="button-summary">
            {(property.config.button?.actions.length ?? 0) === 0
              ? "Pressing it does nothing yet."
              : `Runs ${property.config.button!.actions.length === 1 ? "1 action" : `${property.config.button!.actions.length} actions`} on its page.`}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onPress={() => {
              close();
              app.overlays.open("databases.automations", {
                databaseId: property.databaseId,
                buttonId: property.id,
              });
            }}
          >
            Edit button…
          </Button>
        </>
      )}
      {((!isStoredType(property.type) &&
        property.type !== "formula" &&
        property.type !== "rollup" &&
        property.type !== "button") ||
        property.type === "uniqueId") && (
        <p className="text-xs text-gray-500">Filled in automatically.</p>
      )}
    </div>
  );
}

// "LYD" makes IDs read LYD-1, LYD-2…; saved on Enter or when the field loses focus.
function PrefixInput({
  property,
  onSave,
  onInvalid,
}: {
  property: DatabaseProperty;
  onSave: (config: PropertyConfig) => void;
  onInvalid: () => void;
}) {
  const saved = property.config.prefix ?? "";
  const text = useInlineEdit({
    value: saved,
    commit: (draft) => {
      const prefix = draft.trim();
      if (prefix === saved) return;
      if (prefix !== "" && !/^[A-Za-z][A-Za-z0-9]{0,15}$/.test(prefix)) return onInvalid();
      const config: PropertyConfig = { ...property.config, prefix };
      if (!prefix) delete config.prefix;
      onSave(config);
    },
  });
  return (
    <TextField
      label="Prefix"
      value={text.draft}
      placeholder="e.g. LYD"
      maxLength={16}
      onChange={(next) => {
        if (!text.editing) text.start();
        text.setDraft(next);
      }}
      onBlur={() => void text.finish()}
      onKeyDown={(event) => {
        if (event.key === "Enter") void text.finish();
      }}
    />
  );
}

function RelationSettings({
  property,
  onChange,
}: {
  property: DatabaseProperty;
  onChange: (config: PropertyConfig) => void;
}) {
  const app = useApp();
  const tabId = useTab()?.id ?? null;
  const workspace = useWorkspace();
  const { data: databases } = useQuery("database.list", { workspaceId: workspace.workspaceId });
  const relation = property.config.relation;
  const other =
    databases.find((d) => d.id === relation?.databaseId)?.title ?? "the other collection";
  const fail = notifyError(app, "Could not change the property");
  // Showing the link on the other side too (the default for a new relation) creates the reverse
  // property there; turning that off is done by deleting the reverse property.
  const showOnOther = (config: PropertyConfig) =>
    void app.backend.ops.database
      .updateProperty({ id: property.id, config }, { scope: tabId ?? app.historyScope() })
      .catch(fail);
  const pickTarget = (databaseId: string) => {
    // The same collection again keeps the settings (and the filter, which names its properties).
    if (relation && databaseId === relation.databaseId) return;
    const next: PropertyConfig = {
      ...property.config,
      relation: {
        databaseId,
        twoWay: relation?.twoWay ?? false,
        reversePropertyId: relation?.reversePropertyId ?? null,
        limit: relation?.limit ?? "many",
      },
    };
    if (relation) return onChange(next);
    // A new relation: the target and its other side in one step.
    void app.backend
      .transaction(
        "Relation",
        async (tx) => {
          await tx.database.changePropertyType({ id: property.id, type: "relation", config: next });
          await tx.database.updateProperty({
            id: property.id,
            config: { ...next, relation: { ...next.relation!, twoWay: true } },
          });
        },
        { scope: tabId ?? app.historyScope() },
      )
      .catch(fail);
  };
  return (
    <div className="flex flex-col gap-2">
      <Select
        label="Related collection"
        placeholder="Choose a collection…"
        selectedKey={relation?.databaseId ?? null}
        onSelectionChange={(key) => key && pickTarget(String(key))}
      >
        {databases.map((d) => (
          <SelectItem key={d.id} id={d.id}>
            {d.title}
          </SelectItem>
        ))}
      </Select>
      {relation && (
        <Switch
          isSelected={relation.limit === "one"}
          onChange={(one) =>
            onChange({
              ...property.config,
              relation: { ...relation, limit: one ? "one" : "many" },
            })
          }
        >
          Limit to one page
        </Switch>
      )}
      {relation && (
        <Switch
          isSelected={relation.twoWay}
          isDisabled={relation.twoWay}
          onChange={(on) =>
            on && showOnOther({ ...property.config, relation: { ...relation, twoWay: true } })
          }
        >
          Also show on {other}
        </Switch>
      )}
      {relation && (
        <ChoiceFilter
          databaseId={relation.databaseId}
          other={other}
          filter={relation.filter ?? null}
          onChange={(filter, coalesce) =>
            void app.backend.ops.database
              .updateProperty(
                {
                  id: property.id,
                  config: { ...property.config, relation: { ...relation, filter } },
                },
                {
                  scope: tabId ?? app.historyScope(),
                  label: "Limit choices",
                  ...(coalesce ? { coalesce: `${property.id}:${coalesce}` } : {}),
                },
              )
              .catch(fail)
          }
        />
      )}
    </div>
  );
}

// "Limit choices": which pages of the other collection the picker offers, as a filter over that
// collection's properties (`relation.filter`). Values already set are kept.
function ChoiceFilter({
  databaseId,
  other,
  filter,
  onChange,
}: {
  databaseId: string;
  other: string;
  filter: FilterNode | null;
  onChange: (filter: FilterNode | null, coalesce?: string) => void;
}) {
  const target = useDatabase(databaseId).definition;
  const rules = countConditions(filter);
  return (
    <div className="flex items-center gap-2" data-testid="relation-choices">
      <span className="grow text-sm text-gray-800">
        Offer
        <span className="block text-xs text-gray-500">
          {rules === 0
            ? `Every page in ${other}`
            : `Pages in ${other} matching ${rules} ${rules === 1 ? "rule" : "rules"}`}
        </span>
      </span>
      {target && (
        <PopoverButton
          label="Limit choices"
          button={rules === 0 ? "Limit…" : "Edit…"}
          variant="secondary"
          size="xs"
          placement="right top"
        >
          {() => (
            <div className="flex flex-col">
              <p className="px-3 pt-3 text-xs text-gray-500">
                Only pages in {other} that match are offered when picking a value. Pages already
                linked stay linked.
              </p>
              <FilterEditor
                properties={target.properties}
                filter={filter}
                onChange={onChange}
                className="w-[640px] max-w-[90vw] p-3"
                empty="No rules yet: every page is offered."
              />
            </div>
          )}
        </PopoverButton>
      )}
      {rules > 0 && (
        <Button variant="ghost" size="xs" onPress={() => onChange(null)}>
          Clear
        </Button>
      )}
    </div>
  );
}

function RollupSettings({
  property,
  onChange,
}: {
  property: DatabaseProperty;
  onChange: (config: PropertyConfig) => void;
}) {
  const { definition } = useViewContext();
  const rollup = property.config.rollup;
  const relations = definition.properties.filter((p) => p.type === "relation");
  const relation = relations.find((p) => p.id === rollup?.relationPropertyId) ?? relations[0];
  const target = useDatabase(relation?.config.relation?.databaseId ?? null).definition;
  if (relations.length === 0) {
    return <p className="text-xs text-gray-500">Add a relation property first.</p>;
  }
  const set = (patch: Partial<NonNullable<PropertyConfig["rollup"]>>) => {
    const relationPropertyId =
      patch.relationPropertyId ?? rollup?.relationPropertyId ?? relation!.id;
    const targetPropertyId =
      patch.targetPropertyId ?? rollup?.targetPropertyId ?? target?.properties[0]?.id;
    if (!targetPropertyId) return;
    onChange({
      ...property.config,
      rollup: {
        relationPropertyId,
        targetPropertyId,
        function: patch.function ?? rollup?.function ?? "showOriginal",
      },
    });
  };
  return (
    <div className="flex flex-col gap-1">
      <Select
        aria-label="Rollup relation"
        placeholder="Relation…"
        selectedKey={rollup?.relationPropertyId ?? null}
        onSelectionChange={(key) => key && set({ relationPropertyId: String(key) })}
      >
        {relations.map((p) => (
          <SelectItem key={p.id} id={p.id}>
            {p.name}
          </SelectItem>
        ))}
      </Select>
      <Select
        aria-label="Rollup property"
        placeholder="Property…"
        selectedKey={rollup?.targetPropertyId ?? null}
        onSelectionChange={(key) => key && set({ targetPropertyId: String(key) })}
      >
        {/* Formulas and rollups of the related collection count too (LYD-487); a rollup of a
            relation to its own collection cannot roll up itself. */}
        {(target?.properties ?? [])
          .filter((p) => p.id !== property.id)
          .map((p) => (
            <SelectItem key={p.id} id={p.id}>
              {p.name}
            </SelectItem>
          ))}
      </Select>
      <Select
        aria-label="Rollup function"
        selectedKey={rollup?.function ?? "showOriginal"}
        onSelectionChange={(key) => set({ function: key as RollupFunction })}
      >
        {ROLLUP_FUNCTIONS.map((f) => (
          <SelectItem key={f} id={f}>
            {f.replace(/([A-Z])/g, " $1").toLowerCase()}
          </SelectItem>
        ))}
      </Select>
    </div>
  );
}

// The formula editor: an Obsidian Bases expression, checked with the contract's parser as you type,
// with a reference of the collection's properties and the functions (LYD-500) that inserts at
// the cursor.
export function FormulaEditor({
  property,
  onSave,
}: {
  property: DatabaseProperty;
  onSave: (config: PropertyConfig) => void;
}) {
  const { definition } = useViewContext();
  const saved = property.config.expression ?? "";
  const [text, setText] = useState(saved);
  const [open, setOpen] = useState(!saved.trim());
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // The selection as last seen in the field (null: never focused, insert at the end).
  const selection = useRef<{ start: number; end: number } | null>(null);
  let error: string | null = null;
  if (text.trim()) {
    try {
      parseExpression(text);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const items = referenceItems(definition.properties, property.id);
  const groups = searchReference(items, query);
  const active =
    groups.flatMap((g) => g.items).find((i) => i.id === activeId) ?? groups[0]?.items[0] ?? null;
  const insert = (item: ReferenceItem) => {
    const at = selection.current ?? { start: text.length, end: text.length };
    const next = insertItem(text, at.start, at.end, item);
    setText(next.text);
    selection.current = { start: next.caret, end: next.caret };
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  return (
    <div className="flex flex-col gap-1" data-testid="formula-editor">
      <TextArea
        ref={field}
        aria-label="Formula"
        aria-invalid={error !== null}
        value={text}
        rows={3}
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onSelect={(event) => {
          const el = event.currentTarget;
          selection.current = { start: el.selectionStart, end: el.selectionEnd };
        }}
        className="font-mono text-xs"
      />
      <p role="status" className={`text-xs ${error ? "text-red-600" : "text-gray-500"}`}>
        {error ?? (text.trim() ? "Valid formula" : "Write an expression, e.g. Price * Quantity")}
      </p>
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={open}
          onPress={() => setOpen(!open)}
          className="font-normal text-gray-600"
        >
          Functions
          {open ? <UpRegular aria-hidden /> : <DownRegular aria-hidden />}
        </Button>
        <Button
          size="sm"
          isDisabled={error !== null || text === saved}
          onPress={() => onSave({ ...property.config, expression: text })}
        >
          Save formula
        </Button>
      </div>
      {open && (
        <div
          className="flex flex-col rounded-lg border border-gray-100"
          data-testid="formula-reference"
        >
          <SearchField
            size="sm"
            aria-label="Search functions and properties"
            placeholder="Search"
            value={query}
            onChange={setQuery}
            className="p-1 pb-0"
          />
          <div className="max-h-52 overflow-y-auto">
            {groups.map((g) => (
              <PanelSection key={g.group} title={g.group}>
                {g.items.map((item) => (
                  // Hover or focus picks the item the line below describes.
                  <div
                    key={item.id}
                    onMouseEnter={() => setActiveId(item.id)}
                    onFocus={() => setActiveId(item.id)}
                  >
                    <MenuButtonItem onPress={() => insert(item)}>
                      <span className="shrink-0 font-mono text-xs">
                        {item.kind === "function" || item.kind === "method"
                          ? `${item.label}()`
                          : item.label}
                      </span>
                      <span className="truncate text-xs text-gray-500">{item.description}</span>
                    </MenuButtonItem>
                  </div>
                ))}
              </PanelSection>
            ))}
            {groups.length === 0 && (
              <p className="px-3 py-2 text-xs text-gray-500">Nothing matches</p>
            )}
          </div>
          {active && <ReferenceDetail item={active} />}
        </div>
      )}
    </div>
  );
}

// The item under the pointer or focus: its signature, what it does and an example.
function ReferenceDetail({ item }: { item: ReferenceItem }) {
  const { definition: target } = useDatabase(item.relationTo ?? null);
  const example = item.relationTo
    ? relationExample(item.signature, target?.properties ?? null)
    : item.example;
  return (
    <div
      className="flex flex-col gap-0.5 border-t border-gray-100 px-2.5 py-2 text-xs"
      data-testid="formula-reference-detail"
    >
      <code className="font-mono text-gray-900">{item.signature}</code>
      <p className="text-gray-600">{item.description}</p>
      <code className="font-mono break-all text-gray-500">{example}</code>
    </div>
  );
}

type AddStep = { step: "type" } | { step: "relation"; target: string; twoWay: boolean };

// Adding a property from the table's "+" column (or a card): name it, pick a type, done. A
// relation asks for the collection it links to first. Enter in the name adds a text property.
export function AddPropertyForm({ close }: { close: () => void }) {
  const ops = useOps();
  const app = useApp();
  const { databaseId, definition } = useViewContext();
  const [name, setName] = useState("");
  // A relation is two-way by default: the link shows on both sides unless unchecked.
  const [step, setStep] = useState<AddStep>({ step: "type" });
  const workspace = useWorkspace();
  const { data: databases } = useQuery("database.list", { workspaceId: workspace.workspaceId });
  const databaseTitle = useQuerySelect(
    "doc.get",
    { id: databaseId },
    (s) => s.data[0]?.document.title ?? "",
  );
  const add = (type: PropertyType) => {
    if (type === "relation" && step.step !== "relation")
      return setStep({ step: "relation", target: "", twoWay: true });
    const relation = step.step === "relation" ? step : null;
    if (type === "relation" && !relation?.target) return;
    const taken = new Set(definition.properties.map((p) => p.name.toLowerCase()));
    let finalName = name.trim() || TYPE_LABELS[type];
    for (let i = 2; taken.has(finalName.toLowerCase()); i++)
      finalName = `${name.trim() || TYPE_LABELS[type]} ${i}`;
    const twoWay = type === "relation" && relation?.twoWay === true;
    const config: PropertyConfig =
      type === "relation" && relation
        ? {
            relation: {
              databaseId: relation.target,
              twoWay,
              reversePropertyId: null,
              limit: "many",
            },
          }
        : {};
    close();
    void ops.database
      .addProperty({
        databaseId,
        name: finalName,
        type,
        config,
        ...(twoWay ? { reverseName: databaseTitle || "Related" } : {}),
      })
      // A new button is set up at once: what it does is the point of it.
      .then((p) => {
        if (type === "button") {
          app.overlays.open("databases.automations", { databaseId, buttonId: p.id });
        }
      })
      .catch(notifyError(app, "Could not add the property"));
  };
  return (
    <form
      className="flex w-72 flex-col gap-2 p-2"
      aria-label="New property"
      onSubmit={(event) => {
        event.preventDefault();
        add(step.step === "relation" ? "relation" : "text");
      }}
    >
      <TextField
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the popover opened to name the property
        autoFocus
        aria-label="Property name"
        placeholder="Property name"
        value={name}
        onChange={setName}
      />
      {step.step === "type" ? (
        <TypePicker value={null} onPick={add} />
      ) : (
        <>
          <Button
            variant="ghost"
            size="xs"
            onPress={() => setStep({ step: "type" })}
            className="self-start text-gray-500"
          >
            ← All types
          </Button>
          <Select
            aria-label="Related collection"
            placeholder="Related collection…"
            selectedKey={step.target || null}
            onSelectionChange={(key) =>
              setStep({ ...step, target: key === null ? "" : String(key) })
            }
          >
            {databases.map((d) => (
              <SelectItem key={d.id} id={d.id}>
                {d.title}
              </SelectItem>
            ))}
          </Select>
          <Switch isSelected={step.twoWay} onChange={(twoWay) => setStep({ ...step, twoWay })}>
            Also show on{" "}
            {databases.find((d) => d.id === step.target)?.title ?? "the other collection"}
          </Switch>
          <Button type="submit" isDisabled={!step.target}>
            Add relation
          </Button>
        </>
      )}
    </form>
  );
}
