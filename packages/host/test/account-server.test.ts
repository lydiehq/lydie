import { afterEach, expect, test } from "bun:test";

import { assembleCore } from "../src/core-host.ts";
import { openText } from "../src/page-text.ts";
import { createPage } from "../src/pages.ts";
import { serveAccounts } from "./account-server.ts";
import { markKnown } from "./known-page.ts";
import { createPhone } from "./phone.ts";
import { until } from "./until.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

test("an account signs in, and a page of its workspace has a text with an image", async () => {
  const server = await serveAccounts();
  cleanups.push(() => server.stop());
  const phone = createPhone(server.address);
  cleanups.push(() => phone.dispose());
  const session = phone.launch();
  await session.signIn({ email: "ann@example.com", password: "password" });
  const [workspace] = await session.workspaces();
  const hosted = await phone.openWorkspace(session, workspace!.id);
  const core = await assembleCore(hosted, hosted);
  void hosted.start().catch(() => {});
  const { id, created } = createPage(core);
  await created;
  await markKnown(core, id);
  const text = openText(hosted, id);
  await until(() => text.body.status.get().kind !== "loading", "the text");
  expect(text.body.status.get().kind).toBe("ready");
  await until(() => text.body.text().includes("Under the image"), "what the server has");
  const image = { documentId: id, src: "attachment:00000000-0000-4000-8000-0000000000aa" };
  expect(await hosted.resolveImage(image)).toEqual({
    kind: "url",
    url: `${server.address}/images/${session.user()!.id}.png`,
  });
  await text.leaves("removed");
  await core.close();
});
