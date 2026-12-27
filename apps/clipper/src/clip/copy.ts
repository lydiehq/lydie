// A clip as the Markdown file it would be in Lydie, to paste anywhere: frontmatter with the
// properties `inbox.capture` would store, then the title and the body.
import type { Properties } from "@lydie/contract";
import { serialize } from "@lydie/markdown";

import type { Clip } from "./build.ts";

// `captured`: the day it was copied (YYYY-MM-DD), the frontmatter's Captured.
export function clipText(clip: Clip, captured: string): string {
  const { Link: _link, Type: _type, Captured: _captured, ...rest } = clip.properties;
  const properties: Properties = {
    ...(clip.url ? { Link: clip.url } : {}),
    Type: clip.type,
    ...rest,
    Captured: captured,
  };
  // In Lydie a page's title is its file name, which pasted text doesn't have: a heading carries it.
  const body = clip.markdown.replace(/^\s*\n/, "").trimEnd();
  const title = clip.title.trim().replace(/\s+/g, " ");
  const heading = title
    ? serialize({
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
        ],
      }).trimEnd()
    : "";
  const front = serialize({ type: "doc", content: [] }, properties);
  // A body that already opens with the same heading keeps its own.
  const parts = [heading && body.split("\n", 1)[0] !== heading ? heading : "", body];
  const text = parts.filter(Boolean).join("\n\n");
  return text ? `${front}${text}\n` : front;
}

// The local calendar day: a clip copied at 23:30 was captured that day, not the next in UTC.
export function localDate(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
