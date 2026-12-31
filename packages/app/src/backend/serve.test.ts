import { expect, test } from "bun:test";

import type { LocalBackend } from "./local.ts";
import { serveBackend } from "./serve.ts";

function served(transaction: LocalBackend["transaction"], transactionTimeoutMs?: number) {
  const backend = { transaction } as unknown as LocalBackend;
  return serveBackend(backend, transactionTimeoutMs ? { transactionTimeoutMs } : {}).requests;
}

test("a transaction that fails before it opens fails the begin instead of leaving it waiting", async () => {
  const requests = served(() => Promise.reject(new Error("Backend is closed")));
  const begun = await requests.txBegin({ label: "Rename" });
  expect(begun).toMatchObject({ ok: false, error: { message: "Backend is closed" } });
});

test("a transaction that timed out says so to the calls that come after", async () => {
  const requests = served((_label, fn) => fn({} as never) as Promise<never>, 5);
  const begun = await requests.txBegin({ label: "Rename" });
  if (!begun.ok) throw new Error("begin failed");
  const exec = () => requests.txExec({ tx: begun.value, id: "doc.rename", input: {} });
  const deadline = Date.now() + 20_000;
  while (JSON.stringify(await exec()).includes("Unknown operation") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(await exec()).toMatchObject({
    ok: false,
    error: { message: "Transaction timed out after 5 ms" },
  });
  const end = await requests.txEnd({ tx: begun.value, ok: true });
  expect(end).toMatchObject({ ok: false, error: { message: "Transaction timed out after 5 ms" } });
});
