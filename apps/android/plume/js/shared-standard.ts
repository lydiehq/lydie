// For js/shared-suite.ts: a shared page with the schema plume-yjs tests its own host with.
import { createCollabHost } from "@lydie/plume-yjs/host";

import { STANDARD } from "../../../../packages/plume-yjs/test/standard.ts";

(globalThis as { PlumeHosted?: unknown }).PlumeHosted = createCollabHost({
  schema: STANDARD.schema,
  preset: STANDARD.grid,
});
