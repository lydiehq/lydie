// What the share extension leaves for the app (targets/share/CaptureQueue.swift writes it), as a page.
import { z } from "zod";

const Destination = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("local") }),
  z.object({
    kind: z.literal("hosted"),
    workspaceId: z.string(),
    userId: z.string(),
    name: z.string(),
  }),
]);
export type CaptureDestination = z.infer<typeof Destination>;

const Id = z.uuid().toLowerCase();

const Item = z.object({
  version: z.literal(1),
  // The page's id too, and a file's the attachment's: saving an item again finds what is there.
  id: Id,
  createdAt: z.string(),
  title: z.string(),
  note: z.string(),
  url: z.string().nullish(),
  text: z.string().nullish(),
  files: z.array(z.object({ id: Id, name: z.string(), type: z.string() })),
  destination: Destination,
});
export type CaptureItem = z.infer<typeof Item>;

export function readItem(json: string | null): CaptureItem | null {
  try {
    return Item.parse(JSON.parse(json ?? ""));
  } catch {
    return null;
  }
}

const MAX_TITLE = 255;

const firstLine = (text: string) => text.trim().split(/\r?\n/)[0]!.trim();

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function titleOf(item: CaptureItem): string {
  const title =
    item.title.trim() ||
    firstLine(item.text ?? "") ||
    (item.url ? hostOf(item.url) : "") ||
    (item.files[0]?.name.replace(/\.[^.]+$/, "") ?? "");
  // Never through the middle of a character.
  return (
    title
      .slice(0, MAX_TITLE)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trim() || "Untitled"
  );
}

// `embeds` show the files, in their order.
export function markdownOf(item: CaptureItem, embeds: readonly string[] = []): string {
  let text = item.text?.trim() ?? "";
  // The title says it already.
  if (text && firstLine(text) === titleOf(item)) text = text.slice(firstLine(text).length).trim();
  const parts = [item.note.trim(), text, item.url ?? "", ...embeds].filter(Boolean);
  return parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
}
