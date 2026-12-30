import { join } from "node:path";

export async function writeDocuments(documents: Record<string, unknown>, dir: string) {
  for (const [name, document] of Object.entries(documents))
    await Bun.write(join(dir, name), `${JSON.stringify(document, null, 2)}\n`);
  Bun.spawnSync([process.execPath, "fmt", dir], { stdio: ["ignore", "ignore", "inherit"] });
}
