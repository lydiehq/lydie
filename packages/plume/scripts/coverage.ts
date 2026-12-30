// `bun run coverage`: writes conformance/COVERAGE.md, what the recordings cover of the definition.
import { join } from "node:path";

import { STANDARD } from "../test/conformance";
import { SCRIPTS } from "../test/conformance-scripts";
import { coverageOf, coverageReport } from "../test/coverage";
import { GAPS } from "../test/gaps";

const report = coverageReport(coverageOf(STANDARD, SCRIPTS), GAPS);
await Bun.write(join(import.meta.dir, "../conformance/COVERAGE.md"), report);
console.log(report.split("\n").find((line) => line.includes("entries are covered")));
