// `bun conformance/record.ts`: writes seeds/ and recordings/ from the scripts. What changed in them
// is what the core now does differently.
import { clearRecorded, writeRecording, writeSeed } from "./files.ts";
import { recordSuite } from "./scripts.ts";

const { seeds, recordings } = await recordSuite();
clearRecorded();
for (const seed of seeds) writeSeed(seed);
for (const [name, recording] of recordings) writeRecording(name, recording);
console.log(`${recordings.size} recordings`);
