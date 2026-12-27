import { test } from "bun:test";
import { join } from "node:path";

import { expectCoverage, expectRecordings } from "@lydie/plume/testing";

import { SCRIPTS } from "../test/conformance-scripts";
import { GAPS } from "../test/gaps";
import { SUITE } from "../test/suite";

test("conformance/ holds what the scripts record today", () => {
  expectRecordings(SUITE, SCRIPTS, join(import.meta.dir, "../conformance"));
}, 60_000);

// `bun run coverage` lists what is missing; a new entry of the definition needs a recording.
test("the recordings run everything the definition has, but for the gaps with a reason", () => {
  expectCoverage(SUITE, SCRIPTS, GAPS, join(import.meta.dir, "../conformance/COVERAGE.md"));
}, 60_000);
