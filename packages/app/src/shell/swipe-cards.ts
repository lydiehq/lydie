// A swipe as Safari shows it: going back, the page follows the fingers to the right, one to one,
// and the page before it lies still underneath; going forward, the next page comes in from the
// right over this one. Pages are flat and stay inside the tab's card, which does not change. The
// page underneath is not dimmed: the active tab is cut from the card and runs on into whichever
// page is under it, and a darker page there would leave the tab standing apart. Lifting past the distance (or after a flick) carries the page the rest of the way;
// otherwise it goes back. Once lifting would navigate, the tab's label rolls over to the page it
// would go to and the trackpad ticks. The other page is the one the tab keeps mounted (TabSlot in
// LayoutView.tsx), so nothing is swapped when the tab navigates; while it is not mounted yet, a
// blank page stands in and fades out over the real one. With nothing that way, the page gives a
// little and springs back. Everything is written to the DOM once per frame, from one loop.
import { rubberBand, springConstants, stepSpring } from "@lydie/ui";

import type { SwipeDirection } from "./swipe.ts";

export type SwipeStage = {
  // The focused group's card and the page it shows.
  card: HTMLElement;
  view: HTMLElement;
  // The page that way in the tab's history, when the tab has it mounted.
  other: HTMLElement | null;
  // The tab's label, and what it said for the page that way.
  label: HTMLElement | null;
  otherLabel: HTMLElement | null;
};

export type SwipeCardsOptions = {
  stage(direction: SwipeDirection): SwipeStage | null;
  navigate(direction: SwipeDirection): void;
  // Calls `listener` once the tab is on another page than now.
  arrived(listener: () => void): () => void;
  // Lifting the fingers now would navigate.
  armed?(): void;
};

type Layers = {
  direction: SwipeDirection;
  width: number;
  view: HTMLElement;
  // The page that way: the tab's own (`kept`) or a blank one standing in. None at the end of the
  // tab's history, where the page only gives.
  other: { element: HTMLElement; kept: boolean } | null;
  // The shadow beside the moving page's bare edge.
  shadow: HTMLElement;
  // The tab's label and the one it rolls over to.
  labels: { from: HTMLElement; to: HTMLElement } | null;
};

type Spring = { x: number; v: number };

type State =
  | { kind: "idle" }
  | { kind: "dragging"; layers: Layers }
  // `spring.x` is the travel still to go to `target`.
  | { kind: "settling"; layers: Layers; target: number; spring: Spring }
  // Navigated; `frames` counts the ones painted since the tab changed page.
  | {
      kind: "arriving";
      layers: Layers;
      spring: Spring;
      since: number;
      frames: number | null;
      off: () => void;
    }
  | { kind: "revealing"; layers: Layers; since: number };

// How far the top page is from the edge it leaves when its shadow is whole.
const EDGE_DISTANCE = 32;
const RADIUS = 12;
const ARMED_SECONDS = 0.07;
const LABEL_SHIFT = 10;
// The most a page gives with nothing that way.
const GIVE = 90;
const LAND = springConstants(0.34, 0);
const RETURN = springConstants(0.32, 0);
// The most speed (px/s) a page takes from the fingers when they lift.
const MAX_VELOCITY = 2400;
// The tab navigates once its page has this little of the width left to go, and the page lands
// as the one shown: a spring's last pixels take as long as its first half.
const NAVIGATE_AT = 0.03;
const VELOCITY_WINDOW_MS = 80;
const ARRIVE_FRAMES = 2;
const ARRIVE_TIMEOUT_MS = 500;
const REVEAL_MS = 160;
const PAGE_STYLES = [
  "transform",
  "opacity",
  "zIndex",
  "background",
  "borderRadius",
  "boxShadow",
  "willChange",
  "pointerEvents",
] as const;
const SWIPING = "data-swiping";

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
// The shadow a page casts from its bare edge is a strip of its own beside that edge, not a
// box-shadow: a box-shadow soft enough to read as depth has to be pulled in (a negative spread),
// which also pulls it short of the page's top and bottom. It is wide and faint, falling off the
// way a soft penumbra does, and reaches in under the page's rounded corners; a hairline on the
// page itself keeps the edge crisp.
const SHADOW_WIDTH = 120;
const SHADOW = 0.1;
const HAIRLINE = 0.07;
const shadowImage = (side: -1 | 1) => {
  const stops = [
    [0, 1],
    [6, 0.82],
    [14, 0.6],
    [26, 0.38],
    [40, 0.21],
    [56, 0.1],
    [74, 0.035],
    [100, 0],
  ] as const;
  const fade = stops
    .map(([at, part]) => `rgb(0 0 0 / ${SHADOW * part}) ${RADIUS + (SHADOW_WIDTH * at) / 100}px`)
    .join(", ");
  return `linear-gradient(to ${side < 0 ? "left" : "right"}, ${fade})`;
};
// The corners of that edge.
const corners = (side: -1 | 1, amount: number) => {
  const r = `${RADIUS * amount}px`;
  return side < 0 ? `${r} 0 0 ${r}` : `0 ${r} ${r} 0`;
};

