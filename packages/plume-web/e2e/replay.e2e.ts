import { join } from "node:path";

import { STANDARD } from "@lydie/plume/testing/conformance";

import { runIn } from "../test/recordings";
import ledger from "./ledger.json";
import { replayInBrowser, stepsKnown } from "./replay";
import type { Difference } from "./replay";

replayInBrowser({
  root: join(import.meta.dir, ".."),
  dir: join(import.meta.dir, "../../plume/conformance"),
  runsOf: runIn(STANDARD),
  blankSchema: "standard",
  known: stepsKnown(ledger.accepted as unknown as Difference[]),
});
