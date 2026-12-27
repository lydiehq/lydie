// Page icons and covers, stored as frontmatter properties (see `PAGE_ICON_KEY` in the plugin API)
// so files stay portable: `icon: 🚀` or `icon: mingcute:pizza:blue`, and `cover: blue` (a colour), `cover: gradient:dusk`, or an
// image (an attachment's file name or an https URL, with `cover-position: 0–100`). Changes are
// `doc.setProperties` operations, so Mod+Z undoes them.
import {
  coverFillOf,
  definePlugin,
  DocIcon,
  docIdOf,
  PAGE_COVER_KEY,
  PAGE_COVER_POSITION_KEY,
  PAGE_ICON_KEY,
  pageColumnClass,
  pageCoverOf,
  pageFullWidthOf,
  PageIcon,
  pageIconOf,
  useAttachmentNamed,
  useCoverUrl,
  useIsDatabase,
  useOps,
  useQuerySelect,
} from "@lydie/plugin-api";
import type {
  AppApi,
  CommandChoice,
  CommandChoices,
  DocumentRef,
  DocumentSlotProps,
} from "@lydie/plugin-api";
import {
  AriaDialog,
  Button,
  doodleIcon,
  DOODLES,
  EmojiRegular,
  IconPicker,
  LinkRegular,
  loadEmoji,
  loadIconSet,
  parseDoodleIcon,
  parseSetIcon,
  PicRegular,
  Popover,
  searchEmoji,
  searchSetIcons,
  setIcon,
  setIconLabel,
  WithTooltip,
} from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";

import { COLOR_CHOICES, CoverPicker, GRADIENT_CHOICES, RAINBOW, sentence } from "./CoverPicker.tsx";
import type { CoverTab } from "./CoverPicker.tsx";

// Emoji a page is often about, offered first on the picker's emoji tab.
const SUGGESTED =
  "📄 📝 📌 📎 📚 📖 🗂️ 🗓️ ✅ ⭐ 🔥 🚀 💡 🎯 🧭 🧪 🛠️ 🔒 🌱 🌍 🏠 🏢 💼 💰 📈 📊 ⏰ 🎨 🎵 🎬 📷 ❤️ 😀 🤔 👋 🙌 🐛 🧠 🍀 ☕".split(
    " ",
  );

// MingCute icons offered first: on the picker's icons tab, and in the palette before a search.
const SUGGESTED_ICONS =
  "document book-2 notebook star bookmark folder calendar check-circle task flag-1 bulb rocket target home-2 building-2 briefcase wallet-4 chart-bar pen palette music camera heart user-3 group bug code terminal lock-2 earth leaf fire clock-2 trophy gift map compass mail chat-1 key-1 tag inbox archive".split(
    " ",
  );

function isUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

// "Set page icon" and "Set page cover" run without a choice (a keybinding, "Any color…") open the
// pickers on the page: the request waits here until that page's decor takes it.
type Picker = "icon" | "cover";
let requested: { docId: string; picker: Picker; tab: CoverTab; at: number } | null = null;
// A request no page took in this long (the page did not open) is not taken later by surprise.
const REQUEST_MS = 10_000;
const takers = new Set<() => void>();

function openPicker(app: AppApi, docId: string, picker: Picker, tab: CoverTab = "gallery") {
  requested = { docId, picker, tab, at: Date.now() };
  for (const take of takers) take();
  // Not on screen: open the page, whose decor takes the request.
  if (requested) app.openDoc(docId);
}

// The shared popover. It closes on Escape and on a press outside, and returns focus.
function DecorPopover({
  anchor,
  isOpen,
  onClose,
  label,
  placement,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  isOpen: boolean;
  onClose: () => void;
  label: string;
  placement: "bottom start" | "bottom end";
  children: ReactNode;
}) {
  return (
    <Popover
      triggerRef={anchor}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      placement={placement}
    >
      {/* The popover's height is capped to the room below (or above) the anchor: scroll within it. */}
      <AriaDialog
        aria-label={label}
        className="max-h-[inherit] overflow-y-auto overscroll-contain p-2 outline-none"
      >
        {children}
      </AriaDialog>
    </Popover>
  );
}

