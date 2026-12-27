import { test } from "bun:test";
import { join } from "node:path";

import { expectRecordings } from "@lydie/plume/testing";

import { SCRIPTS } from "../test/conformance-scripts";
import { SUITE } from "../test/suite";

test("conformance/ holds what the scripts record today", () => {
  expectRecordings(SUITE, SCRIPTS, join(import.meta.dir, "../conformance"));
});
