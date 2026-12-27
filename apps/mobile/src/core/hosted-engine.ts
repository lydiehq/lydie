// The engine for hosted pages: the native view's script and the tests make the same one. A page's Yjs
// document has the web editor's shape, which differs from Markdown's schema; content that does not
// fit makes a page read-only here.
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { lydieClipboard, lydiePreset } from "@lydie/plume-lydie";
import { createCollabHost } from "@lydie/plume-yjs/host";

export { hostedSchema };

export function createHostedEngine() {
  const preset = {
    ...lydiePreset(hostedSchema, { mac: true, tables: "grid", fold: "editor" }),
    ...lydieClipboard(hostedSchema),
  };
  return createCollabHost({ schema: hostedSchema, preset });
}
