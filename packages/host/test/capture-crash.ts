// The app, killed by the system while it empties the share extension's queue. Run as a process of its
// own by capture-kill.test.ts: bun capture-crash.ts <folder> <"saved" | "leaving">.
import { rename } from "node:fs/promises";
import { join } from "node:path";

import { openPhoneWithQueue } from "./capture-phone.ts";

const [dir, moment] = process.argv.slice(2) as [string, "saved" | "leaving"];
const { queue, files } = await openPhoneWithQueue(dir);
files.remove = async (id) => {
  // Out of the queue, and not yet off the disk.
  if (moment === "leaving")
    await rename(join(dir, "capture/queue", id), join(dir, `capture/queue/.gone-${id}`));
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => {});
};
await queue.drain();
