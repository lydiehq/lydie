// The view toolbar: "Filter", "Display" (sort, group and sub-group, what the view type needs,
// visible properties), search and "New". It stays this short on purpose: a new
// setting goes inside Display. It never wraps: beside it the view tabs scroll.
// Changes to the view are personal until saved (`ViewContext.updateView`); the search is per tab
// and never saved.
import {
  activeSorts,
  allColumns,
  canGroupBy,
  chartKind,
  chartMeasure,
  COLORS,
  groupChoices,
  groupsSpanYears,
  heatmapDateProperty,
  MAX_WEEKS,
  measureCandidates,
  measureProperty,
  movedColumns,
  moveGroup,
  showGroup,
  sortable,
  TypeIcon,
  useDatabaseView,
  useGroupLabel,
  withBucket,
  withColumn,
  withOrder,
} from "@lydie/plugin-api/databases";
import type {
  ChartKind,
  ChartMeasure,
  ChartSettings as ChartConfig,
  Color,
  DatabaseProperty,
  GroupBy,
  GroupKey,
  Sort,
  ViewGroup,
} from "@lydie/plugin-api/databases";
import {
  Button,
  CloseRegular,
  DotsVerticalRegular,
  DownRegular,
  Filter2Regular,
  Input,
  Search2Regular,
  Select,
  SelectItem,
  Settings6Regular,
  Switch,
  UpRegular,
} from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";

import { useDraft, useViewContext } from "./context.tsx";
import { useDragState } from "./drag-state.ts";
import { FILTER_MENU, useFilterUi } from "./filter-ui.tsx";
import { NewButton } from "./NewButton.tsx";
import { PopoverButton } from "./ui.tsx";
import { FilterMenu } from "./ViewChips.tsx";

// Select keys cannot be empty; this one stands for "no property".
const NONE = "__none";
const MANUAL = "manual";

// Below this width of the bar (a phone, a narrow panel) Filter and Display show only their icons,
// with their names as tooltips, so the view tabs beside them keep room; and an open search lies
// over the tabs, since the field and the tabs do not fit side by side.
const NARROW_BAR = 480;

export function Toolbar({
  search,
  onSearch,
  onNew,
}: {
  search: string;
  onSearch: (q: string) => void;
  // From this template, or an empty page (null); absent: the default template, if any.
  onNew: (templateId?: string | null) => void;
}) {
  const ui = useFilterUi();
  const { ref, narrow } = useNarrowBar();
  const [searching, setSearching] = useState(false);
  const over = narrow && (searching || search !== "");
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label="View settings"
      className={`flex shrink-0 items-center gap-0.5 pb-1.5 ${over ? "absolute inset-0 z-10 bg-surface pt-1" : ""}`}
    >
      <PopoverButton
        label="Filter"
        button={
          <>
            <Filter2Regular aria-hidden />
            {!narrow && "Filter"}
          </>
        }
        size={narrow ? "icon-sm" : "sm"}
        isOpen={ui.open.kind === "menu"}
        onOpenChange={(open) => (open ? ui.show(FILTER_MENU) : ui.hide(FILTER_MENU))}
      >
        {(close) => <FilterMenu close={close} />}
      </PopoverButton>
      <PopoverButton
        label="Display"
        button={
          <>
            <Settings6Regular aria-hidden />
            {!narrow && "Display"}
          </>
        }
        size={narrow ? "icon-sm" : "sm"}
        placement="bottom end"
      >
        {() => <DisplayMenu />}
      </PopoverButton>
      <Search
        search={search}
        onSearch={onSearch}
        open={searching}
        onOpen={setSearching}
        fill={over}
      />
      <NewButton onNew={onNew} />
    </div>
  );
}

// The bar is the toolbar's parent (tabs and toolbar on one line, `relative` for the open search).
function useNarrowBar() {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const bar = ref.current?.parentElement;
    if (!bar) return;
    const measure = () => setNarrow(bar.clientWidth < NARROW_BAR);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  return { ref, narrow };
}

