import { htmlClipboard } from "../src/html/index";
import { standardPreset } from "../src/index";
import { STANDARD } from "../test/conformance";
import { parse } from "../test/markdown";
import { testSchema as schema } from "../test/schema";
import { startDemo } from "./app";
import { installReplay } from "./replay-page";
import { SAMPLE } from "./sample";

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
if (new URLSearchParams(location.search).has("replay")) installReplay(STANDARD);
else
  startDemo({
    schema,
    preset: { ...standardPreset(schema, { mac, tables: "grid" }), ...htmlClipboard(schema) },
    parse,
    sample: SAMPLE,
    mac,
  });
