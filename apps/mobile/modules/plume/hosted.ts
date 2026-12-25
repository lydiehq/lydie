// The engine's bundle for hosted pages, whose shared document has the web editor's schema. Built by
// `bun run build:plume` into ios/plume-hosted-engine.js.
import { createHostedEngine } from "../../src/core/hosted-engine";

(globalThis as { PlumeHosted?: unknown }).PlumeHosted = createHostedEngine();
