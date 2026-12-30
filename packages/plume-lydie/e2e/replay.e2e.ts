import { join } from "node:path";

import ledger from "@lydie/plume-web/testing/e2e/ledger.json";
import { replayInBrowser, stepsKnown } from "@lydie/plume-web/testing/e2e/replay";
import type { Difference } from "@lydie/plume-web/testing/e2e/replay";

import { runsOf } from "../test/web-runs";

replayInBrowser({
  root: join(import.meta.dir, ".."),
  dir: join(import.meta.dir, "../conformance"),
  runsOf,
  blankSchema: "lydie",
  known: stepsKnown(ledger.accepted as unknown as Difference[]),
});
