// In place of @lydie/editor's katex.ts, which imports the stylesheet for a chunk of its own. Here it
// is text (with its fonts) until a document first shows math, so other pages never parse it.
import katex from "katex";

import css from "katex/dist/katex.min.css?inline";

const style = document.createElement("style");
style.textContent = css;
document.head.append(style);

export default katex;
