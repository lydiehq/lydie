// Page icons are frontmatter properties, so a vault stays readable elsewhere:
//   icon: "🚀"                  an emoji (or any short text), an icon from a set:
//                                `mingcute:pizza`, in a colour `mingcute:pizza:blue`, or one of
//                                our doodles: `doodle:star`, `doodle:star:blue`
//   full-width: true             the page uses the window's width
// Every place that shows a document (tree, tabs, switcher, links) uses `DocIcon`.
import {
  CollectionItemIcon,
  DocumentThumbnailIcon,
  DOODLE_COLORS,
  DoodleIcon,
  doodleMarkup,
  GitHubIcon,
  ICON_COLORS,
  LinkRegular,
  loadSetIcon,
  parseDoodleIcon,
  parseSetIcon,
  SetIcon,
  setIconBody,
  setIconMarkup,
  WordPressIcon,
} from "@lydie/ui";

import { useDatabaseIndex, useIsInDatabaseIndex } from "./database-index.ts";
import { useDocumentMark } from "./doc-marks.ts";

export const PAGE_ICON_KEY = "icon";
// `full-width: true` widens the page to the window; off is the key's absence, not `false`.
export const PAGE_FULL_WIDTH_KEY = "full-width";

// Page options: frontmatter so the file stays portable, but set by their own controls (page-decor,
// the page menu), not properties. Lists of a page's properties leave them out.
export const PAGE_OPTION_KEYS: ReadonlySet<string> = new Set([
  PAGE_ICON_KEY,
  // Pages can still have these from when there were covers, and from imports: kept in the file, not shown.
  "cover",
  "cover-position",
  PAGE_FULL_WIDTH_KEY,
]);

export function isPageOptionKey(key: string): boolean {
  return PAGE_OPTION_KEYS.has(key);
}

// A page's frontmatter without its page options: the properties to show as properties.
export function userPropertyEntries(
  properties: Record<string, unknown> | null | undefined,
): [string, unknown][] {
  return Object.entries(properties ?? {}).filter(([key]) => !PAGE_OPTION_KEYS.has(key));
}

// A page is full width when it says so. A collection's own page (`collection`) is unless it says
// no: its views are what the page is for, so they get the window.
export function pageFullWidthOf(
  properties: Record<string, unknown> | null | undefined,
  collection = false,
): boolean {
  const value = properties?.[PAGE_FULL_WIDTH_KEY];
  if (value === undefined || value === null) return collection;
  return value === true || value === "true" || value === "yes";
}

// How long a page takes to glide between its normal and full width.
export const PAGE_WIDTH_TRANSITION_MS = 300;

// Glides a page column's width and padding while an ancestor has `data-width-transition`: the doc
// view sets it only while full width is toggled, so opening another page does not animate.
// editor-content.css does the same for the editor's blocks.
export const PAGE_WIDTH_TRANSITION =
  "motion-safe:[[data-width-transition]_&]:[transition:max-width_300ms_ease-in-out,padding_300ms_ease-in-out]";

// The column a page's title and decorations sit in, lined up with the editor's text
// (editor-content.css: `--page-text-width`, which follows the text size and line width, with 1rem
// padding; full width: no cap, 5rem padding, or `--page-pad` where an ancestor sets it: a
// collection's own page keeps less).
// Both widths are lengths (`max-w-full`, not `none`), so the change between them can animate.
export function pageColumnClass(fullWidth: boolean): string {
  return `mx-auto w-full ${fullWidth ? "max-w-full px-[var(--page-pad,5rem)]" : "max-w-[calc(var(--page-text-width,688px)+2rem)] px-4"} ${PAGE_WIDTH_TRANSITION}`;
}

export function pageIconOf(properties: Record<string, unknown> | null | undefined): string | null {
  const icon = properties?.[PAGE_ICON_KEY];
  return typeof icon === "string" && icon.trim() ? icon.trim() : null;
}

// A page's icon as it is drawn: the emoji as text, a set's icon or a doodle as its drawing, as
// tall as the text around it unless `size` (px) is given.
export function PageIcon({
  icon,
  size,
  className,
}: {
  icon: string;
  size?: number;
  // For the drawing, e.g. `size-full` to fill an icon box.
  className?: string;
}) {
  const fromSet = parseSetIcon(icon);
  if (fromSet)
    return (
      <SetIcon
        set={fromSet.set}
        name={fromSet.name}
        color={fromSet.color}
        className={className}
        {...(size === undefined ? {} : { size })}
      />
    );
  const doodle = parseDoodleIcon(icon);
  if (!doodle) return icon;
  return (
    <DoodleIcon
      doodle={doodle.doodle}
      color={doodle.color}
      className={className}
      {...(size === undefined ? {} : { size })}
    />
  );
}

// So a drawing that arrives late does not replace a newer icon.
const filling = new WeakMap<HTMLElement, string>();

// The same into an element, where React does not draw (an editor decoration).
export function fillPageIcon(element: HTMLElement, icon: string): void {
  filling.set(element, icon);
  const fromSet = parseSetIcon(icon);
  if (fromSet) {
    element.classList.add(ICON_COLORS[fromSet.color]);
    const body = setIconBody(fromSet.set, fromSet.name);
    element.innerHTML = setIconMarkup(body ?? "");
    if (body === undefined)
      void loadSetIcon(fromSet.set, fromSet.name).then(
        (loaded) => {
          if (loaded && filling.get(element) === icon) element.innerHTML = setIconMarkup(loaded);
        },
        () => {},
      );
    return;
  }
  const doodle = parseDoodleIcon(icon);
  if (!doodle) {
    element.textContent = icon;
    return;
  }
  element.innerHTML = doodleMarkup(doodle.doodle);
  element.classList.add(DOODLE_COLORS[doodle.color]);
}

// The workspace's database ids (one shared live query), for database icons.
export function useDatabaseIds(enabled = true): ReadonlySet<string> {
  return useDatabaseIndex(enabled);
}

export function useIsDatabase(id: string | null | undefined): boolean {
  return useIsInDatabaseIndex(id);
}

// A page icon (emoji, a set's icon or a doodle) when set; otherwise a page with lines of text, a shorter page with another
// popping out behind when it has pages inside (`hasChildren`, the tree), and with `id`, a small
// table for a database. `className` sizes the box the icon is centred in.
export function DocIcon({
  properties,
  id,
  hasChildren = false,
  className = "size-4",
}: {
  properties: Record<string, unknown> | null | undefined;
  id?: string | null;
  hasChildren?: boolean;
  className?: string;
}) {
  const database = useIsDatabase(id);
  const mark = useDocumentMark(id);
  const icon = pageIconOf(properties);
  const box = `inline-flex shrink-0 items-center justify-center ${className}`;
  if (icon)
    return (
      <span aria-hidden data-page-icon={icon} className={`${box} leading-none`}>
        <PageIcon icon={icon} className="size-full" />
      </span>
    );
  // A connected folder shows where it is connected to, in place of the plain page or table.
  if (mark)
    return (
      <span aria-hidden data-connected-icon={mark.connector} title={mark.label} className={box}>
        {mark.connector === "github" ? (
          <GitHubIcon />
        ) : mark.connector === "wordpress" ? (
          <WordPressIcon />
        ) : (
          <LinkRegular />
        )}
      </span>
    );
  if (database)
    return (
      <span aria-hidden data-database-icon="" className={box}>
        <CollectionItemIcon />
      </span>
    );
  return (
    <span aria-hidden data-doc-icon="" className={box}>
      <DocumentThumbnailIcon size="sm" showFoldDecoration={hasChildren} />
    </span>
  );
}
