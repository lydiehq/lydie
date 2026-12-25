// A select, multi-select or status property's options: their names, colours and order (which
// sorting and grouping follow). `OptionList` is the whole list, in a property's menu;
// `OptionSettings` is one option, in the value picker.
import { COLORS, optionIndex, STATUS_GROUPS, statusGroupOf } from "@lydie/contract";
import type { Color, SelectOption, StatusGroup } from "@lydie/contract";
import type { PropertyLike } from "@lydie/contract/collection";
import { optionsOf } from "@lydie/contract/collection";
import {
  AddRegular,
  Button,
  DeleteRegular,
  DotsVerticalRegular,
  DownRegular,
  Input,
  sectionHeaderClass,
  UpRegular,
} from "@lydie/ui";
import { useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";

import type { Backend, BackendOps } from "../backend.ts";
import type { AppApi } from "../plugin.ts";
import { useApp, useBackend, useOps, useTab } from "../react.tsx";
import { OPTION_COLORS } from "./option-colors.ts";

export const STATUS_GROUP_LABELS: Record<StatusGroup, string> = {
  todo: "To-do",
  inProgress: "In progress",
  complete: "Complete",
};

const OPTION_MIME = "application/x-lydie-option";

function useOptionOps(property: PropertyLike) {
  const app = useApp();
  const ops = useOps();
  const backend = useBackend();
  const tabId = useTab()?.id ?? null;
  const propertyId = property.id;
  const options = optionsOf(property);
  // Whether it worked: a name that is taken goes back to what it was.
  const done = (change: Promise<unknown>, failure: string) =>
    change.then(
      () => true,
      (error: unknown) => {
        app.notify({
          title: failure,
          description: error instanceof Error ? error.message : String(error),
          kind: "error",
        });
        return false;
      },
    );
  return {
    rename: (option: SelectOption, name: string) =>
      done(
        ops.database.updateOption(
          { propertyId, optionId: option.id, name },
          { label: "Rename option" },
        ),
        "Could not rename the option",
      ),
    recolour: (option: SelectOption, color: Color) =>
      done(
        ops.database.updateOption({ propertyId, optionId: option.id, color }),
        "Could not change the colour",
      ),
    remove: (option: SelectOption) =>
      done(
        ops.database.deleteOption({ propertyId, optionId: option.id }, { label: "Delete option" }),
        "Could not delete the option",
      ),
    add: (name: string, group: StatusGroup | undefined) =>
      done(
        ops.database.addOption({
          propertyId,
          option: {
            name,
            // The colours in turn, after "default".
            color: COLORS[1 + (options.length % (COLORS.length - 1))]!,
            ...(group ? { group } : {}),
          },
        }),
        "Could not add the option",
      ),
    // Before `beforeId`, or last (in `group`, for a status).
    move: (option: SelectOption, group: StatusGroup | undefined, beforeId: string | null) => {
      if (beforeId === option.id) return;
      const rest = options.filter((o) => o.id !== option.id);
      const index = optionIndex(property.type, rest, { group }, beforeId);
      const regroups = group !== undefined && group !== statusGroupOf(option);
      if (!regroups && options[index]?.id === option.id) return;
      const move = { propertyId, optionId: option.id, index };
      const label = "Reorder options";
      void done(
        regroups
          ? backend.transaction(
              label,
              async (tx) => {
                await tx.database.updateOption({ propertyId, optionId: option.id, group });
                await tx.database.moveOption(move);
              },
              { scope: tabId ?? app.historyScope() },
            )
          : ops.database.moveOption(move, { label }),
        "Could not move the option",
      );
    },
  };
}

type OptionOps = ReturnType<typeof useOptionOps>;

// Saved on Enter or when the field loses focus; Escape puts the name back first.
function OptionName({
  option,
  rename,
  onDone,
  autoFocus = false,
  className = "",
}: {
  option: SelectOption;
  rename: OptionOps["rename"];
  // Enter, or Escape with nothing to put back.
  onDone?: () => void;
  autoFocus?: boolean;
  className?: string;
}) {
  // Typed over the name it started from: a rename that arrives replaces it.
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
  const saving = useRef(false);
  const text = draft?.base === option.name ? draft.text : option.name;
  const commit = () => {
    const name = text.trim();
    if (saving.current) return;
    if (!name || name === option.name) return setDraft(null);
    saving.current = true;
    void rename(option, name).then((ok) => {
      saving.current = false;
      if (!ok) setDraft(null);
    });
  };
  return (
    <Input
      size="sm"
      aria-label={`Name of ${option.name}`}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to edit this option
      autoFocus={autoFocus}
      value={text}
      maxLength={200}
      onChange={(event) => setDraft({ base: option.name, text: event.target.value })}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commit();
          onDone?.();
        } else if (event.key === "Escape" && (text !== option.name || onDone)) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(null);
          if (text === option.name) onDone?.();
        }
      }}
      className={className}
    />
  );
}

