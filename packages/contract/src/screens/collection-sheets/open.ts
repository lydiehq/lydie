// What the sheets over a collection stand on: the view as this person sees it.
import type { DatabaseDefinition, DatabaseView } from "../../database/index.ts";
import { failure } from "../collection/body.ts";
import { shownView } from "../collection/choices.ts";
import type { ShownView } from "../collection/choices.ts";
import { openView } from "../collection/query.ts";
import type { CollectionPorts } from "../collection/screen.ts";

export type SheetPorts = Pick<
  CollectionPorts,
  "definition" | "views" | "context" | "choices" | "writer"
>;

export type OpenSheet = ShownView & { definition: DatabaseDefinition; saved: DatabaseView };

export type Closed = { phase: "loading" | "gone" | "failed"; message: string | null };
export const isOpenSheet = (sheet: OpenSheet | Closed): sheet is OpenSheet => "view" in sheet;

export type SheetSource = {
  // Without a view: there is no such collection or no view in it, or that is not known.
  now(): OpenSheet | Closed;
  follow(changed: () => void): () => void;
};

const LOADING: Closed = { phase: "loading", message: null };
const GONE: Closed = { phase: "gone", message: "This collection is no longer here" };

// `viewId` left out: the view that is open on this device.
export function sheetSource(
  { definition, context, choices }: SheetPorts,
  id: string,
  viewId?: string,
): SheetSource {
  const entry = definition(id);
  return {
    now() {
      const { data, isLoading, error } = entry.getSnapshot();
      const found = data[0];
      if (!found)
        return error ? { phase: "failed", message: failure(error) } : isLoading ? LOADING : GONE;
      const chosen = choices.get(id);
      if (!chosen) return LOADING;
      const saved = openView(found, viewId ?? chosen.viewId);
      if (!saved) return GONE;
      return { definition: found, saved, ...shownView(saved, chosen.personal[saved.id]) };
    },
    follow(changed) {
      const settle = () => {
        const open = this.now();
        if (isOpenSheet(open)) choices.settle(open.saved);
        changed();
      };
      const offs = [
        entry.subscribe(settle),
        context.subscribe(changed),
        choices.subscribe(changed),
      ];
      void choices.load(id);
      return () => {
        for (const off of offs) off();
      };
    },
  };
}