// A magnifier until used: the field shows while it has focus or a query. The field stays mounted
// and its box grows out of the magnifier (and shrinks back into it), the glyph staying put.
// `fill`: the field takes the toolbar's free width instead of its own.
function Search({
  search,
  onSearch,
  open,
  onOpen: setOpen,
  fill,
}: {
  search: string;
  onSearch: (q: string) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
  fill: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const expanded = open || search !== "";
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  return (
    <div
      className={`relative flex h-7.5 items-center transition-[width] duration-200 ease-out-strong motion-reduce:transition-none ${fill ? "min-w-0 flex-1" : `flex-none ${expanded ? "w-40" : "w-7.5"}`}`}
    >
      {/* An sm field among the toolbar's sm buttons, so the toolbar keeps its height while searching. */}
      <Input
        ref={input}
        size="sm"
        type="search"
        aria-label="Search this view"
        placeholder="Search…"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          onSearch("");
          setOpen(false);
        }}
        // Visible at once when it opens: a field still fading in from `invisible` takes no focus.
        className={`w-full pl-7 duration-150 motion-reduce:transition-none ${expanded ? "transition-opacity" : "invisible opacity-0 transition-[opacity,visibility]"}`}
      />
      {expanded ? (
        <Search2Regular
          aria-hidden
          className="pointer-events-none absolute left-[7px] size-4 text-gray-500"
        />
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Search this view"
          className="absolute inset-0 text-gray-500"
          onPress={() => setOpen(true)}
        >
          <Search2Regular aria-hidden />
        </Button>
      )}
    </div>
  );
}

function DisplayMenu() {
  const { definition, view } = useViewContext();
  const hidden = allColumns(definition, view).filter((c) => !c.visible).length;
  if (view.type === "chart") {
    // A chart has no rows to sort and no columns to show: what it draws, and what it splits by.
    const kind = chartKind(view.config.layout.chart);
    return (
      <div className="flex w-96 flex-col divide-y divide-gray-100" data-testid="display-menu">
        <ChartSettings />
        {kind !== "number" && kind !== "heatmap" && (
          <DisplaySection title="Group">
            <GroupMenu />
          </DisplaySection>
        )}
      </div>
    );
  }
  return (
    <div className="flex w-96 flex-col divide-y divide-gray-100" data-testid="display-menu">
      <DisplaySection title="Sort">
        <SortMenu />
      </DisplaySection>
      <DisplaySection title="Group">
        <GroupMenu />
      </DisplaySection>
      <ViewSettings />
      <DisplaySection title={hidden ? `Properties · ${hidden} hidden` : "Properties"}>
        <PropertiesMenu />
      </DisplaySection>
    </div>
  );
}

function DisplaySection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5 p-3">
      <h3 className="text-xs font-medium text-gray-500">{title}</h3>
      {children}
    </section>
  );
}

// ---- Sort