function OptionColors({
  option,
  onPick,
}: {
  option: SelectOption;
  onPick: (color: Color) => void;
}) {
  return (
    <div
      role="group"
      aria-label={`Colours for ${option.name}`}
      className="flex flex-wrap gap-0.5 p-1"
    >
      {COLORS.map((color) => (
        <Button
          key={color}
          variant="ghost"
          size="icon-xs"
          aria-label={color}
          aria-pressed={option.color === color}
          data-current={option.color === color || undefined}
          preventFocusOnPress
          onPress={() => onPick(color)}
        >
          <Swatch color={color} />
        </Button>
      ))}
    </div>
  );
}

function Swatch({ color }: { color: Color }) {
  return (
    <span
      aria-hidden
      className={`size-4 rounded border border-gray-950/10 ${OPTION_COLORS[color]}`}
    />
  );
}

// One option's name, colour and deletion, above the list in the value picker.
export function OptionSettings({
  property,
  option,
  onDone,
}: {
  property: PropertyLike;
  option: SelectOption;
  onDone: () => void;
}) {
  const ops = useOptionOps(property);
  return (
    <div
      role="group"
      aria-label={`${option.name} settings`}
      className="mb-1 flex flex-col gap-0.5 border-b border-gray-950/6 pb-1"
    >
      <div className="flex items-center gap-1">
        <OptionName key={option.id} option={option} rename={ops.rename} onDone={onDone} autoFocus />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete ${option.name}`}
          tooltip="Delete option"
          preventFocusOnPress
          onPress={() => {
            onDone();
            void ops.remove(option);
          }}
          className="text-gray-500"
        >
          <DeleteRegular aria-hidden />
        </Button>
      </div>
      <OptionColors
        option={option}
        onPick={(color) => {
          onDone();
          void ops.recolour(option, color);
        }}
      />
    </div>
  );
}

type ValueInput = { workspaceId: string; key: string; value: string };

// Outside the component: the compiler does not take conditionals inside a try.
async function deleteEverywhere(
  app: AppApi,
  backend: Backend,
  ops: BackendOps,
  property: PropertyLike,
  input: ValueInput,
) {
  try {
    const pages = (await backend.query("doc.withValue", input)).length;
    const confirmed = await app.confirm({
      message: `Delete “${input.value}” from ${pages === 1 ? "1 page" : `${pages} pages`}?`,
      detail: `It is removed from ${property.name} on every page that has it. Undo with ${app.formatKeybinding("Mod+Z")}.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (confirmed) await ops.doc.deletePropertyValue(input, { label: `Delete ${input.value}` });
  } catch (error) {
    app.notify({
      title: `Could not delete “${input.value}”`,
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });
  }
}

// A value pages keep on their own (a tag outside a collection): there is no option to rename or
// colour, but it can go from every page that has it. `onLeave` closes the picker first, which
// would otherwise stay over the question.
export function ValueSettings({
  property,
  value,
  onLeave,
}: {
  property: PropertyLike;
  value: string;
  onLeave: () => void;
}) {
  const app = useApp();
  const backend = useBackend();
  const ops = useOps();
  return (
    <div
      role="group"
      aria-label={`${value} settings`}
      className="mb-1 flex flex-col border-b border-gray-950/6 pb-1"
    >
      <Button
        variant="destructive"
        size="sm"
        preventFocusOnPress
        onPress={() => {
          onLeave();
          const input = { workspaceId: backend.info.workspaceId, key: property.key, value };
          void deleteEverywhere(app, backend, ops, property, input);
        }}
        className="justify-start"
      >
        <DeleteRegular data-icon="inline-start" />
        Delete from every page
      </Button>
    </div>
  );
}

