// The engine for hosted pages: the native view's script and the tests make the same one. A page's Yjs
// document has the web editor's shape, which differs from Markdown's schema; content that does not
// fit makes a page read-only here.
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { lydiePreset } from "@lydie/plume";
import { createCollabHost } from "@lydie/plume-yjs/host";
import { htmlClipboard } from "@lydie/plume/html";

export { hostedSchema };

export function createHostedEngine() {
  const preset = {
    ...lydiePreset(hostedSchema, { mac: true, tables: "grid", fold: "editor" }),
    ...htmlClipboard(hostedSchema),
  };
  return createCollabHost({ schema: hostedSchema, preset });
}
