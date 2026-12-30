import { parse, schema } from "@lydie/markdown";
import { opener } from "@lydie/plume/testing";

import { lydiePreset } from "../src/index";

export { expectInStep, find } from "@lydie/plume/testing";

export const preset = lydiePreset(schema, { mac: true });
export const open = opener(schema, preset, parse);
