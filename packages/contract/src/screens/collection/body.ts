import { rowValue } from "../../collection/index.ts";
// What the four ways to draw a collection share.
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewRow,
} from "../../database/index.ts";
import type { Keys } from "../keys.ts";
import type { Wait, Writer } from "../screen.ts";
import type {
  CollectionAction,
  CollectionBody,
  CollectionEffect,
  CollectionValue,
} from "./contract.ts";
import type { LiveViews } from "./list.ts";
import type { Asking } from "./query.ts";
import { rowValues, valueParts } from "./values.ts";
import type { Names, RowValue } from "./values.ts";
import { setValue } from "./writes.ts";

// A view as the person sees it, and everything it is drawn by.
export type Shown = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  // Whether that is not how it is saved.
  edited: boolean;
  search: string;
  asking: Asking;
  names: Names;
  canEdit: boolean;
  // Pages have their text on this device.
  hasText: boolean;
};

export type BodyPorts = {
  views: LiveViews;
  writer: Writer;
  wait: Wait;
  send: (effect: CollectionEffect) => void;
  // What the body shows is another.
  changed: () => void;
  // What rows and cards call a property.
  keys: Keys;
  // These pages are on screen, first the likeliest to be opened.
  onScreen: (ids: readonly string[]) => void;
};

export type Body = {
  // Called with every new `Shown`, always of the same view.
  show(shown: Shown): void;
  state(): CollectionBody;
  // Actions that belong to another way of drawing are nothing to it.
  act(action: CollectionAction): void;
  connect(): () => void;
};

export const sectionId = (key: string | null) => JSON.stringify(key);

export const failure = (error: Error) => `This view could not be read. ${error.message}`;

export function toast(message: string, error: unknown): CollectionEffect {
  const detail = error instanceof Error ? error.message : String(error);
  return { type: "toast", style: "error", message, detail };
}

type Status = Pick<Extract<CollectionBody, { kind: "list" }>, "phase" | "message">;

// `drawn`: there is something to draw.
export function statusOf(
  { search, edited }: Shown,
  drawn: boolean,
  { isLoading, error }: { isLoading: boolean; error: Error | undefined },
): Status {
  if (drawn) return { phase: "ready", message: null };
  if (isLoading) return { phase: "loading", message: null };
  if (error) return { phase: "failed", message: failure(error) };
  return {
    phase: "empty",
    message: search
      ? `No pages match “${search}”`
      : edited
        ? "No pages match your filter"
        : "No pages in this view",
  };
}

export const valuesOf = (values: readonly RowValue[]): CollectionValue[] =>
  values.map(({ text, color = null, page = false }, i) => ({ key: String(i), text, color, page }));

export const lineOf = (
  properties: readonly DatabaseProperty[],
  row: ViewRow,
  names: Names,
): CollectionValue[] => valuesOf(rowValues(properties, row, names));

export const lineOfOne = (property: DatabaseProperty, row: ViewRow, names: Names) =>
  valuesOf(valueParts(property, row, names));

export function pageOf({ id, title, properties }: ViewRow) {
  const icon =
    typeof properties.icon === "string" && properties.icon.trim() ? properties.icon : null;
  return { id, title: title || "Untitled", icon };
}

// What is made of a row is kept while the row is the same object, and `also` says the same.
export function perRow<T>(
  make: (row: ViewRow, position: number) => T,
  also: (row: ViewRow, position: number) => string = () => "",
): (row: ViewRow, position?: number) => T {
  const known = new WeakMap<ViewRow, { made: T; key: string }>();
  return (row, position = 0) => {
    const key = also(row, position);
    const found = known.get(row);
    if (found?.key === key) return found.made;
    const made = make(row, position);
    known.set(row, { made, key });
    return made;
  };
}

export type Ticks = {
  isOn(property: DatabaseProperty, row: ViewRow): boolean;
  press(property: DatabaseProperty, row: ViewRow): void;
};

// Checkboxes ahead of the store, so that they answer the finger.
export function createTicks({ writer, send, changed }: BodyPorts): Ticks {
  const ahead = new Map<string, { on: boolean; was: boolean }>();
  const keyOf = (property: DatabaseProperty, row: ViewRow) => `${row.id}:${property.id}`;
  const isOn: Ticks["isOn"] = (property, row) => {
    const key = keyOf(property, row);
    const stored = rowValue(property, row) === true;
    const tick = ahead.get(key);
    if (!tick) return stored;
    if (tick.was === stored) return tick.on;
    ahead.delete(key);
    return stored;
  };
  return {
    isOn,
    press(property, row) {
      const key = keyOf(property, row);
      const tick = { on: !isOn(property, row), was: rowValue(property, row) === true };
      ahead.set(key, tick);
      changed();
      setValue(writer, property, row.id, tick.on).catch((error: unknown) => {
        if (ahead.get(key) === tick) ahead.delete(key);
        changed();
        send(toast(`Could not change ${property.name}`, error));
      });
    },
  };
}
