// A collection's page keeps its own text: the page body (the body slot's `fallback`, the same
// editor any page has) shows above the views as the description when it has content. Without
// one the views follow the title; "Edit description" in the page's menu opens it.
//
// The page scrolls as one (`useDocumentScroller`): the doc view's title and decor, the description
// and the views, and the bar of views is pinned once it reaches the top (`page-scroll.tsx`).
// Nothing folds or resizes as it goes. Where the doc view does not offer that, the views fill the
// rest of the page, at least most of the window, and scroll inside themselves.
//
// The editor stays mounted in the same place whether or not the page is a collection: an agent
// turning a page into a collection (or back) must not remount it, or text typed moments ago
// would be shown from a stale copy. A plain page gets wrappers without boxes (`contents`).
import {
  DOCUMENT_PINNED_X,
  pageColumnClass,
  pageFullWidthOf,
  useDocumentScroller,
  useIsDatabase,
  useObservable,
  useQuerySelect,
  useTabState,
} from "@lydie/plugin-api";
import type { DocumentSlotProps } from "@lydie/plugin-api";
import { useDatabase } from "@lydie/plugin-api/databases";
import { useCollabDocument } from "@lydie/plugin-api/hosted";
import { Button } from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

import { DatabaseScreen } from "./lazy.tsx";
import { ScreenSkeleton } from "./skeleton.tsx";

// Where a collection's page keeps its tab state (`<key>:view` is the open view).
export const COLLECTION_STATE_KEY = "db";
export const DESCRIBING_KEY = "db:describing";
export const DESCRIPTION_COLLAPSED_KEY = "db:descriptionCollapsed";

// In a cloud workspace the body row is only what the page was made with: the shared page knows.
function useHasText(docId: string): boolean {
  const stored = useQuerySelect("doc.get", { id: docId, includeBody: true }, (s) =>
    Boolean(s.data[0]?.body?.markdown.trim()),
  );
  const collab = useCollabDocument(docId);
  const binding = collab === "loading" ? null : collab;
  const shared = useObservable(binding?.hasBody ? binding.session.hasText : undefined);
  if (collab === "loading") return false;
  return shared ?? stored;
}

export function CollectionBody({ docId, fallback }: DocumentSlotProps) {
  const { definition, isLoading } = useDatabase(docId);
  const hasText = useHasText(docId);
  const fullWidth = useQuerySelect("doc.get", { id: docId, includeBody: true }, (s) =>
    pageFullWidthOf(s.data[0]?.document.properties, true),
  );
  // "Edit description" in the page's menu sets it (`DESCRIBING_KEY`).
  const [adding, setAdding] = useTabState<boolean>(DESCRIBING_KEY, false);
  const [collapsed, setCollapsed] = useTabState<boolean>(DESCRIPTION_COLLAPSED_KEY, false);
  const region = useRef<HTMLElement>(null);
  // Stays open while the cursor is in it, also when everything in it is deleted.
  const [isWriting, setIsWriting] = useState(false);
  const shown = hasText || adding || isWriting;
  const open = shown && !collapsed;
  // The workspace's list of collections (the sidebar's icons use it) usually knows before the
  // collection itself has loaded: its outline shows meanwhile.
  const listed = useIsDatabase(docId);
  const pending = !definition && isLoading && listed;
  const scroller = useDocumentScroller();

  // "Edit description" puts the cursor in the editor, at the top of the page.
  useEffect(() => {
    if (!adding) return;
    scroller?.current?.scrollTo({ top: 0 });
    region.current?.querySelector<HTMLElement>("[data-doc-content]")?.focus();
  }, [adding, scroller]);

  return (
    <div
      className={
        definition || pending
          ? `group/page flex grow flex-col ${scroller ? "" : "min-h-0"}`
          : "contents"
      }
    >
      {/* Always rendered, with no box on a plain page, so the editor inside keeps its place. */}
      <div className={scroller ? `${DOCUMENT_PINNED_X} flex shrink-0 flex-col` : "contents"}>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- blur bubbling up from the editor closes an empty description */}
        <section
          ref={region}
          id={`description-${docId}`}
          aria-label={definition ? "Description" : undefined}
          // Not known yet whether this is a collection: laid out as a page, shown once known.
          className={
            definition
              ? open
                ? "shrink-0 [&_[data-doc-content]]:pb-2"
                : "hidden"
              : pending
                ? "hidden"
                : isLoading
                  ? "flex grow flex-col opacity-0"
                  : "contents"
          }
          data-testid={definition ? "collection-description" : undefined}
          onFocus={() => setIsWriting(true)}
          onBlur={(event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return;
            setIsWriting(false);
            if (!adding) return;
            // Once the description is saved it shows for having text, and the next "Edit
            // description" moves to it again.
            const text = event.currentTarget.querySelector("[data-doc-content]")?.textContent;
            if (!text?.trim() || hasText) setAdding(false);
          }}
        >
          {fallback}
        </section>
        {/* Without a description the views follow the title: one is added from the page's menu. */}
        {definition && (
          <div
            className={`${pageColumnClass(fullWidth)} flex shrink-0 items-center ${shown ? "h-6" : "h-1"}`}
          >
            {shown && (
              <Button
                variant="ghost"
                size="xs"
                aria-expanded={open}
                aria-controls={`description-${docId}`}
                onPress={() => setCollapsed(!collapsed)}
                className={`-ml-1 px-1 font-normal text-gray-400 hover:text-gray-700 ${open ? "opacity-0 group-hover/page:opacity-100 focus-visible:opacity-100" : ""}`}
              >
                {collapsed ? "Show description" : "Hide description"}
              </Button>
            )}
          </div>
        )}
      </div>
      {pending && (
        <div className={scroller ? DOCUMENT_PINNED_X : "contents"}>
          <div className="h-1 shrink-0" />
          <ScreenSkeleton fullWidth={fullWidth} />
        </div>
      )}
      {definition && (
        <div
          data-testid="collection-views"
          className={`flex flex-col ${scroller ? "shrink-0 grow" : open ? "min-h-[70vh] shrink-0 grow" : "min-h-0 grow"}`}
        >
          <DatabaseScreen
            definition={definition}
            stateKey={COLLECTION_STATE_KEY}
            fullWidth={fullWidth}
            scroller={scroller}
          />
        </div>
      )}
    </div>
  );
}
