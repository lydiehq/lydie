// Page icons and covers are frontmatter properties, so a vault stays readable elsewhere:
//   icon: "🚀"                  an emoji (or any short text), an icon from a set:
//                                `mingcute:pizza`, in a colour `mingcute:pizza:blue`, or one of
//                                our doodles: `doodle:star`, `doodle:star:blue`
//   cover: "banner.png"          an attachment file name, an http(s) URL, a colour (`blue`, see
//                                COVER_COLORS, or a hex such as "#e8d5c4") or a gradient
//                                (`gradient:dusk`, see COVER_GRADIENTS)
//   cover-position: 35           vertical focus of a cover image, 0 (top) to 100 (bottom)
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
  useImageUrl,
} from "@lydie/ui";
import { useMemo } from "react";

import { useAttachmentNamed, useAttachmentUrl } from "./attachments.ts";
import { useDocumentMark } from "./doc-marks.ts";
import { useQuery, useWorkspace } from "./react.tsx";

export const PAGE_ICON_KEY = "icon";
export const PAGE_COVER_KEY = "cover";
export const PAGE_COVER_POSITION_KEY = "cover-position";
// `full-width: true` widens the page to the window; off is the key's absence, not `false`.
export const PAGE_FULL_WIDTH_KEY = "full-width";

