import { test } from "bun:test";
import { join } from "node:path";

import { STANDARD } from "../test/conformance";
import { SCRIPTS } from "../test/conformance-scripts";
import { expectCoverage } from "../test/coverage";
import { GAPS } from "../test/gaps";
import { expectRecordings } from "../test/recordings";

test("conformance/ holds what the scripts record today", () => {
  expectRecordings(STANDARD, SCRIPTS, join(import.meta.dir, "../conformance"));
}, 60_000);

// `bun run coverage` lists what is missing; a new entry of the definition needs a recording.
test("the recordings run everything the definition has, but for the gaps with a reason", () => {
  expectCoverage(STANDARD, SCRIPTS, GAPS, join(import.meta.dir, "../conformance/COVERAGE.md"));
}, 60_000);
