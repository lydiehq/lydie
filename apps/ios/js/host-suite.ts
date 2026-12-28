// What the core assumes of its host, asked of this one (packages/runtime/AGENTS.md, "A new host").
import { runHostSuite } from "@lydie/runtime/conformance/host";

import { addCalls } from "./calls.ts";

addCalls({
  hostSuite: ({ server }: { server: string }) => runHostSuite(globalThis, server),
});
