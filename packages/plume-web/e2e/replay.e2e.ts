import { join } from "node:path";

import { STANDARD } from "@lydie/plume/testing/conformance";

import { runIn } from "../test/recordings";
import { replayInBrowser } from "./replay";

replayInBrowser({
  root: join(import.meta.dir, ".."),
  dir: join(import.meta.dir, "../../plume/conformance"),
  runsOf: runIn(STANDARD),
  blankSchema: "standard",
});
