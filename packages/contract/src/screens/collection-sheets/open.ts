// What the sheets over a collection stand on: the view as this person sees it.
import type { DatabaseDefinition, DatabaseView } from "../../database/index.ts";
import { shownView } from "../collection/choices.ts";
import type { ShownView } from "../collection/choices.ts";
import { openView } from "../collection/query.ts";
import type { CollectionPorts } from "../collection/screen.ts";

export type SheetPorts = Pick<
  CollectionPorts,
  "definition" | "views" | "context" | "choices" | "writer"
>;

export type OpenSheet = ShownView & { definition: DatabaseDefinition; saved: DatabaseView };

export type SheetSource = {
  // "gone": there is no such collection, or no view in it.
  now(): OpenSheet | "loading" | "gone";
  follow(changed: () => void): () => void;
};

// `viewId` left out: the view that is open on this device.
export function sheetSource(
  { definition, context, choices }: SheetPorts,
  id: string,
  viewId?: string,
): SheetSource {
  const entry = definition(id);
  return {
    now() {
      const { data, isLoading } = entry.getSnapshot();
      const found = data[0];
      if (!found) return isLoading ? "loading" : "gone";
      const chosen = choices.get(id);
      if (!chosen) return "loading";
      const saved = openView(found, viewId ?? chosen.viewId);
      if (!saved) return "gone";
      return { definition: found, saved, ...shownView(saved, chosen.personal[saved.id]) };
    },
    follow(changed) {
      const settle = () => {
        const open = this.now();
        if (typeof open !== "string") choices.settle(open.saved);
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
