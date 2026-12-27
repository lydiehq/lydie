import { join } from "node:path";

import { replaySuite } from "@lydie/plume-web/testing/replay-suite";

import { runsOf } from "../test/web-runs";

replaySuite(join(import.meta.dir, "../conformance"), runsOf, [
  "HTML pasted: a Google Docs line into a paragraph, a list after it",
  "HTML pasted: an image inside a paragraph splits it",
  "Tab and Shift-Tab with blocks selected: items nest and lift, a line is left as it is",
  "a composition in a callout while someone else writes in it and folds another",
  "a heading pasted into an item's line, and into a line of its own",
  "a slow composition is one step to undo",
  "a table as one object, a cell edited through editCell",
  "a table as one object: a cell of two paragraphs edited, one with an image refused",
  "a word corrected after the caret leaves the caret before it",
  "a word corrected after the caret, in an item, with the caret staying in its word",
  "an autocorrection in the middle of a word leaves the caret where the view put it",
  "autocorrections in a cell, before and after the caret",
  "autocorrections keep the marks of the word they replace",
  "autocorrections: a word before the caret, in an item, a heading and a quote",
  "blocks selected by their handles, and typing over them",
  "changes from elsewhere during a composition: another block, before it, after it",
  "changes from elsewhere in the table a composition is in, and with cells selected",
  "punctuation a keyboard rewrites: an ellipsis, a full stop for two spaces, quotes",
  "text beside a composition removed by someone else",
  "the block a composition is in moved into a quote by someone else",
]);
