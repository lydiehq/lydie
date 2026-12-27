import { test } from "bun:test";
import { join } from "node:path";

import { STANDARD } from "../test/conformance";
import { SCRIPTS } from "../test/conformance-scripts";
import { expectRecordings } from "../test/recordings";

test("conformance/ holds what the scripts record today", () => {
  expectRecordings(STANDARD, SCRIPTS, join(import.meta.dir, "../conformance"));
});