function SortMenu() {
  const { definition, view, updateView } = useViewContext();
  const [stored, setStored] = useDraft(view.config.sorts);
  const sorts = activeSorts({ sorts: stored }, definition.properties);
  const inactive = stored.filter((s) => !sorts.includes(s));
  const candidates = definition.properties.filter((p) => sortable(p.type));
  const save = (shown: Sort[]) => {
    const next = [...shown, ...inactive];
    setStored(next);
    updateView({ sorts: next }, { label: "Change sort" });
  };
  const unused = candidates.find((p) => !sorts.some((s) => s.propertyId === p.id));
  return (
    <div className="flex flex-col gap-2" data-testid="sort-menu">
      {sorts.map((sort, i) => (
        <div key={`${sort.propertyId}-${i}`} className="flex items-center gap-1">
          <Select
            size="sm"
            aria-label="Sort by"
            className="min-w-0 flex-1"
            selectedKey={sort.propertyId}
            onSelectionChange={(key) =>
              save(sorts.map((s, j) => (j === i ? { ...s, propertyId: String(key) } : s)))
            }
          >
            {candidates.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </Select>
          <Select
            size="sm"
            aria-label="Direction"
            className="min-w-0 flex-1"
            selectedKey={sort.direction}
            onSelectionChange={(key) =>
              save(sorts.map((s, j) => (j === i ? { ...s, direction: key as "asc" | "desc" } : s)))
            }
          >
            <SelectItem id="asc">Ascending</SelectItem>
            <SelectItem id="desc">Descending</SelectItem>
          </Select>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Move sort up"
            isDisabled={i === 0}
            onPress={() => {
              const next = [...sorts];
              [next[i - 1], next[i]] = [next[i]!, next[i - 1]!];
              save(next);
            }}
            className="text-gray-500"
          >
            <UpRegular aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Remove sort"
            onPress={() => save(sorts.filter((_, j) => j !== i))}
            className="text-gray-500"
          >
            <CloseRegular aria-hidden />
          </Button>
        </div>
      ))}
      {unused && (
        <Button
          variant="ghost"
          size="sm"
          onPress={() => save([...sorts, { propertyId: unused.id, direction: "asc" }])}
          className="-ml-2 self-start"
        >
          + Add sort
        </Button>
      )}
    </div>
  );
}

// ---- Group (and sub-group on boards)

function GroupMenu() {
  const { definition, view, updateView } = useViewContext();
  const candidates = definition.properties.filter(canGroupBy);
  return (
    <div className="flex flex-col gap-2" data-testid="group-menu">
      <GroupPicker
        label={
          view.type === "board" ? "Columns by" : view.type === "chart" ? "Split by" : "Group by"
        }
        value={view.config.groupBy}
        candidates={candidates}
        allowNone={view.type !== "board"}
        onChange={(groupBy) => updateView({ groupBy }, { label: "Change grouping" })}
      />
      {view.type === "board" && (
        <GroupPicker
          label="Sub-group by"
          value={view.config.subGroupBy}
          candidates={candidates.filter((p) => p.id !== view.config.groupBy?.propertyId)}
          allowNone
          onChange={(subGroupBy) => updateView({ subGroupBy }, { label: "Change sub-grouping" })}
        />
      )}
    </div>
  );
}

function GroupPicker({
  label,
  value,
  candidates,
  allowNone,
  onChange,
}: {
  label: string;
  value: GroupBy | null;
  candidates: readonly DatabaseProperty[];
  allowNone: boolean;
  onChange: (value: GroupBy | null) => void;
}) {
  const property = candidates.find((p) => p.id === value?.propertyId);
  const groups = useGroups(value, false);
  const listed = useGroups(value?.order ? value : null, true);
  const automatic = groups?.map((g) => g.key);
  return (
    <div className="flex flex-col gap-1">
      <SettingRow label={label}>
        <Select
          size="sm"
          aria-label={label}
          placeholder="Choose…"
          selectedKey={value?.propertyId ?? (allowNone ? NONE : null)}
          onSelectionChange={(key) =>
            onChange(key && key !== NONE ? { propertyId: String(key), direction: "asc" } : null)
          }
        >
          {[
            ...(allowNone
              ? [
                  <SelectItem key={NONE} id={NONE}>
                    None
                  </SelectItem>,
                ]
              : []),
            ...candidates.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            )),
          ]}
        </Select>
      </SettingRow>
      {value && property && (
        <>
          {(property.type === "date" ||
            property.type === "createdTime" ||
            property.type === "updatedTime") && (
            <SettingRow label="Date grouping">
              <Select
                size="sm"
                aria-label="Date grouping"
                selectedKey={value.dateBucket ?? "month"}
                onSelectionChange={(key) =>
                  onChange(withBucket(value, key as NonNullable<GroupBy["dateBucket"]>))
                }
              >
                <SelectItem id="day">Day</SelectItem>
                <SelectItem id="week">Week</SelectItem>
                <SelectItem id="month">Month</SelectItem>
                <SelectItem id="year">Year</SelectItem>
              </Select>
            </SettingRow>
          )}
          <SettingRow label="Order">
            <Select
              size="sm"
              aria-label="Group order"
              selectedKey={value.order ? MANUAL : value.direction}
              onSelectionChange={(key) => {
                if (key !== MANUAL)
                  onChange({ ...withOrder(value, null), direction: key as "asc" | "desc" });
                else if (!value.order && automatic) onChange(withOrder(value, automatic));
              }}
            >
              <SelectItem id="asc">Ascending</SelectItem>
              <SelectItem id="desc">Descending</SelectItem>
              <SelectItem id={MANUAL} isDisabled={!automatic}>
                Manual
              </SelectItem>
            </Select>
          </SettingRow>
          {value.order && (
            <GroupOrderList
              value={value}
              property={property}
              automatic={groups ?? []}
              listed={listed ?? []}
              onChange={onChange}
            />
          )}
          <Switch
            isSelected={value.hideEmpty ?? false}
            onChange={(hideEmpty) => onChange({ ...value, hideEmpty })}
          >
            Hide empty groups
          </Switch>
        </>
      )}
    </div>
  );
}