export function createSwipeCards(options: SwipeCardsOptions) {
  let state: State = { kind: "idle" };
  let travel = 0;
  // Lifting would navigate, and how far the tab's label has rolled over for it (0 to 1).
  let lifting = false;
  let armed = 0;
  let samples: { time: number; travel: number }[] = [];
  let raf = 0;
  let last: number | null = null;

  const release = (page: HTMLElement) => {
    for (const name of PAGE_STYLES) page.style[name] = "";
    page.removeAttribute(SWIPING);
  };

  const clear = () => {
    if (state.kind === "idle") return;
    if (state.kind === "arriving") state.off();
    const { view, other, shadow, labels } = state.layers;
    shadow.remove();
    release(view);
    if (other?.kept) release(other.element);
    else other?.element.remove();
    if (labels) {
      labels.to.remove();
      labels.from.style.opacity = "";
      labels.from.style.transform = "";
    }
    cancelAnimationFrame(raf);
    raf = 0;
    last = null;
    state = { kind: "idle" };
  };

  // `x`: where the bare edge is, from the card's left; `side`: which of the page's edges it is.
  const cast = (shadow: HTMLElement, side: -1 | 1, x: number, amount: number) => {
    shadow.style.transform = `translate3d(${side < 0 ? x - SHADOW_WIDTH : x}px, 0, 0)`;
    shadow.style.opacity = String(amount);
  };

  const paint = ({ direction, width, view, other, shadow, labels }: Layers) => {
    const back = direction === "back";
    if (!other) {
      const x = (back ? 1 : -1) * rubberBand(travel, GIVE);
      view.style.transform = `translate3d(${x}px, 0, 0)`;
      const bare = smooth(clamp(Math.abs(x) / EDGE_DISTANCE, 0, 1));
      cast(shadow, back ? -1 : 1, back ? x : width + x, bare);
      view.style.boxShadow = `${back ? -1 : 1}px 0 0 rgb(0 0 0 / ${HAIRLINE * bare})`;
      view.style.borderRadius = corners(back ? -1 : 1, bare);
      return;
    }
    const t = clamp(travel, 0, width);
    const top = back ? view : other.element;
    // The top page's distance from where it covers the one underneath.
    const x = back ? t : width - t;
    top.style.transform = `translate3d(${x}px, 0, 0)`;
    const bare = smooth(clamp(Math.min(x, width - x) / EDGE_DISTANCE, 0, 1));
    cast(shadow, -1, x, bare);
    top.style.boxShadow = `-1px 0 0 rgb(0 0 0 / ${HAIRLINE * bare})`;
    top.style.borderRadius = corners(-1, bare);
    if (labels) {
      // The labels move the way the pages do.
      const way = back ? 1 : -1;
      const a = smooth(clamp(armed, 0, 1));
      // In the tab only while it shows: a swipe that never gets that far leaves the tab alone.
      if (a > 0.001 && !labels.to.isConnected) labels.from.after(labels.to);
      else if (a <= 0.001 && labels.to.isConnected) labels.to.remove();
      labels.from.style.opacity = String(1 - a);
      labels.from.style.transform = `translateX(${way * LABEL_SHIFT * a}px)`;
      labels.to.style.opacity = String(a);
      labels.to.style.transform = `translateX(${-way * LABEL_SHIFT * (1 - a)}px)`;
    }
  };

  const velocity = (now: number) => {
    const recent = samples.filter((s) => s.time >= now - VELOCITY_WINDOW_MS);
    const first = recent[0];
    const latest = recent.at(-1);
    if (!first || !latest || latest.time <= first.time) return 0;
    return ((latest.travel - first.travel) / (latest.time - first.time)) * 1000;
  };

  const settle = (target: number) => {
    if (state.kind !== "dragging") return;
    lifting = target > 0;
    state = {
      kind: "settling",
      layers: state.layers,
      target,
      spring: {
        x: travel - target,
        v: clamp(velocity(performance.now()), -MAX_VELOCITY, MAX_VELOCITY),
      },
    };
  };

  // The blank page that stood in fades out over the real one.
  const reveal = (layers: Layers, blank: HTMLElement, now: number) => {
    release(layers.view);
    layers.shadow.remove();
    Object.assign(blank.style, { transform: "", boxShadow: "", borderRadius: "", zIndex: "5" });
    state = { kind: "revealing", layers, since: now };
  };

  const tick = (now: number) => {
    raf = 0;
    if (state.kind === "idle") return;
    // Long gaps (a hidden window) are clamped so the spring does not jump.
    const dt = last === null ? 1 / 60 : Math.min(0.064, (now - last) / 1000);
    last = now;
    const { layers } = state;
    armed += ((lifting ? 1 : 0) - armed) * (1 - Math.exp(-dt / ARMED_SECONDS));

    if (state.kind === "settling") {
      const landing = state.target > 0;
      const spring = stepSpring(state.spring, landing ? LAND : RETURN, dt);
      state.spring = spring;
      travel = state.target + spring.x;
      const still = Math.abs(spring.x) < 0.5 && Math.abs(spring.v) < 20;
      if (!landing && still && armed < 0.02) return clear();
      if (landing && Math.abs(spring.x) < NAVIGATE_AT * layers.width) {
        const arriving: Extract<State, { kind: "arriving" }> = {
          kind: "arriving",
          layers,
          spring,
          since: now,
          frames: null,
          off: options.arrived(() => {
            if (arriving.frames === null) arriving.frames = 0;
          }),
        };
        state = arriving;
        options.navigate(layers.direction);
      }
    } else if (state.kind === "arriving") {
      state.spring = stepSpring(state.spring, LAND, dt);
      const landed = Math.abs(state.spring.x) < 0.5;
      travel = layers.width + (landed ? 0 : state.spring.x);
      if (state.frames !== null) state.frames++;
      // The page has rendered and painted, or never came (the navigation was refused).
      const arrived = (state.frames ?? 0) > ARRIVE_FRAMES || now - state.since > ARRIVE_TIMEOUT_MS;
      if (landed && arrived && armed > 0.9) {
        if (!layers.other || layers.other.kept) return clear();
        state.off();
        reveal(layers, layers.other.element, now);
      }
    } else if (state.kind === "revealing") {
      const left = 1 - (now - state.since) / REVEAL_MS;
      if (left <= 0 || !layers.other) return clear();
      layers.other.element.style.opacity = String(smooth(left));
    }

    if (state.kind !== "revealing") paint(layers);
    raf = requestAnimationFrame(tick);
  };

  return {
    // Whether the swipe can be shown this way; otherwise the caller shows it another way.
    // `end`: there is nothing that way, and the page only gives.
    begin(direction: SwipeDirection, end = false): boolean {
      // A swipe that starts while the last one lands finishes it at once.
      if (state.kind === "settling" && state.target > 0) options.navigate(state.layers.direction);
      clear();
      const stage = options.stage(direction);
      const width = stage?.card.clientWidth ?? 0;
      if (!stage || width === 0) return false;
      const { card, view } = stage;
      const back = direction === "back";
      const shadow = document.createElement("div");
      shadow.setAttribute("aria-hidden", "true");
      const side = end && !back ? 1 : -1;
      Object.assign(shadow.style, {
        position: "absolute",
        top: "0",
        bottom: "0",
        left: "0",
        // Under the moving page, which covers the part that reaches in beneath its corners.
        zIndex: "1",
        width: `${SHADOW_WIDTH + RADIUS}px`,
        marginLeft: side < 0 ? "0" : `${-RADIUS}px`,
        backgroundImage: shadowImage(side),
        opacity: "0",
        pointerEvents: "none",
        willChange: "transform, opacity",
      });
      card.append(shadow);
      let other: Layers["other"] = null;
      if (!end) {
        other = stage.other
          ? { element: stage.other, kept: true }
          : { element: document.createElement("div"), kept: false };
        if (!other.kept) {
          other.element.className = view.className;
          other.element.setAttribute("aria-hidden", "true");
          card.append(other.element);
        }
        other.element.setAttribute(SWIPING, "");
        Object.assign(other.element.style, {
          zIndex: back ? "0" : "2",
          opacity: "1",
          background: "var(--color-surface)",
          willChange: "transform",
          pointerEvents: "none",
        });
      }
      view.setAttribute(SWIPING, "");
      Object.assign(view.style, {
        zIndex: back ? "2" : "0",
        background: "var(--color-surface)",
        willChange: "transform",
      });
      let labels: Layers["labels"] = null;
      if (!end && stage.label && stage.otherLabel) {
        const from = stage.label;
        const to = stage.otherLabel;
        // Over the tab's own label, which keeps its place in the tab's layout.
        Object.assign(to.style, {
          position: "absolute",
          left: `${from.offsetLeft}px`,
          top: `${from.offsetTop}px`,
          width: `${from.offsetWidth}px`,
          height: `${from.offsetHeight}px`,
          pointerEvents: "none",
        });
        labels = { from, to };
      }
      travel = 0;
      armed = 0;
      lifting = false;
      samples = [];
      state = { kind: "dragging", layers: { direction, width, view, other, shadow, labels } };
      paint(state.layers);
      raf = requestAnimationFrame(tick);
      return true;
    },
    // `past`: lifting now would navigate.
    drag(to: number, past: boolean) {
      if (state.kind !== "dragging") return;
      travel = to;
      samples.push({ time: performance.now(), travel });
      if (samples.length > 32) samples.shift();
      const now = past && state.layers.other !== null;
      if (now && !lifting) options.armed?.();
      lifting = now;
    },
    commit() {
      if (state.kind === "dragging" && state.layers.other) settle(state.layers.width);
      else settle(0);
    },
    cancel() {
      settle(0);
    },
    dispose: clear,
  };
}
