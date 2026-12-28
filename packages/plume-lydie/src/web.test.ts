import { join } from "node:path";

import { replaySuite } from "@lydie/plume-web/testing/replay-suite";

import { runsOf } from "../test/web-runs";

replaySuite(join(import.meta.dir, "../conformance"), runsOf, [
  "HTML pasted: a Google Docs line into a paragraph, a list after it",
  "HTML pasted: a table whole, items without their list, lines loose in a list",
  "HTML pasted: an image inside a paragraph splits it",
  "HTML pasted: spaces at the edges of a phrase, of a line, and of the clipboard's fragment",
  "Return after Escape on a toggle goes to its line, on a closed callout does nothing",
  "Shift-Tab on blocks of two depths leaves whole blocks selected",
  "Tab and Shift-Tab with blocks selected: items nest and lift, a line is left as it is",
  "a composition ends where it is when blocks are selected or the caret goes elsewhere",
  "a composition in a callout while someone else writes in it and folds another",
  "a heading pasted into an item's line, and into a line of its own",
  "a position that is nowhere in the document, or where no line can be, is refused",
  "a slow composition is one step to undo",
  "a table as one object, a cell edited through editCell",
  "a table as one object: a cell of two paragraphs edited, one with an image refused",
  "a word corrected after the caret leaves the caret before it",
  "a word corrected after the caret, in an item, with the caret staying in its word",
  "an autocorrection in the middle of a word leaves the caret where the view put it",
  "an input method over selected blocks",
  "autocorrections in a cell, before and after the caret",
  "autocorrections keep the marks of the word they replace",
  "autocorrections: a word before the caret, in an item, a heading and a quote",
  "blocks moved to where their item cannot have them stay, and stay selected",
  "blocks selected by their handles, and typing over them",
  "cells pasted into a table with short rows, which get their missing cells",
  "changes from elsewhere during a composition: another block, before it, after it",
  "changes from elsewhere in the table a composition is in, and with cells selected",
  "every cell selected and something pasted: lines stay lines, cells fill the table",
  "one block selected by its handle or by Escape: letters do nothing, Delete removes it",
  "pasted attributes that say nothing have the schema's default",
  "pasted cells and columns cut open where they hold nothing leave a page that fits",
  "pasted content cut open where it holds nothing is closed, and one lifted out is whole",
  "pasted content that the schema does not allow is put right",
  "punctuation a keyboard rewrites: an ellipsis, a full stop for two spaces, quotes",
  "text beside a composition removed by someone else",
  "the block a composition is in moved into a quote by someone else",
  "what is pasted into code or copied in the editor keeps its characters",
]);
