// Where the page sits, above it as in v1: parents › title.
import { docPath, PageLink, useDocPrefetch, useQuery } from "@lydie/plugin-api";
import type { DocumentRef } from "@lydie/plugin-api";
import { buttonStyles, RightRegular } from "@lydie/plugin-api/ui";

// The nearest pages above that the bar has room for.
const MAX_ANCESTORS = 9;

// Links to the pages above, with the look of the bar's ghost buttons (Share, •••), muted, so a
// crumb hovers the same way.
const crumb = buttonStyles({
  variant: "ghost",
  size: "xs",
  className: "min-w-0 shrink font-normal text-gray-400 hover:text-gray-700",
});

function Separator() {
  return <RightRegular aria-hidden className="size-3 shrink-0 text-gray-300" />;
}

function Ancestor({ id, title }: { id: string; title: string }) {
  const prefetch = useDocPrefetch(id);
  return (
    <li className="flex min-w-0 items-center gap-0.5">
      <PageLink path={docPath(id)} title={title} className={crumb} {...prefetch}>
        <span className="truncate">{title || "Untitled"}</span>
      </PageLink>
      <Separator />
    </li>
  );
}

export function Breadcrumbs({ doc }: { doc: DocumentRef }) {
  const ancestors = useQuery("doc.ancestors", { id: doc.id }).data.slice(-MAX_ANCESTORS);
  return (
    <nav
      aria-label="Breadcrumbs"
      className="flex min-w-0 flex-1 items-center text-xs text-gray-400"
    >
      <ol className="flex min-w-0 items-center gap-0.5">
        {ancestors.map(({ id, title }) => (
          <Ancestor key={id} id={id} title={title} />
        ))}
        <li className="flex min-w-0 items-center">
          <span
            aria-current="page"
            className="flex h-5.5 min-w-0 items-center px-2 text-gray-600 select-none"
          >
            <span className="truncate">{doc.title || "Untitled"}</span>
          </span>
        </li>
      </ol>
    </nav>
  );
}