type Drop = { group: StatusGroup | undefined; beforeId: string | null };

export function OptionList({ property }: { property: PropertyLike }) {
  const ops = useOptionOps(property);
  const options = optionsOf(property);
  const groups: readonly (StatusGroup | undefined)[] =
    property.type === "status" ? STATUS_GROUPS : [undefined];
  const inGroup = (group: StatusGroup | undefined) =>
    group ? options.filter((o) => statusGroupOf(o) === group) : options;
  const [colouring, setColouring] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // An option moved from the keyboard takes its buttons with it (moving the element drops focus).
  const refocus = useRef<{ id: string; control: string } | null>(null);
  useLayoutEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    const row = root.current?.querySelector(`[data-option-id="${target.id}"]`);
    // The name first: the buttons are only there to take focus while the row has it.
    row?.querySelector<HTMLElement>("input")?.focus();
    row?.querySelector<HTMLElement>(`[data-control="${target.control}"]:enabled`)?.focus();
  }, [options]);

  // One place up or down; past the end of its group, a status moves to the next one.
  const step = (option: SelectOption, by: -1 | 1): Drop | null => {
    const at = groups.length > 1 ? groups.indexOf(statusGroupOf(option)) : 0;
    const list = inGroup(groups[at]);
    const index = list.indexOf(option);
    const next = index + by;
    if (next >= 0 && next < list.length) {
      const beforeId = by === -1 ? list[next]!.id : (list[next + 1]?.id ?? null);
      return { group: groups[at], beforeId };
    }
    const beyond = at + by;
    if (beyond < 0 || beyond >= groups.length) return null;
    return {
      group: groups[beyond],
      beforeId: by === 1 ? (inGroup(groups[beyond])[0]?.id ?? null) : null,
    };
  };

  const over = (event: DragEvent, target: Drop) => {
    if (!event.dataTransfer.types.includes(OPTION_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (drop?.group !== target.group || drop?.beforeId !== target.beforeId) setDrop(target);
  };
  const onDrop = (event: DragEvent) => {
    const option = options.find((o) => o.id === event.dataTransfer.getData(OPTION_MIME));
    setDrop(null);
    setDragging(null);
    if (!option || !drop) return;
    event.preventDefault();
    event.stopPropagation();
    ops.move(option, drop.group, drop.beforeId);
  };

  return (
    <div
      ref={root}
      data-testid="option-list"
      className="flex flex-col gap-0.5"
      onDrop={onDrop}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null);
      }}
    >
      {groups.map((group) => {
        const list = inGroup(group);
        const label = group ? STATUS_GROUP_LABELS[group] : "Options";
        return (
          <div key={group ?? "all"} onDragOver={(event) => over(event, { group, beforeId: null })}>
            <p className={sectionHeaderClass}>{label}</p>
            <ul aria-label={label}>
              {list.map((option, index) => {
                const target = drop?.group === group ? drop : null;
                const line =
                  target?.beforeId === option.id
                    ? "shadow-[inset_0_2px_0_var(--color-blue-500)]"
                    : target?.beforeId === null && index === list.length - 1
                      ? "shadow-[inset_0_-2px_0_var(--color-blue-500)]"
                      : "";
                const move = (by: -1 | 1, control: string) => {
                  const to = step(option, by);
                  if (!to) return;
                  refocus.current = { id: option.id, control };
                  ops.move(option, to.group, to.beforeId);
                };
                return (
                  <li
                    key={option.id}
                    data-option-id={option.id}
                    onDragOver={(event) => {
                      const box = event.currentTarget.getBoundingClientRect();
                      const after = event.clientY > box.top + box.height / 2;
                      over(event, {
                        group,
                        beforeId: after ? (list[index + 1]?.id ?? null) : option.id,
                      });
                    }}
                    className={`group/option rounded-md focus-within:bg-gray-950/3 hover:bg-gray-950/3 ${line} ${dragging === option.id ? "opacity-50" : ""}`}
                  >
                    <div className="flex items-center gap-0.5 pr-0.5">
                      {/* Only the handle drags: text in the name can still be selected. */}
                      <span
                        draggable
                        data-testid="option-handle"
                        onDragStart={(event) => {
                          event.stopPropagation();
                          event.dataTransfer.setData(OPTION_MIME, option.id);
                          event.dataTransfer.effectAllowed = "move";
                          const row = event.currentTarget.closest("li");
                          if (row) event.dataTransfer.setDragImage(row, 8, 14);
                          setDragging(option.id);
                          setColouring(null);
                        }}
                        onDragEnd={() => {
                          setDragging(null);
                          setDrop(null);
                        }}
                        className="flex h-7 w-5 shrink-0 cursor-grab items-center justify-center text-gray-400 active:cursor-grabbing"
                      >
                        <DotsVerticalRegular aria-hidden className="size-3.5 rotate-90" />
                      </span>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Colour of ${option.name}`}
                        aria-expanded={colouring === option.id}
                        onPress={() => setColouring(colouring === option.id ? null : option.id)}
                      >
                        <Swatch color={option.color} />
                      </Button>
                      <OptionName option={option} rename={ops.rename} className={quietField} />
                      <span className="hidden shrink-0 group-focus-within/option:flex group-hover/option:flex pointer-coarse:flex">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          data-control="up"
                          aria-label={`Move ${option.name} up`}
                          tooltip="Move up"
                          isDisabled={step(option, -1) === null}
                          onPress={() => move(-1, "up")}
                          className="text-gray-500"
                        >
                          <UpRegular aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          data-control="down"
                          aria-label={`Move ${option.name} down`}
                          tooltip="Move down"
                          isDisabled={step(option, 1) === null}
                          onPress={() => move(1, "down")}
                          className="text-gray-500"
                        >
                          <DownRegular aria-hidden />
                        </Button>
                      </span>
                      {/* Always there, unlike the arrows: deleting is what people look for. */}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Delete ${option.name}`}
                        tooltip="Delete"
                        onPress={() => {
                          const near = list[index + 1] ?? list[index - 1];
                          if (near) refocus.current = { id: near.id, control: "delete" };
                          void ops.remove(option);
                        }}
                        data-control="delete"
                        className="shrink-0 text-gray-500"
                      >
                        <DeleteRegular aria-hidden />
                      </Button>
                    </div>
                    {colouring === option.id && (
                      <OptionColors
                        option={option}
                        onPick={(color) => {
                          setColouring(null);
                          void ops.recolour(option, color);
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            <AddOption label={group ? `Add to ${label}` : "Add option"} group={group} ops={ops} />
          </div>
        );
      })}
    </div>
  );
}

// A field that reads as text until it is hovered or focused.
const quietField =
  "border-transparent bg-transparent px-1.5 shadow-none hover:border-gray-950/8 focus:border-gray-950/12 focus:bg-surface";

// Enter adds and keeps the field for the next one.
function AddOption({
  label,
  group,
  ops,
}: {
  label: string;
  group: StatusGroup | undefined;
  ops: OptionOps;
}) {
  const [name, setName] = useState("");
  const add = () => {
    const next = name.trim();
    setName("");
    if (next) void ops.add(next, group);
  };
  return (
    // The plus and the text under the colours and the names.
    <div className="flex items-center gap-0.5 pr-0.5 pl-5.5">
      <span aria-hidden className="flex size-6 shrink-0 items-center justify-center">
        <AddRegular className="size-3.5 text-gray-400" />
      </span>
      <Input
        size="sm"
        aria-label={label}
        placeholder={label}
        value={name}
        maxLength={200}
        onChange={(event) => setName(event.target.value)}
        onBlur={add}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            add();
          } else if (event.key === "Escape" && name) {
            event.preventDefault();
            event.stopPropagation();
            setName("");
          }
        }}
        className={quietField}
      />
    </div>
  );
}
