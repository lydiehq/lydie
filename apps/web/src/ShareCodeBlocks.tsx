import { CodeBlockToolbar } from "@lydie/ui";
import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";

type Block = { slot: HTMLElement; code: HTMLElement; language: string | null };

// The editor's code block, for the server's bare `<pre><code>`: the same frame, and the toolbar
// in its corner with only the copy button working.
const BOX = "group/code relative mt-[calc(var(--doc-spacing)*4)] mb-[calc(var(--doc-spacing)*10)]";
const FRAME = "m-0! overflow-x-auto rounded-lg border border-gray-200 bg-gray-50 p-[0.75em]";
const SLOT =
  "absolute top-2 right-2 opacity-0 transition-opacity group-hover/code:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";

export function ShareCodeBlocks({
  article,
  html,
}: {
  article: RefObject<HTMLElement | null>;
  html: string;
}) {
  const [blocks, setBlocks] = useState<Block[]>([]);
  useLayoutEffect(() => {
    const root = article.current;
    if (!root) return;
    const found: Block[] = [];
    for (const pre of root.querySelectorAll("pre:not(.raw)")) {
      const code = pre.firstElementChild;
      if (!(code instanceof HTMLElement) || code.tagName !== "CODE") continue;
      const box = document.createElement("div");
      box.className = BOX;
      const slot = document.createElement("div");
      slot.className = SLOT;
      pre.replaceWith(box);
      pre.classList.add(...FRAME.split(" "));
      box.append(pre, slot);
      const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1] ?? null;
      found.push({ slot, code, language });
    }
    // oxlint-disable-next-line react-hooks/set-state-in-effect -- the blocks are read off the inserted HTML
    setBlocks(found);
  }, [article, html]);
  return blocks.map(({ slot, code, language }, index) =>
    createPortal(
      <CodeBlockToolbar
        language={language}
        languages={[]}
        onLanguageChange={() => {}}
        isEditable={false}
        copy={() => navigator.clipboard.writeText(code.textContent ?? "")}
      />,
      slot,
      String(index),
    ),
  );
}
