// `bun demo/replay.ts [part of a file name]`: replays the conformance recordings through this demo's
// adapter and says which pass. Needs Playwright's Chromium (`bunx playwright install chromium`).
import { join } from "node:path";

import { replayAll } from "@lydie/plume/demo/replay-all";

process.exit((await replayAll(join(import.meta.dir, ".."), process.argv[2])) ? 0 : 1);
