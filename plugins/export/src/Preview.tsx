import { useLayoutEffect, useRef, useState } from "react";

import { DEFAULT_MARGIN_MM } from "./document.ts";
import type { Paper } from "./document.ts";
import { mmToPx, paginate, PAPER_MM } from "./paginate.ts";
import { EXPORT_CSS } from "./stylesheet.ts";

// The sheets are drawn this wide whatever the paper, so the pane around them never moves.
const SHOWN_WIDTH = 470;

// The page as sheets of the chosen paper, at their real proportions, one under the other.
export function Preview({
  fragment,
  paper,
  pageNumbers,
}: {
  // `app.editor.toHtml`'s safe HTML, with the title and properties.
  fragment: string;
  paper: Paper;
  pageNumbers: boolean;
}) {
  const measure = useRef<HTMLDivElement>(null);
  const [sheets, setSheets] = useState<{ of: string; html: string[] } | null>(null);
  const size = PAPER_MM[paper];
  const margin = mmToPx(DEFAULT_MARGIN_MM);
  const width = mmToPx(size.width);
  const height = mmToPx(size.height);
  const key = `${paper}\n${fragment}`;

  useLayoutEffect(() => {
    const root = measure.current;
    if (!root) return;
    let live = true;
    const cut = () => {
      if (live) setSheets({ of: key, html: paginate(root, height - 2 * margin) });
    };
    cut();
    // A picture changes the layout when it arrives.
    const pending = [...root.querySelectorAll("img")].filter((img) => !img.complete);
    for (const img of pending) {
      img.addEventListener("load", cut, { once: true });
      img.addEventListener("error", cut, { once: true });
    }
    return () => {
      live = false;
      for (const img of pending) {
        img.removeEventListener("load", cut);
        img.removeEventListener("error", cut);
      }
    };
  }, [key, height, margin]);

  // The sheets of the layout before stay up until the new ones are cut: nothing blinks.
  const shown = sheets?.html ?? [];
  const zoom = SHOWN_WIDTH / width;
  return (
    <>
      <style>{EXPORT_CSS}</style>
      <div
        ref={measure}
        aria-hidden
        className="lydie-export pointer-events-none invisible absolute top-0 left-0"
        style={{ width: width - 2 * margin, background: "none" }}
        // oxlint-disable-next-line react/no-danger -- app.editor.toHtml's safe HTML
        dangerouslySetInnerHTML={{ __html: fragment }}
      />
      <ol className="m-0 flex list-none flex-col items-center gap-4 p-0" aria-label="Pages">
        {shown.map((html, i) => (
          // oxlint-disable-next-line react/no-array-index-key -- sheets have no identity but their place
          <li key={i} className="flex flex-col items-center gap-1.5">
            <div
              className="relative overflow-hidden bg-white shadow-sm ring-1 ring-gray-950/8"
              style={{ width: width * zoom, height: height * zoom }}
              data-testid="export-sheet"
            >
              <div
                className="lydie-export absolute top-0 left-0 origin-top-left"
                style={{
                  width: width - 2 * margin,
                  transform: `scale(${zoom})`,
                  // Scaled from the corner: the margin scales with it.
                  marginLeft: margin * zoom,
                  marginTop: margin * zoom,
                }}
                // oxlint-disable-next-line react/no-danger -- cut from the same safe HTML
                dangerouslySetInnerHTML={{ __html: html }}
              />
              {pageNumbers && (
                <span
                  className="absolute inset-x-0 text-center text-gray-500"
                  style={{ bottom: 8 * zoom, fontSize: 10 * zoom }}
                >
                  {i + 1} / {shown.length}
                </span>
              )}
            </div>
            <span className="text-xs text-gray-500 tabular-nums">
              Page {i + 1} of {shown.length}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
