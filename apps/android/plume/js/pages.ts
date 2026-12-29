// bun pages.ts <file>: pages to type in (Keystroke.kt), as a folder has them and as a shared page's Yjs document, with the
// letters someone else writes in it.
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

const LETTERS = 220;
const words = "The quick brown fox jumps over the lazy dog and runs into the deep forest. ";
const text = (value: string, ...marks: object[]) => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks } : {}),
});
const paragraph = (content: object[]) => ({ type: "paragraph", content });
const item = (index: number) => ({
  type: "listItem",
  content: [paragraph([text(`${index} ${words}`)])],
});
// Of ten blocks one is a heading and three are a list's.
const blocks = (count: number) =>
  Array.from({ length: count / 10 }, (_, ten) => [
    { type: "heading", attrs: { level: 2 }, content: [text(`Part ${ten}`)] },
    ...Array.from({ length: 6 }, (_, at) =>
      paragraph([
        text(`${ten}.${at} ${words}`),
        text("important", { type: "bold" }),
        text(` ${words}`),
      ]),
    ),
    { type: "bulletList", content: [1, 2, 3].map(item) },
  ]).flat();

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const pages = [100, 1_000, 5_000].map((count) => {
  const doc = { type: "doc", content: blocks(count) };
  const shared = new Y.Doc();
  prosemirrorToYXmlFragment(hostedSchema.nodeFromJSON(doc), shared.getXmlFragment("default"));
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(shared));
  const letters: string[] = [];
  other.on("update", (update: Uint8Array) => letters.push(base64(update)));
  // A paragraph a quarter down the page: the person types in its middle.
  const fragment = other.getXmlFragment("default");
  const line = fragment.get(Math.floor(fragment.length / 32) * 8 + 2) as Y.XmlElement;
  for (let at = 0; at < LETTERS; at++) (line.get(0) as Y.XmlText).insert(5 + at, "r");
  return { count, doc, state: base64(Y.encodeStateAsUpdate(shared)), letters };
});
await Bun.write(process.argv[2]!, JSON.stringify(pages));
