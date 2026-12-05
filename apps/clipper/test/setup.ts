// Preloaded by `bun test` (see bunfig.toml): a happy-dom window for the page reader and the
// HTML-to-Markdown step. Not for the end-to-end suite (LYDIE_E2E), which drives a real browser
// and serves pages with Bun's own fetch and Response.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!process.env.LYDIE_E2E) GlobalRegistrator.register();
