import type { Backend } from "@lydie/plugin-api";

// Embeds written by name find a collection by title, and `X.base` matches any page titled X, so a
// new collection gets a title no other page has: "Untitled collection 2", and so on.
export async function uniqueTitles(
  backend: Pick<Backend, "info" | "query">,
  bases: readonly string[],
): Promise<string[]> {
  const workspaceId = backend.info.workspaceId;
  const taken = new Set(
    (await backend.query("database.list", { workspaceId })).map((d) => d.title.toLowerCase()),
  );
  const pageHas = async (title: string) =>
    (await backend.query("doc.search", { workspaceId, text: title, limit: 10 })).some(
      (hit) => hit.title.toLowerCase() === title.toLowerCase(),
    );
  const out: string[] = [];
  for (const base of bases) {
    let title = base;
    for (let i = 2; taken.has(title.toLowerCase()) || (await pageHas(title)); i++) {
      title = `${base} ${i}`;
    }
    taken.add(title.toLowerCase());
    out.push(title);
  }
  return out;
}
