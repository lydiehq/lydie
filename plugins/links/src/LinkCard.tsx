// What a link popover shows: the target document as the tree's hover card shows it (`DocCard`) or,
// for a web link, its address. Read only when the card is open.
import { DocCard, PageLink, useApp, useBackend, useImageUrl, useQuery } from "@lydie/plugin-api";
import type { DocCardSection, OpenOptions, TabPath } from "@lydie/plugin-api";
import {
  Button,
  buttonStyles,
  ExternalLinkRegular,
  GlobeRegular,
  MailRegular,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { openExternal } from "./open.ts";
import { resolveTarget, savedResolution } from "./resolve.ts";
import { faviconOf, hostOf, sectionOf } from "./targets.ts";

export type Resolved = { state: "loading" } | { state: "found"; id: string } | { state: "missing" };

// Resolves a wiki target: live from the source's saved links (`doc.links`, so creating or renaming
// the target updates it), else once through the resolver (a link typed since the last save).
export function useResolved(target: string | null, sourceId: string | null): Resolved {
  const backend = useBackend();
  const links = useQuery("doc.links", target !== null && sourceId ? { id: sourceId } : null);
  const saved = target !== null && !links.isLoading ? savedResolution(links.data, target) : null;
  const [result, setResult] = useState<{ key: string; value: Resolved }>({
    key: "",
    value: { state: "loading" },
  });
  const key = `${sourceId ?? ""}\u0000${target ?? ""}`;
  const pending = target !== null && !saved && !links.isLoading;
  useEffect(() => {
    if (!pending || target === null) return;
    let live = true;
    void resolveTarget(backend, target, sourceId)
      .catch(() => null)
      .then((id) => {
        if (live) setResult({ key, value: id ? { state: "found", id } : { state: "missing" } });
      });
    return () => {
      live = false;
    };
  }, [backend, target, sourceId, key, pending]);
  if (saved) return saved.id ? { state: "found", id: saved.id } : { state: "missing" };
  return result.key === key ? result.value : { state: "loading" };
}

// The linked document in the same card the tree shows on hover; a `#heading` or `#^block` link
// shows that part instead of the opening.
export function DocPreview({
  id,
  heading,
  blockId,
}: {
  id: string;
  heading: string | null;
  blockId: string | null;
}) {
  const app = useApp();
  const part = blockId ? `^${blockId}` : heading;
  const section: DocCardSection | undefined = part
    ? {
        label: part,
        missing: blockId ? "This block no longer exists." : "This heading no longer exists.",
        select: (content, markdown) => {
          const found = sectionOf(content, app.editor.outline(markdown), { heading, blockId });
          return found.found ? found.nodes : null;
        },
      }
    : undefined;
  return <DocCard id={id} section={section} />;
}

export function ExternalPreview({ href, text }: { href: string; text?: string }) {
  if (href.startsWith("lydie:user/"))
    return (
      <div className="flex flex-col gap-1 px-3.5 py-3" data-testid="person-preview">
        <span className="text-[15px] leading-snug font-semibold text-gray-900">
          {text ?? "Person"}
        </span>
        <span className="text-[12.5px] text-gray-500">A person in this workspace</span>
      </div>
    );
  return (
    <div className="flex flex-col gap-1 px-3.5 py-3" data-testid="url-preview">
      <span className="flex items-center gap-2 text-[15px] leading-snug font-semibold text-gray-900">
        <SiteIcon href={href} className="size-4 shrink-0" />
        <span className="truncate">{siteLabel(href)}</span>
      </span>
      <span className="truncate text-[12.5px] text-gray-500" title={href}>
        {href}
      </span>
    </div>
  );
}

// What a web link is called in its card: the site, or the address of a mailto link.
function siteLabel(href: string): string {
  if (!/^mailto:/i.test(href)) return hostOf(href) || href;
  const address = href.slice(7).split("?")[0] ?? "";
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

// Sites without a /favicon.ico, so each is asked once per session.
const noFavicon = new Set<string>();

export function SiteIcon({ href, className }: { href: string; className?: string }) {
  const src = faviconOf(href);
  const [, setFailed] = useState(0);
  // Through the image proxy in a cloud workspace, so the site does not see who reads the page.
  const url = useImageUrl(src && !noFavicon.has(src) ? src : null);
  if (/^mailto:/i.test(href)) return <MailRegular aria-hidden className={className} />;
  if (!src || !url) return <GlobeRegular aria-hidden className={className} />;
  return (
    <img
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      draggable={false}
      // Most site icons are drawn for a light browser tab bar: on a tile in dark mode.
      className={`rounded-[3px] object-contain dark:rounded-[4px] dark:bg-white dark:p-px ${className ?? ""}`}
      onError={() => {
        noFavicon.add(src);
        setFailed((n) => n + 1);
      }}
    />
  );
}

// The link menu's action for a web link: the site's icon and name, opening it in the browser.
export function ExternalOpenButton({ href }: { href: string }) {
  const label = siteLabel(href);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`Open ${label} in browser`}
      onPress={() => openExternal(href)}
    >
      <SiteIcon href={href} className="size-3.5 shrink-0" />
      <span className="max-w-56 truncate">{label}</span>
      <ExternalLinkRegular aria-hidden className="size-3 shrink-0 opacity-60" />
    </Button>
  );
}

export function UnresolvedPreview({ target }: { target: string }) {
  return (
    <div className="flex flex-col gap-1 px-3.5 py-3" data-testid="unresolved-preview">
      <span className="text-[15px] leading-snug font-semibold text-gray-900">
        {target || "Untitled"}
      </span>
      <span className="text-[12.5px] text-gray-500">This note does not exist yet.</span>
    </div>
  );
}

// A button with an icon and no text: the label shows as a tooltip on hover and keyboard focus.
export function IconAction({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      tooltipOptions={{ placement: "top", offset: 8, delay: 200 }}
      onPress={onPress}
    >
      {children}
    </Button>
  );
}

type OpenAction = (mode: OpenOptions["mode"]) => void;

// The same in every card. With the page's `path` it is a link to it. A new tab or the side are for
// the click's modifiers, as on the link itself.
export function OpenButton({ onOpen, path }: { onOpen: OpenAction; path?: TabPath | null }) {
  const app = useApp();
  const content = "Open";
  if (path)
    return (
      <PageLink
        path={path}
        onOpen={onOpen}
        className={buttonStyles({ size: "sm", variant: "ghost" })}
      >
        {content}
      </PageLink>
    );
  return (
    <Button
      size="sm"
      variant="ghost"
      onPress={(e) =>
        onOpen(
          app.modeFor({
            metaKey: e.metaKey,
            ctrlKey: e.ctrlKey,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
          }),
        )
      }
    >
      {content}
    </Button>
  );
}

export function CardActions({ children }: { children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label="Link actions"
      className="flex flex-wrap items-center gap-0.5 border-t border-gray-950/5 p-1"
    >
      {children}
    </div>
  );
}
