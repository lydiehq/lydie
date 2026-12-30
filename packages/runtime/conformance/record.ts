// `bun conformance/record.ts`: writes seeds/ and recordings/ from the scripts. What changed in them
// is what the core now does differently.
import { clearRecorded, writeRecording, writeSeed } from "./files.ts";
import { sameJson } from "./recording.ts";
import { recordSuite } from "./scripts.ts";

const { seeds, recordings } = await recordSuite();
const again = await recordSuite();
for (const [name, recording] of recordings)
  if (!sameJson(recording, again.recordings.get(name)))
    throw new Error(`"${name}" is not the same when recorded twice`);
clearRecorded();
for (const seed of seeds) writeSeed(seed);
for (const [name, recording] of recordings) writeRecording(name, recording);
console.log(`${recordings.size} recordings`);
