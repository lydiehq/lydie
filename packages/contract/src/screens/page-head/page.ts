import { pageRowViewParams, rowValue } from "../../collection/index.ts";
import type { DatabaseDefinition, DatabaseProperty, ViewRow } from "../../database/index.ts";
import type { Document, PropertyValue } from "../../entities.ts";
// A page of a collection as the head and its sheets read it: its values, with those written here ahead of
// the store, so that they answer the finger.
import { ownValue } from "../../own-value.ts";
import { createViewReader } from "../collection/list.ts";
import type { LiveViews } from "../collection/list.ts";
import type { Asking } from "../collection/query.ts";
import type { Names } from "../collection/values.ts";
import { setValue } from "../collection/writes.ts";
import type { PagePorts } from "../pages/actions.ts";
import { onlyReads } from "../pages/move-rule.ts";
import { createAsker } from "../pages/reads.ts";
import type { LiveEntry } from "../screen.ts";
import type { PagePropertiesState } from "./contract.ts";
import { pageRow } from "./values.ts";

export type PageValuesPorts = Pick<PagePorts, "reads" | "writer" | "hosted"> & {
  views: LiveViews;
  // Who looks, on which day, and the people a value can name.
  context: LiveEntry<Asking & { names: Names }>;
};

export const unread = (error: Error) => `This page could not be read. ${error.message}`;

type InCollection = { page: Document; definition: DatabaseDefinition; row: ViewRow };

export function createPageValues(id: string, ports: PageValuesPorts, changed: () => void) {
  const { reads, writer, hosted, views, context } = ports;
  // Asks on what was read, not as a State is worked out: an answer can be there at once.
  const moved = () => {
    ask();
    changed();
  };
  const asker = createAsker(reads, () => moved());
  const reader = createViewReader(views);
  const ahead = new Map<string, { value: PropertyValue; was: string }>();

  // A field that goes with its screen writes what was typed after the screen has let go of the store.
  let last: InCollection | null = null;
  let left = false;

  const said = (value: unknown) => JSON.stringify(value ?? null);
  const page = () => {
    const found = asker.ask("page", { id });
    const document = found.data[0]?.document;
    return {
      isLoading: found.isLoading,
      error: document ? undefined : found.error,
      document: document && !document.deletedAt ? document : undefined,
    };
  };
  const parent = () => {
    const parentId = page().document?.parentId;
    if (!parentId) return { isLoading: false, error: undefined, definition: undefined };
    const { data, isLoading, error } = asker.ask("definition", { id: parentId });
    return { isLoading, error: data[0] ? undefined : error, definition: data[0] };
  };
  // Why there are no values to show.
  const without = (): Pick<PagePropertiesState, "phase" | "message"> => {
    const [own, above] = [page(), parent()];
    const error = own.error ?? above.error;
    if (error) return { phase: "failed", message: unread(error) };
    if (own.isLoading || above.isLoading) return { phase: "loading", message: null };
    return {
      phase: "gone",
      message: `This ${own.document ? "property" : "page"} is no longer here`,
    };
  };
  const asking = () => {
    const { me, today } = context.getSnapshot();
    return { me, today };
  };

  // What is computed from the values is read as the view of this one row.
  function ask() {
    const { document } = page();
    const { definition } = parent();
    if (document && definition)
      reader.ask({ ...pageRowViewParams(definition, document), ...asking() });
  }

  return {
    asker,
    page,
    parent,
    asking,
    without,
    names: () => context.getSnapshot().names,
    // A page made a moment ago has no level until the server has it: it is the person's own.
    canEdit: () => left || !hosted || !onlyReads(asker.ask("access", { id }).data[0]?.level),
    now(): InCollection | null {
      if (left) return last;
      const { document } = page();
      const { definition } = parent();
      if (!document || !definition) return (last = null);
      const properties = { ...document.properties };
      for (const property of definition.properties) {
        const own = ahead.get(property.id);
        if (!own) continue;
        if (said(ownValue(document.properties, property.key)) !== own.was)
          ahead.delete(property.id);
        else if (own.value === null) delete properties[property.key];
        else properties[property.key] = own.value;
      }
      const row = pageRow({ ...document, properties }, reader.getSnapshot().rows);
      last = { page: document, definition, row };
      return last;
    },
    // Rejects when it was refused, and then what is stored shows again.
    async write(property: DatabaseProperty, value: PropertyValue, created?: string): Promise<void> {
      const stored = (left ? last?.page : page().document)?.properties[property.key];
      const own = { value, was: said(stored) };
      if (own.was === said(value)) ahead.delete(property.id);
      else ahead.set(property.id, own);
      changed();
      try {
        await setValue(writer, property, id, value, created);
      } catch (error) {
        if (ahead.get(property.id) === own) ahead.delete(property.id);
        changed();
        throw error;
      }
    },
    valueOf: ({ row }: InCollection, property: DatabaseProperty) => rowValue(property, row),
    connect() {
      left = false;
      asker.follow();
      const offs = [reader.subscribe(changed), context.subscribe(moved)];
      ask();
      return () => {
        for (const off of offs) off();
        left = true;
        asker.leave();
      };
    },
  };
}
export type PageValues = ReturnType<typeof createPageValues>;
