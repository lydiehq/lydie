// `bun run conformance`: records test/conformance-scripts.ts into conformance/.
import { join } from "node:path";

import { writeRecordings } from "@lydie/plume/testing";

import { SCRIPTS } from "../test/conformance-scripts";
import { SUITE } from "../test/suite";

await writeRecordings(SUITE, SCRIPTS, join(import.meta.dir, "../conformance"));
