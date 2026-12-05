// The renderer behind `StreamingMarkdown`, in a chunk of its own (it carries a WebAssembly
// Markdown parser): loaded when text first streams.
// A reference, not a tsconfig entry: packages that typecheck this source through their own
// tsconfig must see the stylesheet declaration too.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./stylesheet.d.ts" />
import { Markdown } from "@pierre/words/react";

import "@pierre/words/styles.css";

export default function StreamingMarkdownRenderer({
  text,
  streaming,
  className,
}: {
  text: string;
  streaming: boolean;
  className: string;
}) {
  return (
    <Markdown
      className={className}
      isAnimating={streaming}
      // New text fades in where it lands; text already shown keeps its place.
      animated={{ animation: "fadeIn", duration: 240 }}
      controls={false}
      lineNumbers={false}
    >
      {text}
    </Markdown>
  );
}
