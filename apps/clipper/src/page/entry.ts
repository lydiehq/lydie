// Built as a classic script (dist/page.js) that the popup injects into the tab. It only defines
// the reader; the popup then calls it in the same (the extension's isolated) world.
import { extractPage } from "./extract.ts";

(globalThis as { __lydieClip?: () => unknown }).__lydieClip = () => extractPage(document);
