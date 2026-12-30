import { useEffect, useRef, useState } from "react";
import {
  Autocomplete,
  Collection,
  Header,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Radio,
  RadioGroup,
  TabList,
  TabPanel,
  Tabs,
  Virtualizer,
} from "react-aria-components";
import type { Key } from "react-aria-components";

import { loadEmoji, searchEmoji } from "../emoji/emoji";
import type { Emoji, EmojiGroup } from "../emoji/emoji";
import { loadIconSet, parseSetIcon, searchSetIcons, setIcon } from "../icon-sets/icon-sets";
import type { IconSetIndex, SetIconInfo } from "../icon-sets/icon-sets";
import { SetIcon } from "../icon-sets/SetIcon";
import { DoodleIcon } from "../identity/Doodle";
import { DOODLE_COLORS, doodleIcon, DOODLES, parseDoodleIcon } from "../identity/doodles";
import type { Doodle, DoodleColor } from "../identity/doodles";
import { Button } from "./Button";
import { PickerTab } from "./PickerTab";
import { SearchField } from "./SearchField";
import { SectionedGridLayout } from "./sectioned-grid-layout";

export type IconPickerProps = {
  // The icon now: a set's (`mingcute:pizza:blue`), an emoji, a doodle (`doodle:star:blue`) or none.
  value?: string | null | undefined;
  // Something was chosen: the host sets it and closes the picker.
  onPick: (icon: string) => void;
  // The icon or doodle that is the icon now, in another colour. The picker stays open.
  onRecolor?: ((icon: string) => void) | undefined;
  // Shows "Remove".
  onRemove?: (() => void) | undefined;
  // Emoji offered first on the emoji tab.
  suggested?: readonly string[] | undefined;
  // Names of the set's icons offered first on the icons tab.
  suggestedIcons?: readonly string[] | undefined;
};

type TabId = "icons" | "emoji" | "doodles";
const TABS: TabId[] = ["icons", "emoji", "doodles"];
const SET = "mingcute";

// One cell of the grid: an icon, an emoji or a doodle. `id` is unique in the list (a suggested emoji is
// also in its group, so it has its own); `icon` is what picking it gives.
type Cell = { id: string; name: string } & (
  | { kind: "icon"; icon: SetIconInfo }
  | { kind: "emoji"; emoji: string }
  | { kind: "doodle"; doodle: Doodle }
);
type Section = { id: string; title: string | null; cells: Cell[] };

// The list scrolls; the virtualizer places sections, titles and cells (SectionedGridLayout: eight
// columns of 36 px cells under a 28 px title per section) and renders those in view, so the
// emoji tab mounts a few rows, not two thousand cells.
const GRID = { columns: 8, cellSize: 36, headerHeight: 28 };
const listClass = "min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none";
// The virtualizer puts each title and cell in a wrapper of the layout's size: they fill it, or a
// cell's hover tile is only as tall as its emoji.
const titleClass = "flex size-full items-center px-1 text-xs font-medium text-gray-500";
// Focus stays in the search field (virtual focus): the cell it points at shows the ring.
const cellClass =
  "flex size-full cursor-default items-center justify-center rounded-md outline-none hover:bg-gray-950/5 selected:bg-gray-950/10 data-focus-visible:ring-2 data-focus-visible:ring-blue-600 data-focus-visible:ring-inset";

const COLOR_NAMES = Object.keys(DOODLE_COLORS) as DoodleColor[];

// One emoji standing for each group, on the buttons that jump to it.
const GROUP_MARKS: Record<string, string> = {
  "Smileys and people": "😀",
  "Animals and nature": "🐻",
  "Food and drink": "🍎",
  "Travel and places": "✈️",
  Activities: "⚽",
  Objects: "💡",
  Symbols: "💛",
  Flags: "🏁",
};

const bare = (text: string) => text.replaceAll("️", "");

function searchDoodles(query: string): Doodle[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return DOODLES;
  return DOODLES.filter((doodle) => {
    const text = ` ${doodle.name} ${doodle.id} ${doodle.keywords}`.toLowerCase();
    return words.every((word) => text.includes(` ${word}`));
  });
}

const iconCells = (list: readonly SetIconInfo[], prefix = ""): Cell[] =>
  list.map((icon) => ({
    kind: "icon",
    id: `${prefix}${icon.set}:${icon.name}`,
    name: icon.label,
    icon,
  }));
const doodleCells = (list: readonly Doodle[]): Cell[] =>
  list.map((doodle) => ({ kind: "doodle", id: `doodle:${doodle.id}`, name: doodle.name, doodle }));
const emojiCells = (list: readonly Emoji[], prefix = ""): Cell[] =>
  list.map((e) => ({ kind: "emoji", id: `${prefix}${e.emoji}`, name: e.name, emoji: e.emoji }));

type SectionInput = {
  query: string;
  tab: TabId;
  groups: EmojiGroup[] | null;
  index: IconSetIndex | null;
  suggested: readonly string[] | undefined;
  suggestedIcons: readonly string[] | undefined;
};