function IconPopover({
  anchor,
  isOpen,
  icon,
  onPick,
  onRecolor,
  onRemove,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  isOpen: boolean;
  icon: string | null;
  onPick: (icon: string) => void;
  onRecolor: (icon: string) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  return (
    <DecorPopover
      anchor={anchor}
      isOpen={isOpen}
      onClose={onClose}
      label="Choose an icon"
      placement="bottom start"
    >
      <IconPicker
        value={icon}
        onPick={onPick}
        onRecolor={onRecolor}
        onRemove={onRemove}
        suggested={SUGGESTED}
        suggestedIcons={SUGGESTED_ICONS}
      />
    </DecorPopover>
  );
}

function writeIcon(ops: ReturnType<typeof useOps>, docId: string, value: string | null) {
  void ops.doc.setProperties(
    value ? { id: docId, set: { [PAGE_ICON_KEY]: value } } : { id: docId, unset: [PAGE_ICON_KEY] },
    { label: value ? "Set page icon" : "Remove page icon" },
  );
}

// The picker beside a document's menu in a list.
function IconMenu({ doc, close }: { doc: DocumentRef; close(): void }) {
  const ops = useOps();
  const properties = useQuerySelect(
    "doc.get",
    { id: doc.id },
    (s) => s.data[0]?.document.properties ?? null,
  );
  // The picker opens on the tab and colour of the icon it is given first.
  if (!properties) return null;
  const icon = pageIconOf(properties);
  return (
    <IconPicker
      value={icon}
      onPick={(value) => {
        writeIcon(ops, doc.id, value);
        close();
      }}
      onRecolor={(value) => writeIcon(ops, doc.id, value)}
      onRemove={
        icon
          ? () => {
              writeIcon(ops, doc.id, null);
              close();
            }
          : undefined
      }
      suggested={SUGGESTED}
      suggestedIcons={SUGGESTED_ICONS}
    />
  );
}

// The strip of the cover the page's top bar lies over (the doc view's 36 px bar).
const BAR_HEIGHT = 36;
// Lighter than this (relative luminance) and the bar's ink turns dark. Above WCAG's crossover
// (0.18) on purpose: white reads better on mid colours such as orange.
const LIGHT_LUMINANCE = 0.42;

function linear(channel: number) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

// Whether what `draw` paints into a small canvas is light or dark on average. Null when it cannot
// be read: an image from another origin without CORS taints the canvas.
function toneOf(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 4;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    draw(ctx, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum +=
        0.2126 * linear(data[i]!) + 0.7152 * linear(data[i + 1]!) + 0.0722 * linear(data[i + 2]!);
    }
    return sum / (data.length / 4) > LIGHT_LUMINANCE ? "light" : "dark";
  } catch {
    return null;
  }
}

// The part of an `object-fit: cover` image under the bar, at `position` (0–100, vertical).
function barToneOfImage(img: HTMLImageElement, position: number) {
  const { naturalWidth: iw, naturalHeight: ih, clientWidth: w, clientHeight: h } = img;
  if (!iw || !ih || !w || !h) return null;
  const scale = Math.max(w / iw, h / ih);
  const x = (w - iw * scale) / 2;
  const y = ((h - ih * scale) * position) / 100;
  return toneOf((ctx, cw, ch) =>
    ctx.drawImage(img, -x / scale, -y / scale, w / scale, BAR_HEIGHT / scale, 0, 0, cw, ch),
  );
}

