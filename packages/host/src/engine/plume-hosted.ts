// The entry of the engine's script for hosted pages, whose shared document has the web editor's schema.
import { createHostedEngine } from "./hosted.ts";

(globalThis as { PlumeHosted?: unknown }).PlumeHosted = createHostedEngine();