// Every group the view shows, empty ones included, with or without its manual order (null while
// loading).
function useGroups(value: GroupBy | null, ordered: boolean): readonly ViewGroup[] | null {
  const { params } = useViewContext();
  const shape = useDatabaseView(
    value
      ? {
          ...params,
          view: {
            ...params.view,
            config: {
              ...params.view?.config,
              groupBy: { ...(ordered ? value : withOrder(value, null)), hideEmpty: false },
              subGroupBy: null,
            },
          },
          window: { offset: 0, limit: 0 },
        }
      : null,
  );
  if (!value || shape.isLoading) return null;
  return shape.groups;
}

const GROUP_MIME = "application/x-lydie-db-group";

// The groups of a manual order: drag or move the shown ones, switch any on or off.
function GroupOrderList({
  value,
  property,
  automatic,
  listed,
  onChange,
}: {
  value: GroupBy;
  property: DatabaseProperty;
  automatic: readonly ViewGroup[];
  listed: readonly ViewGroup[];
  onChange: (value: GroupBy) => void;
}) {
  const groupLabel = useGroupLabel();
  const entries = groupChoices(value, property, automatic, listed);
  const order = entries.flatMap(({ key, shown }) => (shown ? [key] : []));
  const spansYears = groupsSpanYears(
    property,
    entries.map(({ key }) => key),
  );
  const [over, setOver] = useDragState<string>();
  const set = (next: GroupKey[]) => onChange(withOrder(value, next));
  return (
    <div className="-mx-2 flex flex-col">
      <ul aria-label="Groups in this view">
        {entries.map(({ key, label: name, shown }, i) => {
          const id = JSON.stringify(key);
          const label = groupLabel(key, property, name, spansYears);
          return (
            <li
              key={id}
              draggable={shown}
              onDragStart={(event) => event.dataTransfer.setData(GROUP_MIME, id)}
              onDragOver={(event) => {
                if (!shown || !event.dataTransfer.types.includes(GROUP_MIME)) return;
                event.preventDefault();
                setOver(id);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(event) => {
                setOver(null);
                const raw = event.dataTransfer.getData(GROUP_MIME);
                if (!raw || !shown) return;
                event.preventDefault();
                set(moveGroup(order, JSON.parse(raw) as GroupKey, key, "before"));
              }}
              className={`group/property flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-gray-950/5 ${over === id ? "shadow-[inset_0_2px_0_var(--color-blue-500)]" : ""}`}
            >
              <DotsVerticalRegular
                aria-hidden
                className={`size-3.5 rotate-90 text-gray-400 ${shown ? "cursor-grab" : "invisible"}`}
              />
              <span className={`min-w-0 flex-1 truncate ${shown ? "" : "text-gray-500"}`}>
                {label}
              </span>
              {shown && (
                <span className="flex opacity-0 group-focus-within/property:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${label} up`}
                    isDisabled={i === 0}
                    onPress={() => set(moveGroup(order, key, order[i - 1]!, "before"))}
                    className="text-gray-500"
                  >
                    <UpRegular aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Move ${label} down`}
                    isDisabled={i === order.length - 1}
                    onPress={() => set(moveGroup(order, key, order[i + 1]!, "after"))}
                    className="text-gray-500"
                  >
                    <DownRegular aria-hidden />
                  </Button>
                </span>
              )}
              <Switch
                aria-label={`Show ${label}`}
                isSelected={shown}
                // A board without columns would leave nothing to drop a card on.
                isDisabled={shown && order.length === 1}
                onChange={(next) => set(showGroup(order, key, next))}
              />
            </li>
          );
        })}
      </ul>
      {entries.some((e) => !e.shown) && (
        <Button
          variant="ghost"
          size="sm"
          onPress={() => set(entries.map((e) => e.key))}
          className="self-start"
        >
          Show all
        </Button>
      )}
    </div>
  );
}

// A setting's name on the left, its control on the right. The control carries the accessible name
// (`aria-label`); the text is what the eye reads.
function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm text-gray-800">
      <span aria-hidden>{label}</span>
      {children}
    </div>
  );
}

// ---- Visible properties, in order

const COLUMN_MIME = "application/x-lydie-db-column";

function PropertiesMenu() {
  const { definition, view, updateView } = useViewContext();
  const columns = allColumns(definition, view);
  const [over, setOver] = useDragState<string>();
  const drop = (event: DragEvent, beforeId: string | null) => {
    const id = event.dataTransfer.getData(COLUMN_MIME);
    setOver(null);
    if (!id || id === beforeId) return;
    event.preventDefault();
    updateView({ columns: movedColumns(columns, id, beforeId) }, { label: "Reorder properties" });
  };
  return (
    <div className="-mx-2 flex flex-col" data-testid="properties-menu">
      <ul aria-label="Properties in this view">
        {columns.map((column) => (
          <li
            key={column.property.id}
            draggable
            onDragStart={(event) => event.dataTransfer.setData(COLUMN_MIME, column.property.id)}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(COLUMN_MIME)) return;
              event.preventDefault();
              setOver(column.property.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(event) => drop(event, column.property.id)}
            className={`group/property flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-gray-950/5 ${over === column.property.id ? "shadow-[inset_0_2px_0_var(--color-blue-500)]" : ""}`}
          >
            <DotsVerticalRegular
              aria-hidden
              className="size-3.5 rotate-90 cursor-grab text-gray-400"
            />
            <TypeIcon
              type={column.property.type}
              aria-hidden
              className="size-3.5 shrink-0 text-gray-500"
            />
            <span className="min-w-0 flex-1 truncate">{column.property.name}</span>
            <MoveButtons columns={columns} id={column.property.id} />
            <Switch
              aria-label={`Show ${column.property.name}`}
              isSelected={column.visible}
              isDisabled={column.property.type === "title"}
              onChange={(visible) =>
                updateView(
                  { columns: withColumn(columns, column.property.id, { visible }) },
                  { label: visible ? "Show property" : "Hide property" },
                )
              }
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

// Keyboard reordering (drag is pointer-only).
function MoveButtons({ columns, id }: { columns: ReturnType<typeof allColumns>; id: string }) {
  const { updateView } = useViewContext();
  const index = columns.findIndex((c) => c.property.id === id);
  return (
    <span className="flex opacity-0 group-focus-within/property:opacity-100">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Move up"
        isDisabled={index <= 0}
        onPress={() =>
          updateView(
            { columns: movedColumns(columns, id, columns[index - 1]!.property.id) },
            { label: "Reorder properties" },
          )
        }
        className="text-gray-500"
      >
        <UpRegular aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Move down"
        isDisabled={index === columns.length - 1}
        onPress={() =>
          updateView(
            { columns: movedColumns(columns, id, columns[index + 2]?.property.id ?? null) },
            { label: "Reorder properties" },
          )
        }
        className="text-gray-500"
      >
        <DownRegular aria-hidden />
      </Button>
    </span>
  );
}

// ---- What only some view types have

function ViewSettings() {
  const { view } = useViewContext();
  if (view.type === "calendar") return <CalendarSettings />;
  if (view.type === "board") return <CardSettings title="Cards" />;
  if (view.type === "list") return <CardSettings title="Rows" />;
  return null;
}

const COVER_STYLES = [
  { id: "flat", label: "Flat" },
  { id: "book", label: "Book" },
  { id: "cassette", label: "Cassette" },
] as const;

// A board's cards and a list's rows: the image, and how it is drawn.
function CardSettings({ title }: { title: string }) {
  const { definition, view, updateView } = useViewContext();
  const cover = view.config.layout.cover;
  const files = definition.properties.filter((p) => p.type === "files");
  const value = !cover ? NONE : cover.type === "pageContent" ? "page" : cover.propertyId;
  return (
    <DisplaySection title={title}>
      <SettingRow label={title === "Cards" ? "Card preview" : "Image"}>
        <Select
          size="sm"
          aria-label={title === "Cards" ? "Card preview" : "Image"}
          selectedKey={value}
          onSelectionChange={(key) => {
            const v = String(key);
            updateView(
              {
                layout: {
                  ...view.config.layout,
                  cover:
                    v === NONE
                      ? null
                      : v === "page"
                        ? { type: "pageContent" }
                        : { type: "property", propertyId: v },
                },
              },
              { label: "Card preview" },
            );
          }}
        >
          {[
            <SelectItem key={NONE} id={NONE}>
              None
            </SelectItem>,
            <SelectItem key="page" id="page">
              Page content
            </SelectItem>,
            ...files.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            )),
          ]}
        </Select>
      </SettingRow>
      {cover && (
        <SettingRow label="Style">
          <Select
            size="sm"
            aria-label="Style"
            selectedKey={
              title === "Cards"
                ? (view.config.layout.coverStyle ?? "flat")
                : view.config.layout.coverStyle === "cassette"
                  ? "cassette"
                  : "book"
            }
            onSelectionChange={(key) =>
              updateView(
                {
                  layout: {
                    ...view.config.layout,
                    coverStyle: String(key) as "flat" | "book" | "cassette",
                  },
                },
                { label: "Image style" },
              )
            }
          >
            {/* A list row draws its image only as an object: no flat crop to fit a line. */}
            {(title === "Cards" ? COVER_STYLES : COVER_STYLES.slice(1)).map((s) => (
              <SelectItem key={s.id} id={s.id}>
                {s.label}
              </SelectItem>
            ))}
          </Select>
        </SettingRow>
      )}
    </DisplaySection>
  );
}

function CalendarSettings() {
  const { definition, view, updateView } = useViewContext();
  const dates = definition.properties.filter((p) => p.type === "date");
  const layout = view.config.layout;
  return (
    <DisplaySection title="Calendar">
      <SettingRow label="Show by">
        <Select
          size="sm"
          aria-label="Calendar date property"
          selectedKey={layout.calendarPropertyId ?? dates[0]?.id ?? null}
          onSelectionChange={(key) =>
            updateView(
              { layout: { ...layout, calendarPropertyId: String(key) } },
              { label: "Calendar date" },
            )
          }
        >
          {dates.map((p) => (
            <SelectItem key={p.id} id={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </Select>
      </SettingRow>
      <Switch
        isSelected={layout.showWeekends ?? true}
        onChange={(showWeekends) =>
          updateView({ layout: { ...layout, showWeekends } }, { label: "Show weekends" })
        }
      >
        Show weekends
      </Switch>
    </DisplaySection>
  );
}

// ---- Chart

const CHART_KIND_LABELS: Record<ChartKind, string> = {
  bar: "Bars",
  line: "Line",
  donut: "Donut",
  number: "Number",
  heatmap: "Heatmap",
};

const MEASURE_LABELS: Record<ChartMeasure, string> = {
  count: "Count pages",
  sum: "Sum",
  average: "Average",
  min: "Lowest",
  max: "Highest",
  checked: "Count checked",
};

const COLOR_LABELS: Record<Color, string> = {
  default: "Gray",
  gray: "Dark gray",
  brown: "Brown",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  red: "Red",
};

function ChartSettings() {
  const { definition, view, updateView } = useViewContext();
  const layout = view.config.layout;
  const chart = layout.chart ?? {};
  const kind = chartKind(chart);
  const measure = chartMeasure(chart);
  const properties = definition.properties;
  const set = (patch: Partial<ChartConfig>, label: string) => {
    const next: ChartConfig = { ...chart, ...patch };
    for (const key of Object.keys(next) as (keyof ChartConfig)[])
      if (next[key] === undefined) delete next[key];
    updateView({ layout: { ...layout, chart: next } }, { label });
  };
  const candidates = measureCandidates(properties, measure);
  const measured = measureProperty(properties, chart);
  const dates = properties.filter(
    (p) => p.type === "date" || p.type === "createdTime" || p.type === "updatedTime",
  );
  const [goal, setGoal] = useDraft(chart.goal === undefined ? "" : String(chart.goal));
  return (
    <DisplaySection title="Chart">
      <SettingRow label="Draw as">
        <Select
          size="sm"
          aria-label="Chart type"
          selectedKey={kind}
          onSelectionChange={(key) => set({ kind: key as ChartKind }, "Chart type")}
        >
          {(Object.keys(CHART_KIND_LABELS) as ChartKind[]).map((k) => (
            <SelectItem key={k} id={k}>
              {CHART_KIND_LABELS[k]}
            </SelectItem>
          ))}
        </Select>
      </SettingRow>
      <SettingRow label="Measure">
        <Select
          size="sm"
          aria-label="Chart measure"
          selectedKey={measure}
          onSelectionChange={(key) =>
            set({ measure: key as ChartMeasure, measurePropertyId: undefined }, "Chart measure")
          }
        >
          {(Object.keys(MEASURE_LABELS) as ChartMeasure[]).map((m) => (
            <SelectItem key={m} id={m}>
              {MEASURE_LABELS[m]}
            </SelectItem>
          ))}
        </Select>
      </SettingRow>
      {measure !== "count" && (
        <SettingRow label="Of">
          <Select
            size="sm"
            aria-label="Measured property"
            placeholder={measure === "checked" ? "No checkbox" : "No number"}
            selectedKey={measured?.id ?? null}
            onSelectionChange={(key) =>
              set({ measurePropertyId: String(key) }, "Measured property")
            }
          >
            {candidates.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </Select>
        </SettingRow>
      )}
      {kind === "heatmap" && (
        <>
          <SettingRow label="Days from">
            <Select
              size="sm"
              aria-label="Heatmap date property"
              placeholder="No date"
              selectedKey={heatmapDateProperty(properties, chart)?.id ?? null}
              onSelectionChange={(key) => set({ datePropertyId: String(key) }, "Heatmap date")}
            >
              {dates.map((p) => (
                <SelectItem key={p.id} id={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Weeks">
            <Select
              size="sm"
              aria-label="Heatmap weeks"
              selectedKey={chart.weeks === undefined ? NONE : String(chart.weeks)}
              onSelectionChange={(key) =>
                set({ weeks: key === NONE ? undefined : Number(key) }, "Heatmap weeks")
              }
            >
              {[
                <SelectItem key={NONE} id={NONE}>
                  {`As many as fit (up to ${MAX_WEEKS})`}
                </SelectItem>,
                ...["13", "26", "52"].map((w) => (
                  <SelectItem key={w} id={w}>
                    {w}
                  </SelectItem>
                )),
              ]}
            </Select>
          </SettingRow>
        </>
      )}
      {kind === "number" && (
        <SettingRow label="Goal">
          <Input
            size="sm"
            className="w-28"
            inputMode="decimal"
            aria-label="Goal"
            placeholder="None"
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            onBlur={() => {
              const n = Number(goal.trim());
              const next = goal.trim() === "" || !Number.isFinite(n) ? undefined : n;
              if (next !== chart.goal) set({ goal: next }, "Chart goal");
            }}
          />
        </SettingRow>
      )}
      {kind === "line" && (
        <Switch
          isSelected={chart.cumulative ?? false}
          onChange={(cumulative) => set({ cumulative }, "Running total")}
        >
          Running total
        </Switch>
      )}
      {kind !== "number" && (
        <SettingRow label="Colour">
          <Select
            size="sm"
            aria-label="Chart colour"
            selectedKey={chart.color ?? NONE}
            onSelectionChange={(key) =>
              set({ color: key === NONE ? undefined : (key as Color) }, "Chart colour")
            }
          >
            {[
              <SelectItem key={NONE} id={NONE}>
                {kind === "heatmap" ? "Green" : "Options' colours"}
              </SelectItem>,
              ...COLORS.map((c) => (
                <SelectItem key={c} id={c}>
                  {COLOR_LABELS[c]}
                </SelectItem>
              )),
            ]}
          </Select>
        </SettingRow>
      )}
    </DisplaySection>
  );
}