function Cover({
  docId,
  cover,
  position,
  actions,
  picking,
  onChange,
}: {
  docId: string;
  cover: string;
  position: number;
  // The buttons' row, which the picker opens at.
  actions: RefObject<HTMLDivElement | null>;
  // The picker is open there.
  picking: boolean;
  onChange: () => void;
}) {
  const ops = useOps();
  const url = useCoverUrl(cover, docId);
  const fill = coverFillOf(cover);
  const named = useAttachmentNamed(fill || isUrl(cover) ? null : cover, docId);
  // Repositioning: off (null), or the position shown while adjusting it.
  const [dragging, setDragging] = useState<number | null>(null);
  // Saved and not yet back from the page: shown meanwhile, so the cover does not snap back.
  const [saving, setSaving] = useState<number | null>(null);
  const [tone, setTone] = useState<"light" | "dark" | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const start = useRef<{ y: number; pos: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const shown = dragging ?? saving ?? position;
  // How light the cover is under the page's top bar, for the doc view to pick its ink
  // (`data-cover-tone`). A colour (or the placeholder while an image loads) by its computed
  // background, an image by the strip it shows there.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const image = img.current;
    setTone(
      image && loaded === url
        ? barToneOfImage(image, shown)
        : toneOf((ctx, w, h) => {
            ctx.fillStyle = getComputedStyle(el).backgroundColor;
            ctx.fillRect(0, 0, w, h);
          }),
    );
  }, [cover, url, loaded, shown]);
  return (
    <div
      ref={box}
      className={`group relative h-[210px] w-full shrink-0 overflow-hidden ${fill ? fill.className : "bg-gray-100"}`}
      style={fill?.style}
      data-testid="page-cover"
      data-page-cover=""
      data-cover={cover}
      data-cover-tone={tone ?? undefined}
      // A single colour, which the doc view paints the tab with: no gradient.
      data-cover-color={fill && !fill.style?.backgroundImage ? cover.toLowerCase() : undefined}
    >
      {fill ? null : url ? (
        <img
          ref={img}
          src={url}
          alt=""
          onLoad={() => setLoaded(url)}
          draggable={false}
          className={`size-full object-cover ${dragging !== null ? "cursor-grab touch-none active:cursor-grabbing" : ""}`}
          style={{ objectPosition: `50% ${shown}%` }}
          onPointerDown={(e) => {
            if (!(e.currentTarget.dataset.reposition === "true")) return;
            start.current = { y: e.clientY, pos: shown };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!start.current) return;
            const delta = ((start.current.y - e.clientY) / e.currentTarget.clientHeight) * 100;
            setDragging(Math.max(0, Math.min(100, Math.round(start.current.pos + delta))));
          }}
          onPointerUp={() => {
            start.current = null;
          }}
          onPointerCancel={() => {
            start.current = null;
          }}
          onLostPointerCapture={() => {
            start.current = null;
          }}
          data-reposition={dragging !== null ? "true" : "false"}
        />
      ) : named.isLoading || named.attachment ? null : (
        <div className="flex size-full items-center justify-center text-xs text-gray-400">
          Cover not found: {cover}
        </div>
      )}
      {url && loaded === url && tone === null && (
        // An image whose colours cannot be read (from another origin): the bar's ink is the white
        // one then, so the image is darkened under it.
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-linear-to-b from-black/40 to-transparent"
        />
      )}
      <div
        ref={actions}
        className={`absolute right-3 bottom-2 flex gap-1 ${
          picking || dragging !== null
            ? ""
            : "opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"
        }`}
      >
        {dragging === null ? (
          <>
            <Button size="sm" variant="secondary" onPress={onChange}>
              Change cover
            </Button>
            {!fill && url && (
              <Button size="sm" variant="secondary" onPress={() => setDragging(position)}>
                Reposition
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                start.current = null;
                setDragging(null);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              onPress={() => {
                start.current = null;
                setSaving(dragging);
                setDragging(null);
                void ops.doc
                  .setProperties(
                    { id: docId, set: { [PAGE_COVER_POSITION_KEY]: dragging } },
                    { label: "Reposition cover" },
                  )
                  .finally(() => setSaving(null));
              }}
            >
              Save position
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

// Where the pointer shows the buttons above the title. At once: the delay is for hiding them.
const BAR_SHOWN =
  "group-hover/decor:opacity-100 group-hover/decor:delay-0 " +
  "group-has-[~*_[data-page-title]:hover]/decor:opacity-100 group-has-[~*_[data-page-title]:hover]/decor:delay-0 " +
  "focus-within:opacity-100 focus-within:delay-0 " +
  "pointer-coarse:group-has-[~*_[data-page-title]:focus]/decor:opacity-100";

type OpenPicker =
  { kind: "none" } | { kind: "icon" } | { kind: "cover"; at: "bar" | "cover"; tab: CoverTab };
const CLOSED: OpenPicker = { kind: "none" };

function PageDecor({ docId }: DocumentSlotProps) {
  const ops = useOps();
  const properties = useQuerySelect(
    "doc.get",
    { id: docId },
    (s) => s.data[0]?.document.properties ?? null,
  );
  const collection = useIsDatabase(docId);
  // One picker at a time. The cover picker: where it opened (by the buttons above the title, or
  // on the cover) and its tab. It stays there when the first cover is set from it.
  const [open, setOpen] = useState<OpenPicker>(CLOSED);
  const picking = open.kind === "icon";
  const covering = open.kind === "cover" ? open : null;
  // A colour shown while the system's colour picker is open, before it is written.
  const [preview, setPreview] = useState<string | null>(null);
  const setPicking = (on: boolean) => {
    if (on) setPreview(null);
    setOpen((o) => (on ? { kind: "icon" } : o.kind === "icon" ? CLOSED : o));
  };
  const setCovering = (next: { at: "bar" | "cover"; tab: CoverTab } | null) =>
    setOpen((o) => (next ? { kind: "cover", ...next } : o.kind === "cover" ? CLOSED : o));
  const iconAnchor = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const coverActions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const take = () => {
      if (requested?.docId !== docId) return;
      const { picker, tab, at } = requested;
      requested = null;
      if (Date.now() - at > REQUEST_MS) return;
      if (picker === "icon") setPicking(true);
      else setCovering({ at: coverActions.current ? "cover" : "bar", tab });
    };
    take();
    takers.add(take);
    return () => {
      takers.delete(take);
    };
  }, [docId]);
  if (!properties) return null;
  const icon = pageIconOf(properties);
  const decor = pageCoverOf(properties);
  const column = pageColumnClass(pageFullWidthOf(properties, collection));
  const cover = preview ?? decor?.cover ?? null;
  const position = decor?.position ?? 50;
  // The preview stays until the page has the colour, so the cover does not flash back.
  const setCover = (next: string) => {
    void ops.doc
      .setProperties(
        { id: docId, set: { [PAGE_COVER_KEY]: next }, unset: [PAGE_COVER_POSITION_KEY] },
        { label: decor ? "Change cover" : "Add cover" },
      )
      .finally(() => setPreview(null));
  };
  const closeCovers = () => {
    setCovering(null);
    setPreview(null);
  };
  const removeCover = () => {
    closeCovers();
    void ops.doc.setProperties(
      { id: docId, unset: [PAGE_COVER_KEY, PAGE_COVER_POSITION_KEY] },
      { label: "Remove cover" },
    );
  };
  const setIcon = (value: string | null, keepOpen = false) => {
    if (!keepOpen) setPicking(false);
    writeIcon(ops, docId, value);
  };
  // The buttons sit in the room the page already has above the title, or above the icon when
  // there is one (the icon is close to the title), so a page is no taller for them.
  // A collection's page has almost no room above its title (12 px, the doc view's: its views get
  // the window), so there they sit at the right end of the title's line.
  const barPlace = icon
    ? "-ml-[7px] -translate-y-8"
    : collection
      ? "ml-auto translate-y-5"
      : cover
        ? "-ml-[7px] translate-y-3"
        : "-ml-[7px] translate-y-5";
  return (
    <div className="group/decor relative flex flex-col" data-testid="page-decor">
      {/* The room between here and the title (the doc view's: 48 px and the title's 8 px margin at
          the default text size, which they follow, as the icon does; a collection's 12 px). Part
          of what shows the buttons, so there is no gap between them and the title where the
          pointer loses them. First, so the buttons lie over it. */}
      <div
        aria-hidden
        data-testid="page-decor-reach"
        className="absolute inset-x-0 top-full h-[calc(var(--doc-rem)*3.5)] in-data-collection:h-3"
      />
      {cover && (
        <Cover
          // Another cover: a drag or an unsaved position on the last one does not carry over.
          key={cover}
          docId={docId}
          cover={cover}
          position={position}
          actions={coverActions}
          picking={covering?.at === "cover"}
          onChange={() => setCovering(covering ? null : { at: "cover", tab: "gallery" })}
        />
      )}
      {/* The icon is 16 px above the title (whose own room above is 48 px), with or without a cover. */}
      <div
        className={`${column} ${icon ? `${collection ? "-mb-3" : "-mb-[calc(var(--doc-rem)*2)]"} ${cover ? "" : "pt-[calc(var(--doc-rem)*2.5)]"}` : ""}`}
      >
        {/* Hidden until the pointer is on the cover, the title (`data-page-title`, the doc view's) or
            anywhere between and beside them, as in Notion, and a moment longer, so a pointer that
            strays does not lose them; on a touch screen, while the title has focus. They stay
            while one of their pickers is open. Always rendered: the pickers the page menu asks
            for open here too. */}
        <div
          ref={bar}
          className={`relative -mb-7 flex h-7 w-fit gap-0.5 transition-opacity duration-100 ${barPlace} ${
            picking || covering ? "opacity-100" : `opacity-0 delay-200 ${BAR_SHOWN}`
          }`}
        >
          {!icon && (
            <Button
              size="sm"
              variant="ghost"
              className="text-gray-500"
              onPress={() => setPicking(!picking)}
            >
              <EmojiRegular aria-hidden data-icon="inline-start" />
              Add icon
            </Button>
          )}
          {!cover && (
            <Button
              size="sm"
              variant="ghost"
              className="text-gray-500"
              onPress={() => setCovering(covering ? null : { at: "bar", tab: "gallery" })}
            >
              <PicRegular aria-hidden data-icon="inline-start" />
              Add cover
            </Button>
          )}
        </div>
        {icon && (
          // On a cover the icon sits across its bottom edge, half on it (the edge through the
          // middle of its 60 px box at the default text size). The margin puts the picture on
          // the title's edge; the button's fill on hover reaches out past it.
          <div
            ref={iconAnchor}
            className={`relative -ml-[calc(var(--doc-rem)*0.375)] w-fit ${cover ? "-mt-[calc(var(--doc-rem)*3.625)]" : ""}`}
          >
            <WithTooltip label="Change page icon">
              <button
                type="button"
                aria-label="Change page icon"
                data-page-icon={icon}
                onClick={() => setPicking(!picking)}
                className="flex size-[1.25em] items-center justify-center rounded-lg text-[length:calc(var(--doc-rem)*3)] leading-none hover:bg-gray-950/5"
              >
                <PageIcon icon={icon} size={48} className="size-[1em]" />
              </button>
            </WithTooltip>
          </div>
        )}
        <IconPopover
          anchor={icon ? iconAnchor : bar}
          isOpen={picking}
          icon={icon}
          onPick={setIcon}
          onRecolor={(value) => setIcon(value, true)}
          {...(icon ? { onRemove: () => setIcon(null) } : {})}
          onClose={() => setPicking(false)}
        />
        <DecorPopover
          anchor={covering?.at === "cover" ? coverActions : bar}
          isOpen={covering !== null}
          onClose={closeCovers}
          label="Choose a cover"
          placement={covering?.at === "cover" ? "bottom end" : "bottom start"}
        >
          <CoverPicker
            docId={docId}
            cover={cover}
            initialTab={covering?.tab ?? "gallery"}
            onPick={setCover}
            onPreview={setPreview}
            onRemove={decor ? removeCover : undefined}
            onClose={closeCovers}
          />
        </DecorPopover>
      </div>
    </div>
  );
}

// The same choices in the palette, as a page of their own ("Set page icon" › an icon).

const bare = (text: string) => text.replaceAll("️", "");
// Icons and emoji shown for a search; the page's picker has every one.
const MATCHES = 50;
// The cover choices that open the page's picker, and its tab they open: "Any color…" for the
// system's colour picker there.
const PICKER_CHOICES: Record<string, CoverTab> = {
  any: "gallery",
  upload: "upload",
  link: "link",
};

async function activeProperties(app: AppApi) {
  const id = docIdOf(app.activeTab()?.path);
  if (!id) return null;
  const rows = await app.backend.query("doc.get", { id });
  return rows[0]?.document.properties ?? null;
}

function searchDoodles(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return DOODLES.filter((doodle) => {
    const text = ` ${doodle.name} ${doodle.id} ${doodle.keywords}`.toLowerCase();
    return words.every((word) => text.includes(` ${word}`));
  });
}

let emojiNames: Map<string, string> | null = null;

const iconChoices: CommandChoices = {
  placeholder: "Search icons, emoji and doodles",
  async list(query, app) {
    const [groups, index, properties] = await Promise.all([
      loadEmoji(),
      loadIconSet("mingcute"),
      activeProperties(app),
    ]);
    emojiNames ??= new Map(groups.flatMap((g) => g.emojis.map((e) => [bare(e.emoji), e.name])));
    const now = pageIconOf(properties);
    const doodle = parseDoodleIcon(now);
    const fromSet = parseSetIcon(now);
    // In the colour of the page's icon, so picking another keeps it.
    const color = doodle?.color ?? fromSet?.color ?? "gray";
    const q = query.trim();
    const choice = (icon: string, title: string, group: string, current: boolean) => ({
      id: icon,
      title,
      group,
      icon: <DocIcon properties={{ [PAGE_ICON_KEY]: icon }} />,
      ...(current ? { current } : {}),
    });
    const icons = (
      q
        ? searchSetIcons(index, q, MATCHES)
        : SUGGESTED_ICONS.map((name) => ({ set: "mingcute" as const, name }))
    ).map(({ set, name }) =>
      choice(
        setIcon(set, name, color),
        setIconLabel(name),
        q ? "Icons" : "Suggested icons",
        fromSet?.set === set && fromSet.name === name,
      ),
    );
    // Doodles are secondary: listed before a search only when the page has one.
    const doodles = (q ? searchDoodles(q) : doodle ? DOODLES : []).map((d) =>
      choice(doodleIcon(d.id, color), d.name, "Doodles", d.id === doodle?.doodle.id),
    );
    const emoji = (
      q
        ? searchEmoji(groups, q, MATCHES)
        : SUGGESTED.map((e) => ({ emoji: e, name: emojiNames?.get(bare(e)) ?? e }))
    ).map((e) =>
      choice(
        e.emoji,
        sentence(e.name),
        q ? "Emoji" : "Suggested emoji",
        now !== null && !doodle && !fromSet && bare(e.emoji) === bare(now),
      ),
    );
    // The kind the page has now first, as the picker opens on its tab.
    if (doodle) return [...doodles, ...icons, ...emoji];
    if (now && !fromSet) return [...emoji, ...icons, ...doodles];
    return [...icons, ...emoji, ...doodles];
  },
};

function Swatch({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return (
    <span
      aria-hidden
      className={`size-3.5 rounded-full ring-1 ring-gray-950/10 ring-inset ${className}`}
      style={style}
    />
  );
}

const coverChoices: CommandChoices = {
  placeholder: "Search covers",
  async list(query, app) {
    const now = pageCoverOf(await activeProperties(app))?.cover ?? null;
    const fill = coverFillOf(now);
    const value = fill && now ? now.toLowerCase() : null;
    const hex = value?.startsWith("#") ? value : null;
    const current = (is: boolean) => (is ? { current: true } : {});
    const all: CommandChoice[] = [
      ...COLOR_CHOICES.map(({ id, name, className }) => ({
        id,
        title: name,
        group: "Colors",
        icon: <Swatch className={className} />,
        ...current(value === id),
      })),
      {
        id: "any",
        title: "Any color…",
        group: "Colors",
        icon: <Swatch style={{ background: hex ?? RAINBOW }} />,
        ...current(hex !== null),
      },
      ...GRADIENT_CHOICES.map(({ id, name, style }) => ({
        id,
        title: name,
        group: "Gradients",
        icon: <Swatch style={style ?? {}} />,
        ...current(value === id),
      })),
      { id: "upload", title: "Upload an image…", group: "Image", icon: <PicRegular /> },
      { id: "link", title: "Link to an image…", group: "Image", icon: <LinkRegular /> },
    ];
    const q = query.trim().toLowerCase();
    return q ? all.filter((c) => `${c.title} ${c.group}`.toLowerCase().includes(q)) : all;
  },
};

// A choice from the palette (`args`), or, run any other way, the page's picker.
function setFromPalette(app: AppApi, picker: Picker, args: unknown) {
  const docId = docIdOf(app.activeTab()?.path);
  if (!docId) return;
  const options = { scope: app.historyScope(), label: `Set page ${picker}` };
  if (picker === "icon" && typeof args === "string" && args.trim()) {
    void app.backend.ops.doc.setProperties(
      { id: docId, set: { [PAGE_ICON_KEY]: args.trim() } },
      options,
    );
  } else if (picker === "cover" && typeof args === "string" && coverFillOf(args)) {
    void app.backend.ops.doc.setProperties(
      { id: docId, set: { [PAGE_COVER_KEY]: args }, unset: [PAGE_COVER_POSITION_KEY] },
      options,
    );
  } else openPicker(app, docId, picker, PICKER_CHOICES[String(args)]);
}

export const pageDecorPlugin = definePlugin({
  id: "page-decor",
  name: "Page icons and covers",
  description: "An icon and a cover per page, kept as frontmatter properties.",
  activate(ctx) {
    ctx.documents.register({ id: "page-decor", slot: "top", order: 0, component: PageDecor });
    for (const [picker, title, icon, choices] of [
      ["icon", "Set page icon", <EmojiRegular key="icon" />, iconChoices],
      ["cover", "Set page cover", <PicRegular key="cover" />, coverChoices],
    ] as const) {
      ctx.commands.register({
        id: `page-decor.set${picker === "icon" ? "Icon" : "Cover"}`,
        title,
        icon,
        group: "Document",
        scope: "document",
        when: (app) => docIdOf(app.activeTab()?.path) !== null,
        choices,
        run: ({ app, args }) => setFromPalette(app, picker, args),
      });
    }
    // The palette lists it once, as the command above (same id).
    ctx.documentMenu.register({
      id: "page-decor.setIcon",
      label: "Icon",
      icon: <EmojiRegular />,
      submenu: IconMenu,
      run: (doc, app) => openPicker(app, doc.id, "icon"),
    });
    ctx.commands.register({
      id: "page-decor.removeIcon",
      title: "Remove page icon",
      icon: <EmojiRegular />,
      group: "Document",
      scope: "document",
      when: (app) => docIdOf(app.activeTab()?.path) !== null,
      run: ({ app }) => {
        const docId = docIdOf(app.activeTab()?.path);
        if (!docId) return;
        void app.backend.ops.doc.setProperties(
          { id: docId, unset: [PAGE_ICON_KEY] },
          { scope: app.historyScope(), label: "Remove page icon" },
        );
      },
    });
  },
});

export default pageDecorPlugin;
