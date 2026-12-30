import { parse, schema } from "@lydie/markdown";
import type { Request } from "@lydie/plume";
import { startDemo } from "@lydie/plume/demo/app";
import { installReplay } from "@lydie/plume/demo/replay-page";
import type { DomView } from "@lydie/plume/demo/view";

import { lydieClipboard, lydiePreset } from "../src/index";
import { SUITE } from "../test/suite";
import { SAMPLE } from "./sample";

// What this page does as the host: a sub-page is "made" after a moment and answered with a
// link; the other requests are only logged.
function onRequest(request: Request, view: DomView) {
  if (request.type === "host" && request.name === "createSubPage" && request.id) {
    const title = (request.payload as { title?: string } | undefined)?.title || "Untitled";
    const id = request.id;
    setTimeout(() => {
      view.command("respond", {
        id,
        value: {
          type: "wikiLink",
          attrs: { target: title, heading: null, blockId: null, alias: null },
        },
      });
    }, 400);
  }
}

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
if (new URLSearchParams(location.search).has("replay")) installReplay(SUITE);
else
  startDemo({
    schema,
    preset: { ...lydiePreset(schema, { mac, tables: "grid" }), ...lydieClipboard(schema) },
    parse,
    sample: SAMPLE,
    mac,
    onRequest,
  });