function sectionsFor({
  query,
  tab,
  groups,
  index,
  suggested,
  suggestedIcons,
}: SectionInput): Section[] {
  const searching = query.trim() !== "";
  if (searching) {
    const found: Record<TabId, Cell[]> = {
      icons: index ? iconCells(searchSetIcons(index, query)) : [],
      emoji: groups ? emojiCells(searchEmoji(groups, query)) : [],
      doodles: doodleCells(searchDoodles(query)),
    };
    const titles: Record<TabId, string> = { icons: "Icons", emoji: "Emoji", doodles: "Doodles" };
    // The open tab's kind first.
    return [tab, ...TABS.filter((t) => t !== tab)]
      .filter((kind) => found[kind].length > 0)
      .map((kind) => ({ id: kind, title: titles[kind], cells: found[kind] }));
  }
  if (tab === "doodles") return [{ id: "doodles", title: null, cells: doodleCells(DOODLES) }];
  if (tab === "icons") {
    if (!index) return [];
    const picks = (suggestedIcons ?? []).flatMap((name) => index.byName.get(name) ?? []);
    const categories = index.categories.map((category) => ({
      id: `category:${category.name}`,
      title: category.name,
      cells: iconCells(category.icons),
    }));
    return picks.length > 0
      ? [
          { id: "suggested", title: "Suggested", cells: iconCells(picks, "suggested:") },
          ...categories,
        ]
      : categories;
  }
  const out: Section[] = [];
  if (suggested && suggested.length > 0) {
    const names = emojiNames(groups);
    const emojis = suggested.map((emoji) => ({
      emoji,
      name: names.get(bare(emoji)) ?? emoji,
      tags: "",
    }));
    out.push({ id: "suggested", title: "Suggested", cells: emojiCells(emojis, "suggested:") });
  }
  for (const group of groups ?? []) {
    out.push({ id: `group:${group.name}`, title: group.name, cells: emojiCells(group.emojis) });
  }
  return out;
}

function emojiNames(groups: EmojiGroup[] | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const group of groups ?? []) for (const e of group.emojis) out.set(bare(e.emoji), e.name);
  return out;
}

