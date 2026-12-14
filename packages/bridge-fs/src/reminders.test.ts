import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fixtureVault, openTestVault } from "./test-utils.ts";
import type { Vault } from "./vault.ts";

afterEach(cleanup);

const list = async (vault: Vault) =>
  (
    await vault.runtime.ops.reminder.list({
      workspaceId: vault.workspaceId,
      includeDismissed: true,
    })
  ).reminders;

test("a folder's reminders follow its files", async () => {
  const folder = fixtureVault({
    "Bank.md":
      "- [ ] Call [Sun 20 Dec 2026, 09:00](lydie:remind/2026-12-20T09:00Z) about the loan\n",
    "Plain.md": "nothing\n",
  });
  const vault = await openTestVault(folder);
  const [first] = await list(vault);
  expect(first).toMatchObject({ at: "2026-12-20T09:00:00.000Z", text: "Call about the loan" });
  await vault.runtime.ops.reminder.dismiss({ id: first!.id });

  writeFileSync(
    join(folder, "Bank.md"),
    "Moved down\n\n- [ ] Call [Sun 20 Dec 2026, 09:00](lydie:remind/2026-12-20T09:00Z) about the loan\n",
  );
  writeFileSync(join(folder, "Plain.md"), "[x](lydie:remind/2026-12-24T10:00Z)\n");
  await vault.bridge.rescan(["Bank.md", "Plain.md"]);
  const after = await list(vault);
  expect(after.map((r) => [r.at, r.dismissedAt !== null])).toEqual([
    ["2026-12-20T09:00:00.000Z", true],
    ["2026-12-24T10:00:00.000Z", false],
  ]);
  expect(after[0]!.id).toBe(first!.id);

  writeFileSync(join(folder, "Bank.md"), "Done\n");
  await vault.bridge.rescan(["Bank.md"]);
  expect((await list(vault)).map((r) => r.at)).toEqual(["2026-12-24T10:00:00.000Z"]);
});
