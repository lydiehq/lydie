import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";

import type { SuggestionRender } from "../extensions/slash-commands";

// `loading`: the items for `query` are being fetched; `items` are the last ones that arrived, kept
// on screen meanwhile. `pick`: Enter was pressed while loading, so the first result is taken when
// the items arrive.
export type SuggestionState<T> =
  | { kind: "closed" }
  | {
      kind: "open";
      phase: "loading" | "ready";
      items: T[];
      query: string;
      selectedIndex: number;
      clientRect: (() => DOMRect | null) | null;
      command: (item: T) => void;
      pick: boolean;
    };

// What a host's menu renderer receives. It only draws; keys and positioning are handled here.
export type SuggestionMenuProps<T> = {
  items: T[];
  query: string;
  loading: boolean;
  selectedIndex: number;
  onSelect: (index: number) => void;
  onHighlight: (index: number) => void;
};

type Props<T> = Pick<
  SuggestionProps<T, T>,
  "items" | "query" | "clientRect" | "command" | "loading"
>;

type Event<T> =
  | { type: "start"; props: Props<T> }
  | { type: "update"; props: Props<T> }
  | { type: "highlight"; index: number }
  | { type: "pick" }
  | { type: "exit" };

const CLOSED = { kind: "closed" } as const;

export function transition<T>(state: SuggestionState<T>, event: Event<T>): SuggestionState<T> {
  switch (event.type) {
    case "start":
    case "update": {
      const { props } = event;
      const loading = props.loading === true;
      const previous = state.kind === "open" && event.type === "update" ? state : null;
      const items = loading && previous ? previous.items : props.items;
      const sameQuery = previous?.query === props.query;
      return {
        kind: "open",
        phase: loading ? "loading" : "ready",
        items,
        query: props.query,
        selectedIndex:
          previous && sameQuery
            ? Math.min(previous.selectedIndex, Math.max(items.length - 1, 0))
            : 0,
        clientRect: props.clientRect ?? null,
        command: (item) => props.command(item),
        pick: loading && previous !== null && previous.pick,
      };
    }
    case "highlight":
      if (state.kind !== "open" || event.index === state.selectedIndex) return state;
      if (event.index < 0 || event.index >= state.items.length) return state;
      return { ...state, selectedIndex: event.index };
    case "pick":
      if (state.kind !== "open" || state.phase !== "loading" || state.pick) return state;
      return { ...state, pick: true };
    case "exit":
      return state.kind === "closed" ? state : CLOSED;
  }
}

// Bridges TipTap's suggestion callbacks to React (via useSyncExternalStore) instead of v1's
// ReactRenderer + tippy.js popups.
export function createSuggestionStore<T>() {
  let state: SuggestionState<T> = CLOSED;
  const listeners = new Set<() => void>();

  function dispatch(event: Event<T>) {
    const before = state;
    const next = transition(state, event);
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
    // Enter pressed while the results were on their way takes the first of them.
    if (
      before.kind === "open" &&
      before.pick &&
      next.kind === "open" &&
      next.phase === "ready" &&
      next.items[0] !== undefined
    )
      next.command(next.items[0]);
  }

  function select(index: number) {
    if (state.kind !== "open" || state.phase === "loading") return;
    const item = state.items[index];
    if (item !== undefined) state.command(item);
  }

  function highlight(index: number) {
    dispatch({ type: "highlight", index });
  }

  function onKeyDown({ event }: SuggestionKeyDownProps) {
    // TipTap closes the menu on Escape itself (onExit).
    if (state.kind !== "open" || event.key === "Escape") return false;
    const count = state.items.length;
    if (event.key === "Enter" || event.key === "Tab") {
      if (state.phase === "loading") {
        dispatch({ type: "pick" });
        return true;
      }
      if (count === 0) return false;
      select(state.selectedIndex);
      return true;
    }
    if (count === 0) return false;
    if (event.key === "ArrowDown") {
      highlight((state.selectedIndex + 1) % count);
      return true;
    }
    if (event.key === "ArrowUp") {
      highlight((state.selectedIndex + count - 1) % count);
      return true;
    }
    return false;
  }

  const render: SuggestionRender<T> = () => ({
    onStart: (props) => dispatch({ type: "start", props }),
    onUpdate: (props) => dispatch({ type: "update", props }),
    onKeyDown,
    onExit: () => dispatch({ type: "exit" }),
  });

  return {
    render,
    select,
    highlight,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type SuggestionStore<T> = ReturnType<typeof createSuggestionStore<T>>;