// Page options: frontmatter so the file stays portable, but set by their own controls (page-decor,
// the page menu), not properties. Lists of a page's properties leave them out.
export const PAGE_OPTION_KEYS: ReadonlySet<string> = new Set([
  PAGE_ICON_KEY,
  PAGE_COVER_KEY,
  PAGE_COVER_POSITION_KEY,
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

// The cover and its vertical focus (0 top to 100 bottom, default the middle); null without one.
export function pageCoverOf(
  properties: Record<string, unknown> | null | undefined,
): { cover: string; position: number } | null {
  const cover = properties?.[PAGE_COVER_KEY];
  if (typeof cover !== "string" || !cover.trim()) return null;
  const raw = Number(properties?.[PAGE_COVER_POSITION_KEY]);
  return {
    cover: cover.trim(),
    position: Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 50,
  };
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

function isUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

// The colours a cover can be instead of an image, by the name kept in the file (`cover: blue`), in
// the order pickers show them: strong ones, then soft ones. They look the same in both themes:
// shades 400-600, which the dark theme leaves as they are, or literals (the gray ramp mirrors in
// dark mode, the pale shades turn dark, and Tailwind has no brown).
export const COVER_COLORS = {
  gray: "bg-[oklch(0.556_0_0)]",
  brown: "bg-[oklch(0.55_0.08_55)]",
  red: "bg-red-500",
  orange: "bg-orange-500",
  yellow: "bg-yellow-400",
  green: "bg-green-500",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  indigo: "bg-indigo-500",
  purple: "bg-purple-500",
  pink: "bg-pink-500",
  black: "bg-[oklch(0.25_0_0)]",
  sand: "bg-[oklch(0.9_0.035_80)]",
  blush: "bg-[oklch(0.88_0.055_15)]",
  mint: "bg-[oklch(0.9_0.06_160)]",
  sky: "bg-[oklch(0.88_0.055_235)]",
  lavender: "bg-[oklch(0.86_0.06_300)]",
} as const;
export type CoverColor = keyof typeof COVER_COLORS;

// The gradients a cover can be, by the name in the file (`cover: gradient:dusk`). `color` is the
// gradient's colour on the whole: it says whether the cover is light or dark. Literal colours, the
// same in both themes.
export const COVER_GRADIENTS = {
  dawn: {
    color: "oklch(0.87 0.08 50)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.9 0.06 85), oklch(0.85 0.1 45) 50%, oklch(0.82 0.1 10))",
  },
  peach: {
    color: "oklch(0.78 0.14 45)",
    image: "linear-gradient(100deg in oklab, oklch(0.86 0.13 80), oklch(0.72 0.18 25))",
  },
  sunset: {
    color: "oklch(0.64 0.19 20)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.75 0.17 60), oklch(0.64 0.22 20) 50%, oklch(0.5 0.2 330))",
  },
  berry: {
    color: "oklch(0.58 0.22 345)",
    image: "linear-gradient(100deg in oklab, oklch(0.68 0.21 5), oklch(0.48 0.22 310))",
  },
  dusk: {
    color: "oklch(0.6 0.14 310)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.5 0.15 275), oklch(0.62 0.16 320) 55%, oklch(0.78 0.12 45))",
  },
  iris: {
    color: "oklch(0.58 0.19 285)",
    image: "linear-gradient(100deg in oklab, oklch(0.6 0.19 260), oklch(0.6 0.22 305))",
  },
  ocean: {
    color: "oklch(0.62 0.14 235)",
    image: "linear-gradient(100deg in oklab, oklch(0.48 0.16 260), oklch(0.76 0.12 205))",
  },
  lagoon: {
    color: "oklch(0.78 0.11 190)",
    image: "linear-gradient(100deg in oklab, oklch(0.7 0.12 225), oklch(0.86 0.12 160))",
  },
  meadow: {
    color: "oklch(0.8 0.15 140)",
    image: "linear-gradient(100deg in oklab, oklch(0.7 0.14 160), oklch(0.89 0.15 115))",
  },
  haze: {
    color: "oklch(0.89 0.05 270)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.9 0.05 220), oklch(0.88 0.06 300) 55%, oklch(0.91 0.05 20))",
  },
  aurora: {
    color: "oklch(0.36 0.08 220)",
    image:
      "radial-gradient(60% 120% at 25% 0% in oklab, oklch(0.72 0.15 165 / 0.85), transparent), radial-gradient(55% 130% at 80% 10% in oklab, oklch(0.58 0.2 300 / 0.85), transparent), linear-gradient(oklch(0.27 0.06 260), oklch(0.22 0.05 270))",
  },
  night: {
    color: "oklch(0.29 0.06 275)",
    image: "linear-gradient(100deg in oklab, oklch(0.2 0.03 265), oklch(0.4 0.11 285))",
  },
} as const;
export type CoverGradient = keyof typeof COVER_GRADIENTS;

const GRADIENT_PREFIX = "gradient:";

// The cover value of a gradient: "gradient:dusk".
export function coverGradient(name: CoverGradient): string {
  return `${GRADIENT_PREFIX}${name}`;
}

export type CoverFill = {
  className: string;
  style?: { backgroundColor: string; backgroundImage?: string };
};

// How a cover that is no image is painted: a palette name by its class, a hex colour (`"#e8d5c4"`)
// as is, a gradient over its own colour. null when the cover is an image.
export function coverFillOf(cover: string | null | undefined): CoverFill | null {
  const value = cover?.trim().toLowerCase();
  if (!value) return null;
  if (Object.hasOwn(COVER_COLORS, value)) return { className: COVER_COLORS[value as CoverColor] };
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(value))
    return { className: "", style: { backgroundColor: value } };
  if (value.startsWith(GRADIENT_PREFIX)) {
    const name = value.slice(GRADIENT_PREFIX.length);
    if (!Object.hasOwn(COVER_GRADIENTS, name)) return null;
    const { color, image } = COVER_GRADIENTS[name as CoverGradient];
    return { className: "", style: { backgroundColor: color, backgroundImage: image } };
  }
  return null;
}

// A URL for page `docId`'s cover: an http(s) URL through `useImageUrl`, or the attachment with that file name
// (null while it loads, when there is no such attachment, or when the cover is a colour or
// gradient).
export function useCoverUrl(cover: string | null, docId: string | null): string | null {
  const file = cover && !isUrl(cover) && !coverFillOf(cover) ? cover : null;
  const match = useAttachmentNamed(file, docId).attachment;
  const url = useAttachmentUrl(match?.id ?? null);
  const remote = useImageUrl(cover && isUrl(cover) ? cover : null);
  if (!cover) return null;
  if (isUrl(cover)) return remote;
  return file && match ? url : null;
}

// The workspace's database ids (one shared live query), for database icons.
export function useDatabaseIds(enabled = true): ReadonlySet<string> {
  const workspace = useWorkspace();
  const { data } = useQuery(
    "database.list",
    enabled ? { workspaceId: workspace.workspaceId } : null,
  );
  return useMemo(() => new Set(data.map((d) => d.id)), [data]);
}

export function useIsDatabase(id: string | null | undefined): boolean {
  return useDatabaseIds(Boolean(id)).has(id ?? "");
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
        {mark.connector === "github" ? <GitHubIcon /> : <LinkRegular />}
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
