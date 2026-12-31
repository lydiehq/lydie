// What a keystroke of someone else's costs a device that keeps a folder:
//   bun scripts/keystroke.ts [--blocks=2000] [--seconds=10] [--open]
// Five keys a second into one page. Prints the CPU time for each, the relay's and the writer's left out.
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { SyncClient } from "@lydie/relay";
import { TestRelay, textOf } from "@lydie/relay/testing";

import { cleanup, publish, quiesce } from "../test/device.ts";

const { values } = parseArgs({
  options: {
    blocks: { type: "string", default: "2000" },
    seconds: { type: "string", default: "10" },
    open: { type: "boolean", default: false },
  },
});
const line = (i: number) =>
  i % 20 === 0
    ? `## Section ${i / 20}`
    : i % 7 === 0
      ? `- item ${i} with **bold**\n- another item [[Note ${i}]]`
      : `Paragraph ${i}: some prose with a [link](https://example.com) and \`code\`.`;
const text = `${Array.from({ length: Number(values.blocks) }, (_, i) => line(i)).join("\n\n")}\n`;

const relay = new TestRelay(1000);
const device = await publish("a", relay, { "Big.md": text }, { disk: true });
await quiesce(relay, [device]);
const id = device.vault.bridge.idOf("Big")!;
if (values.open) device.client.doc(id);
const writer = new SyncClient();
writer.connect(relay.transport("b"));
await writer.whenIdle();
const typed = textOf(writer.doc(id), 1);
await sleep(500);

const keys = Number(values.seconds) * 5;
// The same keys with the folder stopped: what is not its doing.
const run = async () => {
  const before = process.cpuUsage();
  const started = performance.now();
  for (let i = 0; i < keys; i++) {
    typed.insert(1, "x");
    await sleep(Math.max(0, started + (i + 1) * 200 - performance.now()));
  }
  await device.peer.settle();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000 / keys;
};
const withFolder = await run();
const file = (await device.folder())["Big.md"]!;
if (!file.includes("x".repeat(keys))) throw new Error("the file does not have the keys");
await device.peer.stop();
const without = await run();
console.log(
  `${(withFolder - without).toFixed(1)} ms of CPU a key (${withFolder.toFixed(1)} with the folder, ${without.toFixed(1)} without)`,
);
await device.close();
cleanup();
process.exit(0);
