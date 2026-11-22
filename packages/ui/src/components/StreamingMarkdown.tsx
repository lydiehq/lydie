// A reference, not a tsconfig entry: packages that typecheck this source through their own
// tsconfig must see the stylesheet declaration too.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./stylesheet.d.ts" />
import clsx from "clsx";
import { lazy, Suspense } from "react";

import "./streaming.css";

const Renderer = lazy(() => import("./StreamingMarkdownRenderer"));

// Markdown that is still being written (an agent's reply): formatting settles as the text
// arrives and new words fade in. Set like editor content, so a reply reads the same while it
// streams and once it is in a page. Until the renderer has loaded, the text shows as it is.
export function StreamingMarkdown({
  children,
  streaming = true,
  className,
}: {
  // The whole text so far.
  children: string;
  // False once the text is complete: unfinished syntax is no longer closed for it.
  streaming?: boolean;
  className?: string;
}) {
  const classes = clsx("editor-content lydie-streaming-markdown", className);
  return (
    <Suspense fallback={<div className={clsx(classes, "whitespace-pre-wrap")}>{children}</div>}>
      <Renderer text={children} streaming={streaming} className={classes} />
    </Suspense>
  );
}
