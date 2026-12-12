// editor.css repeats the theme values it needs from @lydie/ui's stylesheet: they must not drift.
import { expect, test } from "bun:test";
import { join } from "node:path";

// The phone's own values.
const OWN = ["--font-sans", "--font-mono", "--font-heading"];

async function theme(path: string) {
  const css = await Bun.file(join(import.meta.dir, path)).text();
  const block = /^@theme \{([^]*?)^\}/m.exec(css)?.[1] ?? "";
  const plain = block.replaceAll(/\/\*[^]*?\*\//g, "");
  return new Map(
    [...plain.matchAll(/(--[\w-]+):([^;]+);/g)].map((m) => [m[1]!, m[2]!.replaceAll(/\s+/g, " ")]),
  );
}

test("the theme is the web app's", async () => {
  const ours = await theme("editor.css");
  const original = await theme("../../../../packages/ui/src/styles/index.css");
  expect(ours.size).toBeGreaterThan(10);
  for (const [name, value] of ours) {
    if (!OWN.includes(name)) expect([name, value]).toEqual([name, original.get(name)!]);
  }
});
