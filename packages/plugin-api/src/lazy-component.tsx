import { useLayoutEffect, useSyncExternalStore } from "react";
import type { ComponentType, ReactNode } from "react";

import { useApp } from "./react.tsx";

type Chunk<P> =
  | { kind: "idle" }
  | { kind: "loading"; pending: Promise<void> }
  | { kind: "ready"; Component: ComponentType<P> }
  | { kind: "failed"; error: unknown };

// A component whose code is a chunk of its own: `fallback` until it is in. Not `React.lazy`: a
// Suspense boundary keeps its fallback up for some 300 ms once shown, also when the chunk arrives
// a frame later, and a window that is starting cannot tell that something is still coming
// (`AppApi.loading`). A chunk that fails to load throws where it is rendered; the next mount
// tries again.
export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback?: (props: P) => ReactNode,
): ComponentType<P> & { preload(): Promise<void> } {
  let chunk: Chunk<P> = { kind: "idle" };
  const listeners = new Set<() => void>();
  const set = (next: Chunk<P>) => {
    chunk = next;
    for (const listener of [...listeners]) listener();
  };
  const preload = (): Promise<void> => {
    if (chunk.kind === "loading") return chunk.pending;
    if (chunk.kind === "ready") return Promise.resolve();
    const pending = load().then(
      (Component) => set({ kind: "ready", Component }),
      (error: unknown) => set({ kind: "failed", error }),
    );
    set({ kind: "loading", pending });
    return pending;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && chunk.kind === "failed") chunk = { kind: "idle" };
    };
  };
  const snapshot = () => chunk;

  function Lazy(props: P) {
    const app = useApp();
    const now = useSyncExternalStore(subscribe, snapshot, snapshot);
    useLayoutEffect(() => {
      if (chunk.kind === "idle" || chunk.kind === "loading") app.loading(preload());
    }, [app]);
    if (now.kind === "failed") throw now.error;
    if (now.kind !== "ready") return fallback ? fallback(props) : null;
    return <now.Component {...props} />;
  }
  return Object.assign(Lazy, { preload });
}
