// Used by crash.test.ts: opens argv[2] with the database argv[3] and writes notes until it is killed,
// naming each on stdout once its operation is complete.
import { crashBody } from "./crash-body.ts";
import { openVault } from "./vault.ts";

const [folder, databasePath] = process.argv.slice(2);
if (!folder || !databasePath) throw new Error("usage: crash-vault <folder> <database>");
const vault = await openVault({ folder, databasePath, watch: false });
const { workspaceId, runtime } = vault;
for (let i = 0; ; i++) {
  const { id } = await runtime.ops.doc.create({
    workspaceId,
    title: `Note ${i}`,
    markdown: crashBody(i, "made"),
  });
  await runtime.ops.doc.updateBody({ id, markdown: crashBody(i, "changed") });
  process.stdout.write(`${i}\n`);
}
