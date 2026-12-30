// `bun run conformance`: records test/conformance-scripts.ts into conformance/.
import { join } from "node:path";

import { STANDARD } from "../test/conformance";
import { SCRIPTS } from "../test/conformance-scripts";
import { writeRecordings } from "../test/write-recordings";

await writeRecordings(STANDARD, SCRIPTS, join(import.meta.dir, "../conformance"));
