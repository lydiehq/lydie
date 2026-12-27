// `bun run definitions`: writes Lydie's definitions as documents into definitions/.
import { join } from "node:path";

import { writeDocuments } from "@lydie/plume/testing";

import { documents } from "../test/documents";

await writeDocuments(documents(), join(import.meta.dir, "../definitions"));
