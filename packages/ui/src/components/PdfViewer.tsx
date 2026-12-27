// A PDF drawn in the page with pdf.js: its pages stacked in a scrolling box, each drawn to a canvas
// when it comes near the viewport and again when the box changes width. pdf.js itself loads the
// first time a viewer mounts (`load-pdf.ts`).
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { twMerge } from "tailwind-merge";

import { pageAt, renderScale } from "./pdf/layout";
import { loadPdfJs } from "./pdf/load-pdf";

export { heightFromFragment, pageFromFragment, withPdfHeight } from "./pdf/layout";

export type PdfViewerProps = {
  // The file's bytes. The viewer copies them: pdf.js hands its input to the worker.
  data: Uint8Array;
  // What the viewer is, for assistive technology ("spec.pdf").
  label: string;
  // The page to show first (1-based).
  initialPage?: number | null;
  // The scrolling box's height in pixels; without it the box fits the pages, up to 640 px.
  height?: number | null;
  className?: string;
};

type Loaded = { doc: PDFDocumentProxy; ratio: number };

// Room around the viewport in which pages are drawn ahead of scrolling to them.
const AHEAD = "600px 0px";

export function PdfViewer({ data, label, initialPage, height, className }: PdfViewerProps) {
  const [state, setState] = useState<Loaded | { error: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pages = useRef<(HTMLDivElement | null)[]>([]);
  const [width, setWidth] = useState(0);
  const [current, setCurrent] = useState(1);

  useEffect(() => {
    let live = true;
    let destroy = () => {};
    void loadPdfJs()
      .then(async (pdfjs) => {
        if (!live) return;
        const task = pdfjs.getDocument({ data: data.slice() });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        const first = await doc.getPage(1);
        const viewport = first.getViewport({ scale: 1 });
        if (live) setState({ doc, ratio: viewport.height / viewport.width });
      })
      .catch((error: unknown) => {
        if (live) setState({ error: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      live = false;
      destroy();
    };
  }, [data]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    // A taller or shorter box has another page across its middle.
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      setCurrent(pageInView(element, pages.current));
    });
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  const loaded = state && "doc" in state ? state : null;

  // Open at the asked page once the pages have their room: once per document and page, so a
  // resize later does not take the reader back there.
  const positioned = useRef<{ doc: PDFDocumentProxy; page: number } | null>(null);
  useEffect(() => {
    if (!loaded || !initialPage || initialPage < 2 || width === 0) return;
    const done = positioned.current;
    if (done && done.doc === loaded.doc && done.page === initialPage) return;
    const element = scroller.current;
    const page = pages.current[Math.min(initialPage, loaded.doc.numPages) - 1];
    if (!element || !page) return;
    element.scrollTop = page.offsetTop - element.offsetTop;
    positioned.current = { doc: loaded.doc, page: initialPage };
  }, [loaded, initialPage, width]);

  const onScroll = () => {
    const element = scroller.current;
    if (element) setCurrent(pageInView(element, pages.current));
  };

  const pageWidth = Math.max(0, width - 24);
  return (
    <section
      aria-label={label}
      data-testid="pdf-viewer"
      data-pages={loaded?.doc.numPages}
      className={twMerge("relative", className)}
    >
      <div
        ref={scroller}
        onScroll={onScroll}
        data-pdf-scroller=""
        // Both in the style, so React puts back what a drag of the box's height changed.
        style={height ? { height, maxHeight: "none" } : { maxHeight: 640 }}
        className="flex min-h-40 flex-col items-center gap-3 overflow-y-auto bg-gray-950/4 p-3"
      >
        {state && "error" in state ? (
          <p className="self-stretch py-6 text-center text-sm text-gray-500">
            This PDF could not be shown.
          </p>
        ) : !loaded ? (
          <div aria-busy="true" className="h-40 self-stretch" />
        ) : (
          Array.from({ length: loaded.doc.numPages }, (_, i) => (
            <PdfPage
              key={i}
              ref={(element) => {
                pages.current[i] = element;
              }}
              doc={loaded.doc}
              number={i + 1}
              width={pageWidth}
              ratio={loaded.ratio}
              root={scroller}
            />
          ))
        )}
      </div>
      {loaded && loaded.doc.numPages > 1 && (
        <div className="pointer-events-none absolute right-3 bottom-3 rounded-full bg-gray-950/70 px-2 py-0.5 text-xs text-surface tabular-nums">
          {current} / {loaded.doc.numPages}
        </div>
      )}
    </section>
  );
}

function pageInView(element: HTMLElement, pages: readonly (HTMLElement | null)[]): number {
  const tops = pages.map((page) => (page ? page.offsetTop - element.offsetTop : 0));
  return pageAt(tops, element.scrollTop, element.clientHeight);
}

function PdfPage({
  ref,
  doc,
  number,
  width,
  ratio,
  root,
}: {
  ref: (element: HTMLDivElement | null) => void;
  doc: PDFDocumentProxy;
  number: number;
  width: number;
  // Height over width: the first page's, until this page has been drawn.
  ratio: number;
  root: React.RefObject<HTMLDivElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [ownRatio, setOwnRatio] = useState<number | null>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.some((entry) => entry.isIntersecting)),
      { root: root.current, rootMargin: AHEAD },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near) {
      // Out of range: give back the canvas's pixels (4 bytes each, megabytes per page), keeping
      // the page's room, so a long PDF holds only the pages near the viewport.
      const target = canvas.current;
      if (target && target.width > 0) {
        target.width = 0;
        target.height = 0;
        setDrawn(false);
      }
      return;
    }
    if (width <= 0) return;
    let live = true;
    let task: RenderTask | null = null;
    void doc
      .getPage(number)
      .then((page) => {
        const target = canvas.current;
        if (!live || !target) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: renderScale(base.width, width, window.devicePixelRatio),
        });
        target.width = Math.floor(viewport.width);
        target.height = Math.floor(viewport.height);
        setOwnRatio(base.height / base.width);
        task = page.render({ canvas: target, viewport });
        return task.promise.then(() => {
          if (live) setDrawn(true);
        });
      })
      // Cancelled by a newer width or unmount; anything else leaves the page blank.
      .catch(() => {});
    return () => {
      live = false;
      task?.cancel();
    };
  }, [doc, number, near, width]);

  return (
    <div
      ref={(element) => {
        box.current = element;
        ref(element);
      }}
      data-testid="pdf-page"
      data-page={number}
      data-drawn={drawn || undefined}
      className="shrink-0 bg-white shadow-sm"
      style={{ width, height: width * (ownRatio ?? ratio) }}
    >
      <canvas ref={canvas} aria-label={`Page ${number}`} className="block h-full w-full" />
    </div>
  );
}
