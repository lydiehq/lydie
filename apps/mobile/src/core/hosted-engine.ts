// The engine for hosted pages: the native view's script and the tests make the same one. A page's Yjs
// document has the web editor's shape, which differs from Markdown's schema; content that does not
// fit makes a page read-only here, so this is held to the web's schema by a test.
import { schema as markdown } from "@lydie/markdown";
import { lydiePreset } from "@lydie/plume";
import { createCollabHost } from "@lydie/plume-yjs/host";
import { htmlClipboard } from "@lydie/plume/html";
import { Schema } from "prosemirror-model";
import type { AttributeSpec, NodeSpec } from "prosemirror-model";

const { nodes, marks } = markdown.spec;
const withDefault = (attrs: { [name: string]: AttributeSpec } | undefined, name: string) => ({
  ...attrs,
  [name]: { ...attrs?.[name], default: null },
});
const changed: [string, (spec: NodeSpec) => NodeSpec][] = [
  [
    "image",
    (spec) => ({ ...spec, group: "block", inline: false, attrs: withDefault(spec.attrs, "src") }),
  ],
  ["tableCell", (spec) => ({ ...spec, content: "block+" })],
  ["tableHeader", (spec) => ({ ...spec, content: "block+" })],
  ...["bulletList", "orderedList", "taskList"].map(
    (name): [string, (spec: NodeSpec) => NodeSpec] => [
      name,
      (spec) => ({ ...spec, group: "block list" }),
    ],
  ),
];

const link = marks.get("link")!;
export const hostedSchema = new Schema({
  nodes: changed.reduce((all, [name, change]) => all.update(name, change(all.get(name)!)), nodes),
  marks: marks.update("link", { ...link, attrs: withDefault(link.attrs, "href") }),
});

export function createHostedEngine() {
  const preset = {
    ...lydiePreset(hostedSchema, { mac: true, tables: "grid", fold: "editor" }),
    ...htmlClipboard(hostedSchema),
  };
  return createCollabHost({ schema: hostedSchema, preset });
}
