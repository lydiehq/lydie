// Page layouts (LYD-488): a collection's pages pin some properties in a compact row at the top,
// hide some behind "more" and show the rest, by layout. A layout is picked by the value of one
// select or status property (`pageLayouts.by`), so a page's kind is an ordinary value. Editing
// writes the whole `pageLayouts` with `database.update` (one undo step per change; typing a name
// coalesces). A collection without layouts shows every property; the first edit creates "Default".
import { useApp, useOps } from "@lydie/plugin-api";
import type { Document } from "@lydie/plugin-api";
import { pageLayoutOf } from "@lydie/plugin-api/databases";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  PageLayout,
  PageLayouts,
} from "@lydie/plugin-api/databases";
import {
  AddRegular,
  AriaDialog,
  Button,
  Checkbox,
  DeleteRegular,
  DialogTrigger,
  Popover,
  Select,
  SelectItem,
  TextField,
} from "@lydie/plugin-api/ui";
import { useState } from "react";

import { notifyFailure } from "./MoveToCollection.tsx";
import { MenuSeparator, SectionLabel } from "./ui.tsx";

export type Placement = "pinned" | "shown" | "hidden";

// The property picking a page's layout, if it is still a select or status of the collection.
export function layoutProperty(definition: DatabaseDefinition): DatabaseProperty | null {
  const by = definition.database.config.pageLayouts?.by;
  const p = by ? definition.properties.find((x) => x.id === by) : null;
  return p && (p.type === "select" || p.type === "status" || p.type === "multiSelect") ? p : null;
}

export function layoutOfPage(definition: DatabaseDefinition, doc: Pick<Document, "properties">) {
  const by = layoutProperty(definition);
  const layouts = definition.database.config.pageLayouts;
  return pageLayoutOf(
    layouts && { ...layouts, by: by?.id ?? null },
    by ? doc.properties[by.key] : null,
  );
}

// The collection's properties (title left out) split by the layout, each part in schema order.
export function placeProperties(
  properties: readonly DatabaseProperty[],
  layout: PageLayout | null,
): Record<Placement, DatabaseProperty[]> {
  const out: Record<Placement, DatabaseProperty[]> = { pinned: [], shown: [], hidden: [] };
  const pinned = layout?.pinned ?? [];
  for (const p of properties) {
    if (p.type === "title") continue;
    out[placementOf(layout, p.id)].push(p);
  }
  // Pinned ones in the order they were pinned.
  out.pinned.sort((a, b) => pinned.indexOf(a.id) - pinned.indexOf(b.id));
  return out;
}

export function placementOf(layout: PageLayout | null, id: string): Placement {
  if (layout?.pinned.includes(id)) return "pinned";
  if (layout?.hidden.includes(id)) return "hidden";
  return "shown";
}

export function withPlacement(layout: PageLayout, id: string, to: Placement): PageLayout {
  const pinned = layout.pinned.filter((x) => x !== id);
  const hidden = layout.hidden.filter((x) => x !== id);
  if (to === "pinned") pinned.push(id);
  if (to === "hidden") hidden.push(id);
  return { ...layout, pinned, hidden };
}

const newLayout = (name: string, match: string[] = []): PageLayout => ({
  id: crypto.randomUUID(),
  name,
  match,
  pinned: [],
  hidden: [],
});

// The layouts as stored, or a "Default" one to edit when there are none (saved on the first edit).
function editable(definition: DatabaseDefinition, fallback: PageLayout): PageLayouts {
  const stored = definition.database.config.pageLayouts;
  if (stored && stored.layouts.length > 0) return stored;
  return { by: stored?.by ?? null, layouts: [fallback] };
}

// "Layout" beside the properties header: the page's layout and its editor.
export function LayoutButton({
  definition,
  doc,
}: {
  definition: DatabaseDefinition;
  doc: Document;
}) {
  const current = layoutOfPage(definition, doc);
  const many = (definition.database.config.pageLayouts?.layouts.length ?? 0) > 1;
  return (
    <DialogTrigger>
      <Button
        variant="ghost"
        size="xs"
        aria-label="Page layout"
        // Quiet until it says something: the name shows when the collection has several layouts.
        className={`font-normal text-gray-400 hover:text-gray-700 ${many ? "" : "opacity-0 group-hover/properties:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"}`}
      >
        {many && current ? current.name : "Layout"}
      </Button>
      <Popover placement="bottom end" className="max-h-[70vh] overflow-auto">
        <AriaDialog aria-label="Page layout" className="p-1.5 outline-none">
          <LayoutEditor definition={definition} doc={doc} />
        </AriaDialog>
      </Popover>
    </DialogTrigger>
  );
}

