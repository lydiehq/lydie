// A relation filter's value: pages of the related collection, stored by id as relation values are
// (the engines compare ids, so a typed title would match nothing).
import { useBackend } from "@lydie/plugin-api";
import { isUuid, PropertyEditor } from "@lydie/plugin-api/databases";
import type { DatabaseProperty } from "@lydie/plugin-api/databases";
import { useSyncExternalStore } from "react";

import { PopoverButton } from "./ui.tsx";

// Titles of the pages, live; a page that is still loading is left out.
export function usePageTitles(ids: readonly string[]): ReadonlyMap<string, string | null> {
  const backend = useBackend();
  const handles = ids.map((id) => [id, backend.live("doc.get", { id })] as const);
  const subscribe = (listener: () => void) => {
    const offs = handles.map(([, h]) => h.subscribe(listener));
    return () => offs.forEach((off) => off());
  };
  // A string, so an unchanged result is the same snapshot.
  const read = () =>
    JSON.stringify(
      handles.map(([id, h]) => {
        const state = h.getSnapshot();
        const doc = state.data[0]?.document;
        return [id, doc && !doc.deletedAt ? doc.title : state.isLoading ? undefined : null];
      }),
    );
  const snapshot = useSyncExternalStore(subscribe, read, read);
  const entries = JSON.parse(snapshot) as [string, string | null | undefined][];
  return new Map(entries.filter((e): e is [string, string | null] => e[1] !== undefined));
}

// "Website, Launch": a page that is gone reads "Deleted page"; a value that is no id (typed
// before the picker existed) is shown as written.
export function relationLabel(ids: readonly string[], titles: ReadonlyMap<string, string | null>) {
  if (ids.length === 0) return "…";
  return ids
    .map((id) => {
      const title = titles.get(id);
      if (title === undefined) return "…";
      if (title === null) return isUuid(id) ? "Deleted page" : id;
      return title || "Untitled";
    })
    .join(", ");
}

export function RelationPicker({
  property,
  ids,
  multiple,
  onChange,
  onClose,
}: {
  property: DatabaseProperty;
  ids: readonly string[];
  multiple: boolean;
  onChange: (ids: string[]) => void;
  onClose: () => void;
}) {
  const titles = usePageTitles(ids);
  const relation = property.config.relation;
  // Every page of the collection, not only those the property offers when setting a value.
  const picking: DatabaseProperty = relation
    ? {
        ...property,
        config: {
          ...property.config,
          relation: { ...relation, limit: multiple ? "many" : "one", filter: null },
        },
      }
    : property;
  return (
    <PropertyEditor
      property={picking}
      value={[...ids]}
      related={ids.flatMap((id) => {
        const title = titles.get(id);
        return typeof title === "string" ? [{ id, title }] : [];
      })}
      onChange={(value) => onChange(Array.isArray(value) ? value.map(String) : [])}
      onClose={onClose}
    />
  );
}

// For the advanced builder, where the value is one field in a row.
export function RelationValueButton({
  property,
  ids,
  multiple,
  onChange,
}: {
  property: DatabaseProperty;
  ids: readonly string[];
  multiple: boolean;
  onChange: (ids: string[]) => void;
}) {
  const titles = usePageTitles(ids);
  const label = ids.length === 0 ? "Pick a page" : relationLabel(ids, titles);
  return (
    <PopoverButton
      label={`Value: ${label}`}
      button={<span className="max-w-60 truncate">{label}</span>}
      variant="secondary"
      className={ids.length === 0 ? "font-normal text-gray-500" : "font-normal"}
    >
      {(close) => (
        <RelationPicker
          property={property}
          ids={ids}
          multiple={multiple}
          onChange={onChange}
          onClose={close}
        />
      )}
    </PopoverButton>
  );
}
