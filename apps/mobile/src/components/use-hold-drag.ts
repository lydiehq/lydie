import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Animated } from "react-native";
import type { GestureResponderEvent } from "react-native";

import { touchIs } from "@/core/hold-drag";

export const TICK_MS = 16;

export type Point = { x: number; y: number };

// Points are the window's.
type Options<T> = {
  enabled: boolean;
  // A finger is down: time to measure, before it may drag.
  onTouch: () => void;
  // What is under the finger, and its top left corner; null for nothing to take.
  take: (at: Point) => { held: T; corner: Point } | null;
  // Where it would land now: the same object while that is the same.
  over: (at: Point, held: T) => T;
  // Each tick, also under a still finger: scrolls near an edge, and says whether things moved.
  pull: (at: Point) => boolean;
  // Where the view begins that what is lifted is drawn in.
  frame: () => Point;
  onDrop: (held: T) => void;
};

type Touch = {
  kind: "none" | "waiting" | "scroll" | "drag";
  start: Point;
  at: number;
  now: Point;
  // From the thing's corner to the finger.
  grab: Point;
};

const ORIGIN: Point = { x: 0, y: 0 };
const NO_TOUCH: Touch = { kind: "none", start: ORIGIN, at: 0, now: ORIGIN, grab: ORIGIN };

// Holding and moving, over what scrolls. The view with these handlers asks for the touch itself (as
// `SwipeRow`): while it has it, no scroll view in or around it scrolls by the finger.
export function useHoldDrag<T extends object>(options: Options<T>) {
  const [drag, setDrag] = useState<T | null>(null);
  const [position] = useState(() => new Animated.ValueXY());
  const held = useRef<T | null>(null);
  const touch = useRef(NO_TOUCH);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  useEffect(() => () => clearInterval(timer.current), []);

  const set = (next: T | null) => {
    held.current = next;
    setDrag(next);
  };
  const follow = () => {
    const { now, grab } = touch.current;
    const frame = latest.current.frame();
    position.setValue({ x: now.x - frame.x - grab.x, y: now.y - frame.y - grab.y });
    if (!held.current) return;
    const next = latest.current.over(now, held.current);
    if (next !== held.current) set(next);
  };
  const end = () => {
    clearInterval(timer.current);
    touch.current = NO_TOUCH;
    const last = held.current;
    set(null);
    return last;
  };

  const handlers = {
    onStartShouldSetResponderCapture({ nativeEvent }: GestureResponderEvent) {
      const { pageX, pageY, timestamp, touches } = nativeEvent;
      const kind = options.enabled && touches.length === 1 ? "waiting" : "scroll";
      touch.current = { ...NO_TOUCH, kind, start: { x: pageX, y: pageY }, at: timestamp };
      if (kind === "waiting") latest.current.onTouch();
      // Only the start is noted: the press is for what is under it.
      return false;
    },
    onMoveShouldSetResponderCapture({ nativeEvent }: GestureResponderEvent) {
      const { pageX, pageY, timestamp, touches } = nativeEvent;
      const { kind, start, at } = touch.current;
      if (kind !== "waiting") return false;
      const is =
        touches.length > 1 ? "scroll" : touchIs(timestamp - at, pageX - start.x, pageY - start.y);
      touch.current.kind = is;
      if (is !== "drag") return false;
      const taken = latest.current.take(start);
      if (!taken) {
        touch.current.kind = "scroll";
        return false;
      }
      touch.current.now = { x: pageX, y: pageY };
      touch.current.grab = { x: start.x - taken.corner.x, y: start.y - taken.corner.y };
      set(taken.held);
      return true;
    },
    onResponderGrant() {
      void Haptics.selectionAsync();
      follow();
      clearInterval(timer.current);
      timer.current = setInterval(() => {
        if (latest.current.pull(touch.current.now)) follow();
      }, TICK_MS);
      // Nothing native has the touch as well.
      return true;
    },
    onResponderMove({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) {
      touch.current.now = { x: pageX, y: pageY };
      follow();
    },
    onResponderRelease() {
      const last = end();
      if (last) latest.current.onDrop(last);
    },
    onResponderTerminate: () => void end(),
    onResponderTerminationRequest: () => false,
  };
  return { drag, position, handlers };
}
