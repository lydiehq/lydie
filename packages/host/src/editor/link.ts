import { queries } from "@lydie/store";

import type { Core } from "../core-host.ts";
import { linkedPage } from "../pages.ts";

type Target = { target: string; heading: string | null; blockId: string | null };

export type EditorLink =
  // A Markdown link. `href` is as written: a web address, or a path to another note.
  | { kind: "href"; href: string }
  // `[[target#heading]]`. An empty target is the open document.
  | ({ kind: "wiki" } & Target)
  // `![[target]]`: a file, a collection or a note shown in place.
  | ({ kind: "embed" } & Target);

// The address of a link that may be handed to the system, or null. Documents hold links from anywhere,
// so only these schemes leave the app.
export function externalUrl(link: EditorLink): string | null {
  if (link.kind !== "href") return null;
  const href = link.href.trim();
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(href) ? href : null;
}

export type LinkGoes =
  { kind: "url"; url: string } | { kind: "page"; id: string } | { kind: "nowhere" };

// Where a link tapped in the page `from` leads.
export async function whereLinkGoes(
  { store, workspaceId, hosted }: Pick<Core, "store" | "workspaceId" | "hosted">,
  from: string,
  link: EditorLink,
): Promise<LinkGoes> {
  const url = externalUrl(link);
  if (url) return { kind: "url", url };
  const written = link.kind === "href" ? link.href : link.target;
  let id = linkedPage(await store.query(queries.outgoingLinks(from)), written);
  if (!id && hosted && link.kind !== "href") {
    // The server indexes a hosted page's links a while after they are written.
    const title = written.split("#")[0]!.trim().toLowerCase();
    const hits = await store.search(workspaceId, title, { limit: 10 });
    id = hits.find((hit) => hit.title.trim().toLowerCase() === title)?.id ?? null;
  }
  return id ? { kind: "page", id } : { kind: "nowhere" };
}
