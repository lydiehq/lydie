// Page icons, stored as a frontmatter property (see `PAGE_ICON_KEY` in the plugin API) so files stay
// portable: `icon: 🚀` or `icon: mingcute:pizza:blue`. Changes are `doc.setProperties` operations, so
// Mod+Z undoes them.
import {
  definePlugin,
  DocIcon,
  docIdOf,
  PAGE_ICON_KEY,
  pageColumnClass,
  pageFullWidthOf,
  PageIcon,
  pageIconOf,
  useIsDatabase,
  useOps,
  useQuerySelect,
} from "@lydie/plugin-api";
import type { AppApi, CommandChoices, DocumentRef, DocumentSlotProps } from "@lydie/plugin-api";
import {
  AriaDialog,
  Button,
  doodleIcon,
  DOODLES,
  EmojiRegular,
  IconPicker,
  loadEmoji,
  loadIconSet,
  parseDoodleIcon,
  parseSetIcon,
  Popover,
  searchEmoji,
  searchSetIcons,
  setIcon,
  setIconLabel,
  WithTooltip,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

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

// "Set page icon" run without a choice (a keybinding) opens the picker on the page: the request
// waits here until that page's decor takes it.
let requested: { docId: string; at: number } | null = null;
// A request no page took in this long (the page did not open) is not taken later by surprise.
const REQUEST_MS = 10_000;
const takers = new Set<() => void>();

function openPicker(app: AppApi, docId: string) {
  requested = { docId, at: Date.now() };
  for (const take of takers) take();
  // Not on screen: open the page, whose decor takes the request.
  if (requested) app.openDoc(docId);
}

// It closes on Escape and on a press outside, and returns focus.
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
    <Popover
      triggerRef={anchor}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      placement="bottom start"
    >
      {/* The popover's height is capped to the room below (or above) the anchor: scroll within it. */}
      <AriaDialog
        aria-label="Choose an icon"
        className="max-h-[inherit] overflow-y-auto overscroll-contain p-2 outline-none"
      >
        <IconPicker
          value={icon}
          onPick={onPick}
          onRecolor={onRecolor}
          onRemove={onRemove}
          suggested={SUGGESTED}
          suggestedIcons={SUGGESTED_ICONS}
        />
      </AriaDialog>
    </Popover>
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

// Where the pointer shows the buttons above the title. At once: the delay is for hiding them.
const BAR_SHOWN =
  "group-hover/decor:opacity-100 group-hover/decor:delay-0 " +
  "group-has-[~*_[data-page-title]:hover]/decor:opacity-100 group-has-[~*_[data-page-title]:hover]/decor:delay-0 " +
  "focus-within:opacity-100 focus-within:delay-0 " +
  "pointer-coarse:group-has-[~*_[data-page-title]:focus]/decor:opacity-100";

function PageDecor({ docId }: DocumentSlotProps) {
  const ops = useOps();
  const properties = useQuerySelect(
    "doc.get",
    { id: docId },
    (s) => s.data[0]?.document.properties ?? null,
  );
  const collection = useIsDatabase(docId);
  const [picking, setPicking] = useState(false);
  const iconAnchor = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const take = () => {
      if (requested?.docId !== docId) return;
      const { at } = requested;
      requested = null;
      if (Date.now() - at <= REQUEST_MS) setPicking(true);
    };
    take();
    takers.add(take);
    return () => {
      takers.delete(take);
    };
  }, [docId]);
  if (!properties) return null;
  const icon = pageIconOf(properties);
  const column = pageColumnClass(pageFullWidthOf(properties, collection));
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
      {/* The icon is 16 px above the title (whose own room above is 48 px). */}
      <div
        className={`${column} ${icon ? `${collection ? "-mb-3" : "-mb-[calc(var(--doc-rem)*2)]"} pt-[calc(var(--doc-rem)*2.5)]` : ""}`}
      >
        {/* Hidden until the pointer is on the title (`data-page-title`, the doc view's) or
            anywhere between and beside them, as in Notion, and a moment longer, so a pointer that
            strays does not lose them; on a touch screen, while the title has focus. They stay
            while the picker is open. Always rendered: the picker the page menu asks for opens
            here too. */}
        <div
          ref={bar}
          className={`relative -mb-7 flex h-7 w-fit gap-0.5 transition-opacity duration-100 ${barPlace} ${
            picking ? "opacity-100" : `opacity-0 delay-200 ${BAR_SHOWN}`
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
        </div>
        {icon && (
          // The margin puts the picture on the title's edge; the button's fill on hover reaches out
          // past it.
          <div ref={iconAnchor} className="relative -ml-[calc(var(--doc-rem)*0.375)] w-fit">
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
      </div>
    </div>
  );
}

// The same choices in the palette, as a page of their own ("Set page icon" › an icon).

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const bare = (text: string) => text.replaceAll("️", "");
// Icons and emoji shown for a search; the page's picker has every one.
const MATCHES = 50;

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

// A choice from the palette (`args`), or, run any other way, the page's picker.
function setFromPalette(app: AppApi, args: unknown) {
  const docId = docIdOf(app.activeTab()?.path);
  if (!docId) return;
  if (typeof args === "string" && args.trim()) {
    void app.backend.ops.doc.setProperties(
      { id: docId, set: { [PAGE_ICON_KEY]: args.trim() } },
      { scope: app.historyScope(), label: "Set page icon" },
    );
  } else openPicker(app, docId);
}

export const pageDecorPlugin = definePlugin({
  id: "page-decor",
  name: "Page icons",
  description: "An icon per page, kept as a frontmatter property.",
  activate(ctx) {
    ctx.documents.register({ id: "page-decor", slot: "top", order: 0, component: PageDecor });
    ctx.commands.register({
      id: "page-decor.setIcon",
      title: "Set page icon",
      icon: <EmojiRegular />,
      group: "Document",
      scope: "document",
      when: (app) => docIdOf(app.activeTab()?.path) !== null,
      choices: iconChoices,
      run: ({ app, args }) => setFromPalette(app, args),
    });
    // The palette lists it once, as the command above (same id).
    ctx.documentMenu.register({
      id: "page-decor.setIcon",
      label: "Icon",
      icon: <EmojiRegular />,
      submenu: IconMenu,
      run: (doc, app) => openPicker(app, doc.id),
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
