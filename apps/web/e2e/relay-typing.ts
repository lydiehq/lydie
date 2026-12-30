// By hand, after `bun run build:e2e`: `bun e2e/relay-typing.ts [keys]`. Types into the app's editor over
// a relay on this machine, and prints what a key costs on the wire and how long it takes to be in
// someone else's page.
import { decodeClient } from "@lydie/relay";
import { TestRelay } from "@lydie/relay/testing";

import { activeEditor, startServer } from "./helpers.ts";
import { enter, openShared } from "./relay-page.ts";

const keys = Number(process.argv[2] ?? 100);
const GAP_MS = 120;

const server = await startServer();
const relay = new TestRelay();
const wire = relay.serve();
const doc = crypto.randomUUID();
const opened: Awaited<ReturnType<typeof openShared>>[] = [];

const at = (values: number[], share: number) =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))]!;
const show = (values: number[]) =>
  `median ${at(values, 0.5).toFixed(1)}, p95 ${at(values, 0.95).toFixed(1)}`;

try {
  const ada = await openShared(server.url, wire.url, "Ada", doc);
  opened.push(ada);
  const bob = await openShared(server.url, wire.url, "Bob", doc);
  opened.push(bob);
  await enter(ada.page);
  await ada.page.keyboard.type("Start ");
  await activeEditor(bob.page).locator("p").filter({ hasText: "Start" }).waitFor();

  // Both pages read the machine's clock.
  await ada.page.evaluate(() => {
    const times: number[] = ((window as any).pressed = []);
    addEventListener("keydown", () => times.push(performance.timeOrigin + performance.now()), true);
  });
  await activeEditor(bob.page).evaluate((editor) => {
    const times: number[] = ((window as any).shown = []);
    const count = () => editor.textContent!.split("x").length - 1;
    new MutationObserver(() => {
      const now = performance.timeOrigin + performance.now();
      while (times.length < count()) times.push(now);
    }).observe(editor, { childList: true, characterData: true, subtree: true });
  });

  const sent: { push: number[]; presence: number[] } = { push: [], presence: [] };
  const connect = relay.connect.bind(relay);
  relay.connect = (user, link) => {
    const peer = connect(user, link);
    return {
      ...peer,
      receive(bytes) {
        const { type } = decodeClient(bytes);
        if (user === "Ada" && (type === "push" || type === "presence")) {
          sent[type].push(bytes.byteLength);
        }
        peer.receive(bytes);
      },
    };
  };
  // Counted from the next connection on.
  relay.cut("Ada");
  relay.restore("Ada");
  await ada.page.keyboard.type("again");
  await activeEditor(bob.page).locator("p").filter({ hasText: "again" }).waitFor();
  await ada.page.evaluate(() => void ((window as any).pressed.length = 0));
  sent.push = [];
  sent.presence = [];

  await ada.page.keyboard.type("x".repeat(keys), { delay: GAP_MS });
  await bob.page.waitForFunction((n) => (window as any).shown.length >= n, keys);

  const pressed: number[] = await ada.page.evaluate(() => (window as any).pressed);
  const shown: number[] = await bob.page.evaluate(() => (window as any).shown);
  const delays = pressed.map((time, i) => shown[i]! - time);
  const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0);
  console.log(`${keys} keys, one every ${GAP_MS} ms`);
  console.log(`key to the other page's DOM, ms: ${show(delays)}`);
  console.log(`change, bytes: ${show(sent.push)} (${sent.push.length} messages)`);
  console.log(`caret, bytes: ${show(sent.presence)} (${sent.presence.length} messages)`);
  console.log(
    `sent per key, bytes: ${((total(sent.push) + total(sent.presence)) / keys).toFixed(1)}`,
  );
} finally {
  for (const { context } of opened) await context.close();
  wire.stop();
  await server.stop();
}