// Picks an icon: one from the set or a doodle, in a colour, or any emoji. One search covers all
// three; nothing but what is in the lists can be chosen. React Aria's Autocomplete over a grid ListBox: focus
// stays in the search while the arrow keys move through the cells, Enter takes the one they are
// on (after typing, the first match), Escape clears the search and then closes the popover.
export function IconPicker({
  value,
  onPick,
  onRecolor,
  onRemove,
  suggested,
  suggestedIcons,
}: IconPickerProps) {
  const current = parseDoodleIcon(value);
  const currentIcon = parseSetIcon(value);
  const isEmoji = Boolean(value) && !current && !currentIcon;
  const [tab, setTab] = useState<TabId>(isEmoji ? "emoji" : current ? "doodles" : "icons");
  const [query, setQuery] = useState("");
  const [color, setColor] = useState<DoodleColor>(current?.color ?? currentIcon?.color ?? "gray");
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [index, setIndex] = useState<IconSetIndex | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [layout] = useState(() => new SectionedGridLayout());

  useEffect(() => {
    let live = true;
    void loadEmoji().then(
      (loaded) => {
        if (live) setGroups(loaded);
      },
      () => {},
    );
    void loadIconSet(SET).then(
      (loaded) => {
        if (live) setIndex(loaded);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  // A new search or tab starts at the top.
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [query, tab]);

  const searching = query.trim() !== "";
  const sections = sectionsFor({ query, tab, groups, index, suggested, suggestedIcons });

  const iconOf = (cell: Cell) =>
    cell.kind === "icon"
      ? setIcon(cell.icon.set, cell.icon.name, color)
      : cell.kind === "doodle"
        ? doodleIcon(cell.doodle.id, color)
        : cell.emoji;
  const cells = new Map(sections.flatMap((s) => s.cells.map((c) => [c.id, c])));
  // The icon now, wherever it shows (in Suggested and in its group).
  const chosen = value && isEmoji ? bare(value) : null;
  const isCurrent = (cell: Cell) =>
    cell.kind === "icon"
      ? cell.icon.set === currentIcon?.set && cell.icon.name === currentIcon.name
      : cell.kind === "doodle"
        ? cell.doodle.id === current?.doodle.id
        : bare(cell.emoji) === chosen;
  const selected = [...cells.values()].filter(isCurrent).map((cell): Key => cell.id);

  const renderCell = (cell: Cell) => (
    <ListBoxItem id={cell.id} textValue={cell.name} aria-label={cell.name} className={cellClass}>
      {/* The name on hover too. */}
      <span title={cell.name} className="flex size-full items-center justify-center">
        {cell.kind === "icon" ? (
          <SetIcon set={cell.icon.set} name={cell.icon.name} color={color} size={22} />
        ) : cell.kind === "emoji" ? (
          <span className="text-[22px] leading-none">{cell.emoji}</span>
        ) : (
          <DoodleIcon doodle={cell.doodle} color={color} size={24} />
        )}
      </span>
    </ListBoxItem>
  );

  // Sections out of view are not rendered: their place comes from the layout.
  const jumpTo = (group: string) => {
    const top = layout.getLayoutInfo(`group:${group}`)?.rect.y;
    if (top !== undefined && list.current) list.current.scrollTop = top;
  };

  return (
    <Tabs
      selectedKey={tab}
      onSelectionChange={(key) => setTab(key as TabId)}
      className="flex w-[304px] flex-col gap-2"
      data-testid="icon-picker"
    >
      <div className="flex items-center justify-between gap-2">
        <TabList aria-label="Kind of icon" className="flex gap-0.5">
          <PickerTab id="icons">Icons</PickerTab>
          <PickerTab id="emoji">Emoji</PickerTab>
          <PickerTab id="doodles">Doodles</PickerTab>
        </TabList>
        {onRemove && (
          <Button size="xs" variant="ghost" onPress={onRemove}>
            Remove
          </Button>
        )}
      </div>
      <Autocomplete inputValue={query} onInputChange={setQuery}>
        <SearchField
          size="sm"
          aria-label="Search icons"
          placeholder="Search icons, emoji and doodles"
          autoFocus
        />
        <TabPanel id={tab} className="flex h-[324px] flex-col gap-1 outline-none">
          {tab !== "emoji" && !searching && (
            <RadioGroup
              aria-label="Colour"
              orientation="horizontal"
              value={color}
              onChange={(next) => {
                const name = next as DoodleColor;
                setColor(name);
                if (current && current.color !== name)
                  onRecolor?.(doodleIcon(current.doodle.id, name));
                if (currentIcon && currentIcon.color !== name)
                  onRecolor?.(setIcon(currentIcon.set, currentIcon.name, name));
              }}
              className="flex h-7 shrink-0 items-center gap-2 px-2"
            >
              {COLOR_NAMES.map((name) => (
                <Radio
                  key={name}
                  value={name}
                  aria-label={`Colour ${name}`}
                  className={`size-5 rounded-full bg-current outline-offset-2 selected:outline-2 selected:outline-gray-800 data-focus-visible:outline-2 data-focus-visible:outline-blue-600 ${DOODLE_COLORS[name]}`}
                />
              ))}
            </RadioGroup>
          )}
          <Virtualizer layout={layout} layoutOptions={GRID}>
            <ListBox
              ref={list}
              aria-label={
                searching
                  ? "Icons, emoji and doodles"
                  : { icons: "Icons", emoji: "Emoji", doodles: "Doodles" }[tab]
              }
              layout="grid"
              selectionMode="single"
              selectedKeys={selected}
              // Picking the icon it already is deselects it in the list: still a pick (the host closes).
              onSelectionChange={(keys) => {
                if (keys === "all") return;
                const [key] = keys;
                const cell =
                  key === undefined ? cells.get(String(selected[0])) : cells.get(String(key));
                if (cell) onPick(iconOf(cell));
              }}
              items={sections}
              // React Aria caches each rendered item by its object, and the cells do not change
              // with the colour: without these the grid keeps the colour it opened with.
              dependencies={[color]}
              renderEmptyState={() => (
                <p className="px-1 py-6 text-center text-sm text-gray-500">
                  {!searching && tab === "icons" && !index
                    ? "Loading icons…"
                    : !searching && tab === "emoji" && !groups
                      ? "Loading emoji…"
                      : "No icon, emoji or doodle matches."}
                </p>
              )}
              className={listClass}
            >
              {(section) =>
                section.title === null ? (
                  <ListBoxSection id={section.id} aria-label="Doodles">
                    <Collection items={section.cells} dependencies={[color]}>
                      {renderCell}
                    </Collection>
                  </ListBoxSection>
                ) : (
                  <ListBoxSection id={section.id}>
                    <Header className={titleClass}>{section.title}</Header>
                    <Collection items={section.cells} dependencies={[color]}>
                      {renderCell}
                    </Collection>
                  </ListBoxSection>
                )
              }
            </ListBox>
          </Virtualizer>
          {tab === "emoji" && !searching && groups && (
            <div className="-mx-2 -mb-2 flex shrink-0 justify-between border-t border-gray-950/8 px-2 py-1">
              {groups.map((group) => (
                <Button
                  key={group.name}
                  size="icon-sm"
                  variant="ghost"
                  aria-label={group.name}
                  onPress={() => jumpTo(group.name)}
                  className="text-[15px] leading-none opacity-60 grayscale hover:opacity-100 hover:grayscale-0"
                >
                  {GROUP_MARKS[group.name] ?? group.emojis[0]?.emoji}
                </Button>
              ))}
            </div>
          )}
        </TabPanel>
      </Autocomplete>
    </Tabs>
  );
}
