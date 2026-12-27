import { join } from "node:path";

import { replayInBrowser } from "@lydie/plume-web/testing/e2e/replay";

import { runsOf } from "../test/web-runs";

replayInBrowser({
  root: join(import.meta.dir, ".."),
  dir: join(import.meta.dir, "../conformance"),
  runsOf,
  blankSchema: "lydie",
});
