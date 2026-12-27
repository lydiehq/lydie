import type { CollectionCard } from "@lydie/contract/screens";
import { useRef } from "react";
import type { RefObject } from "react";
import type { View } from "react-native";

import { TICK_MS, useHoldDrag } from "@/components/use-hold-drag";
import type { Point } from "@/components/use-hold-drag";
import { cardAt, dropPlace } from "@/core/collection-drag";
import type { BoardColumn, DropPlace } from "@/core/collection-drag";
import { edgePull } from "@/core/hold-drag";

const EDGE_X = 44;
const EDGE_Y = 110;
// Points a tick at the very edge.
const SPEED = 12;
// How long a card is held at a side before the next column comes, and between two.
const TURN_MS = 550;

type Column = BoardColumn<CollectionCard, string>;

export type Drag = {
  row: CollectionCard;
  // The column it was taken from.
  from: string;
  place: DropPlace;
};

type Options = {
  enabled: boolean;
  step: number;
  gap: number;
  // The board's own padding before the first column.
  side: number;
  // The screen's part the drag is in, and the columns in it, which scroll.
  frame: RefObject<View | null>;
  board: RefObject<View | null>;
  columns: () => readonly Column[];
  // How far the columns are scrolled sideways.
  left: () => number;
  // One column on, or back.
  turn: (by: number) => void;
  // Down the page, by so many points.
  scroll: (by: number) => void;
  onDrop: (drag: Drag) => void;
};

type Box = { x: number; y: number; width: number; height: number };
const NO_BOX: Box = { x: 0, y: 0, width: 0, height: 0 };
const samePlace = (a: DropPlace, b: DropPlace) =>
  a.index === b.index && a.at === b.at && a.line === b.line;

export function useCardDrag(options: Options) {
  const { step, gap, side, columns, left } = options;
  const frame = useRef(NO_BOX);
  const board = useRef(NO_BOX);
  const pulled = useRef({ aside: 0, left: 0 });

  const measure = () => {
    const into = (box: RefObject<Box>) => (x: number, y: number, width: number, height: number) => {
      box.current = { x, y, width, height };
    };
    options.frame.current?.measureInWindow(into(frame));
    options.board.current?.measureInWindow(into(board));
  };
  const inBoard = (at: Point) => ({
    x: at.x - board.current.x + left() - side,
    y: at.y - board.current.y,
  });

  return useHoldDrag<Drag>({
    enabled: options.enabled,
    onTouch() {
      pulled.current = { aside: 0, left: 0 };
      measure();
    },
    take(at) {
      const start = inBoard(at);
      const found = cardAt(columns(), step, start.x, start.y);
      if (!found) return null;
      const { index, key, card } = found;
      const place = dropPlace(columns(), step, gap, { ...start, id: card.row.id });
      if (!place) return null;
      const corner = { x: at.x - (start.x - index * step), y: at.y - (start.y - card.y) };
      return { held: { row: card.row, from: key, place }, corner };
    },
    over(at, held) {
      const place = dropPlace(columns(), step, gap, { ...inBoard(at), id: held.row.id });
      return place && !samePlace(place, held.place) ? { ...held, place } : held;
    },
    pull({ x, y }) {
      const { x: frameX, y: frameY, width, height } = frame.current;
      const down = edgePull(y - frameY, height, EDGE_Y);
      if (down !== 0) options.scroll(down * SPEED);
      const aside = Math.sign(edgePull(x - frameX, width, EDGE_X));
      const now = pulled.current;
      now.aside = aside === 0 ? 0 : now.aside + TICK_MS;
      if (now.aside >= TURN_MS) {
        now.aside = 0;
        options.turn(aside);
      }
      if (down !== 0) measure();
      const moved = down !== 0 || left() !== now.left;
      now.left = left();
      return moved;
    },
    frame: () => frame.current,
    onDrop: options.onDrop,
  });
}
