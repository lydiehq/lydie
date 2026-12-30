// `bun run coverage`: writes conformance/COVERAGE.md, what the recordings cover of the definition.
import { join } from "node:path";

import { coverageOf, coverageReport } from "@lydie/plume/testing";

import { SCRIPTS } from "../test/conformance-scripts";
import { GAPS } from "../test/gaps";
import { SUITE } from "../test/suite";

const report = coverageReport(coverageOf(SUITE, SCRIPTS), GAPS);
await Bun.write(join(import.meta.dir, "../conformance/COVERAGE.md"), report);
console.log(report.split("\n").find((line) => line.includes("entries are covered")));
