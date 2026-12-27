import type { ViewRow } from "@lydie/contract";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Animated } from "react-native";
import type { GestureResponderEvent, View } from "react-native";

import { cardAt, dropPlace, edgePull, touchIs } from "@/core/collection-drag";
import type { BoardColumn, DropPlace } from "@/core/collection-drag";

const EDGE_X = 44;
const EDGE_Y = 110;
const TICK_MS = 16;
// Points a tick at the very edge.
const SPEED = 12;
// How long a card is held at a side before the next column comes, and between two.
const TURN_MS = 550;

export type Drag = {
  row: ViewRow;
  // The column it was taken from.
  from: BoardColumn["key"];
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
  columns: () => readonly BoardColumn[];
  // How far the columns are scrolled sideways.
  left: () => number;
  // One column on, or back.
  turn: (by: number) => void;
  // Down the page, by so many points.
  scroll: (by: number) => void;
  onDrop: (drag: Drag) => void;
};

type Box = { x: number; y: number; width: number; height: number };
type Touch = {
  kind: "none" | "waiting" | "scroll" | "drag";
  startX: number;
  startY: number;
  at: number;
  x: number;
  y: number;
  // From the card's corner to the finger.
  grabX: number;
  grabY: number;
  held: number;
  left: number;
};

const NO_BOX: Box = { x: 0, y: 0, width: 0, height: 0 };
const NO_TOUCH: Touch = {
  kind: "none",
  startX: 0,
  startY: 0,
  at: 0,
  x: 0,
  y: 0,
  grabX: 0,
  grabY: 0,
  held: 0,
  left: 0,
};

const samePlace = (a: DropPlace, b: DropPlace) =>
  a.index === b.index && a.at === b.at && a.line === b.line;

// The view around the board asks for the touch itself (as `SwipeRow`): while it has it, neither of the
// scroll views in it scrolls by the finger.
export function useCardDrag(options: Options) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [position] = useState(() => new Animated.ValueXY());
  const now = useRef<Drag | null>(null);
  const touch = useRef(NO_TOUCH);
  const frame = useRef(NO_BOX);
  const board = useRef(NO_BOX);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  useEffect(() => () => clearInterval(timer.current), []);

  const measure = () => {
    const into = (box: RefObject<Box>) => (x: number, y: number, width: number, height: number) => {
      box.current = { x, y, width, height };
    };
    latest.current.frame.current?.measureInWindow(into(frame));
    latest.current.board.current?.measureInWindow(into(board));
  };
  const inBoard = (pageX: number, pageY: number) => ({
    x: pageX - board.current.x + latest.current.left() - latest.current.side,
    y: pageY - board.current.y,
  });
  const set = (next: Drag | null) => {
    now.current = next;
    setDrag(next);
  };
  const follow = () => {
    const { x, y, grabX, grabY } = touch.current;
    position.setValue({ x: x - frame.current.x - grabX, y: y - frame.current.y - grabY });
    const held = now.current;
    if (!held) return;
    const { columns, step, gap } = latest.current;
    const place = dropPlace(columns(), step, gap, { ...inBoard(x, y), id: held.row.id });
    if (place && !samePlace(place, held.place)) set({ ...held, place });
  };
  const pull = () => {
    const { x, y } = touch.current;
    const { x: frameX, y: frameY, width, height } = frame.current;
    const down = edgePull(y - frameY, height, EDGE_Y);
    if (down !== 0) latest.current.scroll(down * SPEED);
    const aside = Math.sign(edgePull(x - frameX, width, EDGE_X));
    touch.current.held = aside === 0 ? 0 : touch.current.held + TICK_MS;
    if (touch.current.held >= TURN_MS) {
      touch.current.held = 0;
      latest.current.turn(aside);
    }
    // The board moves under a finger that is still.
    const left = latest.current.left();
    if (down !== 0) measure();
    if (down !== 0 || left !== touch.current.left) follow();
    touch.current.left = left;
  };
  const end = () => {
    clearInterval(timer.current);
    touch.current = NO_TOUCH;
    const held = now.current;
    set(null);
    return held;
  };

  const handlers = {
    onStartShouldSetResponderCapture({ nativeEvent }: GestureResponderEvent) {
      const { pageX, pageY, timestamp, touches } = nativeEvent;
      const kind = options.enabled && touches.length === 1 ? "waiting" : "scroll";
      touch.current = { ...NO_TOUCH, kind, startX: pageX, startY: pageY, at: timestamp };
      if (kind === "waiting") measure();
      // Only the start is noted: the press is the card's.
      return false;
    },
    onMoveShouldSetResponderCapture({ nativeEvent }: GestureResponderEvent) {
      const { pageX, pageY, timestamp, touches } = nativeEvent;
      const { kind, startX, startY, at } = touch.current;
      if (kind !== "waiting") return false;
      const is =
        touches.length > 1 ? "scroll" : touchIs(timestamp - at, pageX - startX, pageY - startY);
      touch.current.kind = is;
      if (is !== "drag") return false;
      const start = inBoard(startX, startY);
      const found = cardAt(latest.current.columns(), latest.current.step, start.x, start.y);
      if (!found) {
        touch.current.kind = "scroll";
        return false;
      }
      const { index, key, card } = found;
      Object.assign(touch.current, {
        x: pageX,
        y: pageY,
        grabX: start.x - index * latest.current.step,
        grabY: start.y - card.y,
      });
      const { columns, step, gap } = latest.current;
      const place = dropPlace(columns(), step, gap, { ...start, id: card.row.id });
      if (!place) return false;
      set({ row: card.row, from: key, place });
      return true;
    },
    onResponderGrant() {
      void Haptics.selectionAsync();
      follow();
      clearInterval(timer.current);
      timer.current = setInterval(pull, TICK_MS);
      // Nothing native has the touch as well.
      return true;
    },
    onResponderMove({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) {
      Object.assign(touch.current, { x: pageX, y: pageY });
      follow();
    },
    onResponderRelease() {
      const held = end();
      if (held) latest.current.onDrop(held);
    },
    onResponderTerminate: () => void end(),
    onResponderTerminationRequest: () => false,
  };
  return { drag, position, handlers };
}
