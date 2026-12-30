import { Fragment } from "prosemirror-model";
import type { Node as PMNode, NodeType } from "prosemirror-model";

import { namesOf } from "./names";

// Two edits to a shared page can leave a list item, a quote or a callout without any line: one turned the
// line into something else, the other took that away. It is shown with the empty line it would have been
// made with, as an empty page is, and the line is written once someone types in it. Only where a second one
// fits too, as two people may write theirs at once. And not a table or a row, which would get cells nobody
// made.
export function emptyLineOf(type: NodeType): readonly PMNode[] {
  const names = namesOf(type.schema);
  const ofCells = (["table", "tableRow"] as const).some(
    (role) => names.type(type.schema, role) === type,
  );
  if (ofCells) return [];
  const { contentMatch } = type;
  const fill = contentMatch.fillBefore(Fragment.empty, true);
  let line = fill?.firstChild;
  while (line && !line.isTextblock) line = line.firstChild;
  if (!fill || !line) return [];
  return contentMatch.matchFragment(fill)?.matchFragment(fill)?.validEnd ? fill.content : [];
}
