import { join } from "node:path";

import { replaySuite } from "@lydie/plume-web/testing/replay-suite";

import { runsOf } from "../test/web-runs";

replaySuite(join(import.meta.dir, "../conformance"), runsOf, [
  "HTML pasted: a Google Docs line into a paragraph, a list after it",
  "HTML pasted: an image inside a paragraph splits it",
  "a table as one object, a cell edited through editCell",
  "a table as one object: a cell of two paragraphs edited, one with an image refused",
  "a word corrected after the caret leaves the caret before it",
  "an autocorrection in the middle of a word leaves the caret where the view put it",
  "blocks selected by their handles, and typing over them",
]);
