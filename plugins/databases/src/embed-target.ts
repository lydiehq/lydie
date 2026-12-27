import type { AppApi } from "@lydie/plugin-api";

// What an embed of a collection names. In a folder the file bridge rewrites embeds when a
// collection is renamed, so they keep its name, as Obsidian writes them. Elsewhere a name only
// keeps pointing at the collection once the page's links are indexed, which can come after a
// rename (a hosted page's body reaches the server seconds after the edit): then it matches
// nothing. An id always matches, and the block shows the collection's current title.
export function collectionEmbedTarget(
  app: Pick<AppApi, "services">,
  collection: { id: string; title: string },
): string {
  return `${app.services?.vault ? collection.title : collection.id}.base`;
}