export function LayoutEditor({
  definition,
  doc,
}: {
  definition: DatabaseDefinition;
  doc: Document;
}) {
  const ops = useOps();
  const app = useApp();
  const databaseId = definition.database.id;
  const [fallback] = useState(() => newLayout("Default"));
  const layouts = editable(definition, fallback);
  const page = layoutOfPage(definition, doc);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing =
    layouts.layouts.find((l) => l.id === editingId) ??
    layouts.layouts.find((l) => l.id === page?.id) ??
    layouts.layouts[0]!;
  const by = layoutProperty(definition);
  const choices = definition.properties.filter(
    (p) => p.type === "select" || p.type === "status" || p.type === "multiSelect",
  );
  const properties = definition.properties.filter((p) => p.type !== "title");
  const save = (next: PageLayouts, label: string, coalesce?: string) =>
    void ops.database
      .update(
        { id: databaseId, pageLayouts: next },
        { label, ...(coalesce ? { coalesce: `${databaseId}:layout:${coalesce}` } : {}) },
      )
      .catch(notifyFailure(app));
  const change = (layout: PageLayout, label: string, coalesce?: string) =>
    save(
      { ...layouts, layouts: layouts.layouts.map((l) => (l.id === layout.id ? layout : l)) },
      label,
      coalesce,
    );
  // The options another layout already claims: one layout per value.
  const claimed = new Map(
    layouts.layouts.flatMap((l) => (l.id === editing.id ? [] : l.match.map((m) => [m, l.name]))),
  );
  const usesEditing = page?.id === editing.id;
  return (
    <div className="flex w-80 flex-col" data-testid="layout-editor">
      <SectionLabel>Layouts</SectionLabel>
      <fieldset aria-label="Layouts" className="flex flex-wrap gap-1 px-1">
        {layouts.layouts.map((l) => (
          <Button
            key={l.id}
            aria-pressed={l.id === editing.id}
            variant={l.id === editing.id ? "secondary" : "ghost"}
            size="xs"
            onPress={() => setEditingId(l.id)}
          >
            {l.name}
            {l.id === page?.id && <span className="text-gray-400"> · this page</span>}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="xs"
          aria-label="New layout"
          tooltip="New layout"
          onPress={() => {
            const layout = newLayout(`Layout ${layouts.layouts.length + 1}`);
            save({ ...layouts, layouts: [...layouts.layouts, layout] }, "New layout");
            setEditingId(layout.id);
          }}
        >
          <AddRegular aria-hidden className="size-3" />
        </Button>
      </fieldset>
      <div className="flex flex-col gap-2 px-2 pt-2">
        <TextField
          key={editing.id}
          size="sm"
          label="Name"
          defaultValue={editing.name}
          onChange={(name) => {
            if (name.trim()) change({ ...editing, name: name.trim() }, "Rename layout", "name");
          }}
        />
        <Select
          size="sm"
          label="Pages pick a layout by"
          selectedKey={by?.id ?? "none"}
          onSelectionChange={(key) =>
            save({ ...layouts, by: key === "none" ? null : String(key) }, "Pick layouts by")
          }
        >
          {[
            <SelectItem key="none" id="none">
              Nothing: one layout
            </SelectItem>,
            ...choices.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            )),
          ]}
        </Select>
        {by && (
          <fieldset aria-label={`Used when ${by.name} is`} className="flex flex-col gap-1">
            <span className="text-xs text-gray-500">
              Used when {by.name} is{editing.match.length === 0 ? " anything else" : ""}
            </span>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {(by.config.options ?? []).map((o) => {
                const other = claimed.get(o.name);
                return (
                  <Checkbox
                    key={o.id}
                    isSelected={editing.match.includes(o.name)}
                    isDisabled={other !== undefined}
                    onChange={(on) =>
                      change(
                        {
                          ...editing,
                          match: on
                            ? [...editing.match, o.name]
                            : editing.match.filter((m) => m !== o.name),
                        },
                        "Change layout",
                      )
                    }
                  >
                    {o.name}
                    {other !== undefined && <span className="text-gray-400"> ({other})</span>}
                  </Checkbox>
                );
              })}
            </div>
            {!usesEditing && editing.match[0] && by.type !== "multiSelect" && (
              <Button
                variant="ghost"
                size="xs"
                className="self-start"
                onPress={() =>
                  void ops.database
                    .setValues(
                      { databaseId, rowIds: [doc.id], set: { [by.id]: editing.match[0]! } },
                      { label: "Use layout" },
                    )
                    .catch(notifyFailure(app))
                }
              >
                Use for this page ({by.name}: {editing.match[0]})
              </Button>
            )}
          </fieldset>
        )}
      </div>
      <SectionLabel>Properties</SectionLabel>
      <ul aria-label="Properties in this layout" className="flex flex-col gap-0.5 px-2">
        {properties.map((p) => (
          <li key={p.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-gray-800">{p.name}</span>
            <Select
              size="xs"
              variant="ghost"
              aria-label={`${p.name} in ${editing.name}`}
              selectedKey={placementOf(editing, p.id)}
              onSelectionChange={(key) =>
                change(withPlacement(editing, p.id, key as Placement), "Change layout")
              }
            >
              <SelectItem id="pinned">Pinned</SelectItem>
              <SelectItem id="shown">Shown</SelectItem>
              <SelectItem id="hidden">Hidden</SelectItem>
            </Select>
          </li>
        ))}
      </ul>
      {layouts.layouts.length > 1 && (
        <>
          <MenuSeparator />
          <Button
            variant="destructive"
            size="sm"
            className="justify-start"
            onPress={() => {
              setEditingId(null);
              save(
                { ...layouts, layouts: layouts.layouts.filter((l) => l.id !== editing.id) },
                "Delete layout",
              );
            }}
          >
            <DeleteRegular aria-hidden className="size-3.5" />
            Delete {editing.name}
          </Button>
        </>
      )}
    </div>
  );
}
