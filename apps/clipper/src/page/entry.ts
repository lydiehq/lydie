// Built as a classic script (dist/page.js) that the popup injects into the tab. It only defines
// the reader; the popup then calls it in the same (the extension's isolated) world.
import { extractPage } from "./extract.ts";
import { fetchVideoExtras } from "./video.ts";

type TrustedTypes = {
  defaultPolicy: unknown;
  createPolicy(name: string, rules: { createHTML(value: string): string }): unknown;
};

// Pages that require Trusted Types (YouTube) enforce them in this world too, and the reader parses
// copies of the page's HTML. A default policy made here applies to this world only: the page's
// own scripts stay as strict as the page asked. The reader never writes into the live page.
function allowHtmlParsing() {
  const trustedTypes = (globalThis as { trustedTypes?: TrustedTypes }).trustedTypes;
  if (!trustedTypes || trustedTypes.defaultPolicy) return;
  try {
    trustedTypes.createPolicy("default", { createHTML: (value) => value });
  } catch {
    // The page's CSP names the policies it allows; the reader reports what then fails.
  }
}

const clipper = globalThis as { __lydieClip?: () => unknown; __lydieVideoExtras?: () => unknown };
clipper.__lydieClip = () => {
  allowHtmlParsing();
  return extractPage(document);
};
clipper.__lydieVideoExtras = () => fetchVideoExtras(location.href);
