// The engine with Lydie's schema and preset, as apps/mobile/modules/plume/engine.ts builds it,
// for the proof's -lydie page and the self-test's second half.
import { schema } from "@lydie/markdown";

import { createHost, lydiePreset } from "../../src/index";

(globalThis as { Plume?: unknown }).Plume = createHost({ schema, preset: lydiePreset(schema) });
