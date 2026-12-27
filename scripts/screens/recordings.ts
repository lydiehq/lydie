import { join } from "node:path";

import { collectionContract, record, replay } from "@lydie/contract/screens";
import type { Recording, Script } from "@lydie/contract/screens";

import { collectionScripts } from "./collection-scripts.ts";
import { openHarness } from "./harness.ts";

export const RECORDINGS = join(
  import.meta.dir,
  "../../packages/contract/generated/screens/recordings",
);

export const recordingFile = ({ screen, name }: Pick<Script, "screen" | "name">) =>
  join(RECORDINGS, `${screen}-${name}.json`);

const { action, state, effect, version } = collectionContract;

// With every action as the contract has it in full, whatever the script left out.
const inFull = (script: Script): Script => ({
  ...script,
  steps: script.steps.map((step) =>
    step.do === "dispatch" ? { ...step, action: action.parse(step.action) } : step,
  ),
});

export async function recordText(script: Script): Promise<string> {
  const recording = await record(inFull(script), version, openHarness);
  state.parse(recording.start.state);
  for (const { effects } of [recording.start, ...recording.steps.map(({ expect }) => expect)])
    for (const each of effects) effect.parse(each);
  return `${JSON.stringify(recording, null, 1)}\n`;
}

export async function generateRecordings(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const script of collectionScripts)
    files.set(recordingFile(script), await recordText(script));
  return files;
}

export const replayRecording = (recording: Recording) => replay(recording, openHarness);
