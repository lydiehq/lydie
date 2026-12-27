// `bun run definitions`: writes definitions/standard.json, the standard definition as a document,
// and definitions/schema.json, the JSON Schema of every definition.
import { join } from "node:path";

import { documents } from "../test/documents";
import { writeDocuments } from "../test/write-documents";

await writeDocuments(documents(), join(import.meta.dir, "../definitions"));
