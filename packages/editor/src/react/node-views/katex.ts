// KaTeX, imported only through `loadKatex()` so it lands in a chunk of its own: documents without
// math never fetch it. Its stylesheet is a URL, linked once math is first shown, so no page that
// can merely open an editor carries it among its stylesheets.
// A reference, not a tsconfig entry: packages that typecheck this source through their own
// tsconfig must see the declaration too.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./stylesheet.d.ts" />
import katex from "katex";

import stylesheet from "katex/dist/katex.min.css?url";

// Typeset math waits for its stylesheet, so it never shows unstyled first.
export const ready = new Promise<void>((resolve) => {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = stylesheet;
  link.addEventListener("load", () => resolve());
  link.addEventListener("error", () => resolve());
  document.head.append(link);
});

export default katex;
