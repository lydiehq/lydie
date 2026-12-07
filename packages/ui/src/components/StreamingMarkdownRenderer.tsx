// The renderer behind `StreamingMarkdown`, in a chunk of its own (it carries a WebAssembly
// Markdown parser): loaded when text first streams.
// A reference, not a tsconfig entry: packages that typecheck this source through their own
// tsconfig must see the stylesheet declaration too.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./stylesheet.d.ts" />
import { Markdown } from "@pierre/words/react";

import "@pierre/words/styles.css";

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function openableUrl(url: string) {
  try {
    const parsed = new URL(url);
    return LINK_PROTOCOLS.has(parsed.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

// The text is an agent's, and can be steered by what it read: loading an image it names would
// send a request (and whatever the URL carries) without anyone clicking. Links only open on a
// click, in a new window: the desktop shell hands those to the system browser.
function urlTransform(url: string) {
  return openableUrl(url);
}

const LINK_ATTRIBUTES = 'target="_blank" rel="noopener noreferrer"';

// The hooks get the library's HTML, with attribute values already escaped.
function attribute(html: string, name: string) {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(html)?.[1];
}

const components = {
  a: (html: string) => html.replace(/^<a /, `<a ${LINK_ATTRIBUTES} `),
  img: (html: string) => {
    const src = attribute(html, "src");
    const label = attribute(html, "alt") || src || "image";
    if (!src) return `<span data-blocked-image="">${label}</span>`;
    return `<a href="${src}" title="${src}" data-blocked-image="" ${LINK_ATTRIBUTES}>${label}</a>`;
  },
};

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
      urlTransform={urlTransform}
      components={components}
    >
      {text}
    </Markdown>
  );
}
