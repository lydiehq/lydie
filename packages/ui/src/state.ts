import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type AsyncAction<A extends unknown[], R> = {
  /** Resolves `undefined` without calling `fn` while a run is pending, and when `fn` fails. */
  run: (...args: A) => Promise<R | undefined>;
  pending: boolean;
  error: unknown;
  reset: () => void;
};

type ActionState = { pending: boolean; error: unknown };

const IDLE: ActionState = { pending: false, error: undefined };

function useMounted() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

export function useAsyncAction<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
): AsyncAction<A, R> {
  const latest = useLatest(fn);
  const mounted = useMounted();
  // A ref, not state: two calls in the same tick both see the state of the last render.
  const running = useRef(false);
  const [state, setState] = useState(IDLE);

  const run = useCallback(
    (...args: A): Promise<R | undefined> => {
      if (running.current) return Promise.resolve(undefined);
      running.current = true;
      setState({ pending: true, error: undefined });
      return new Promise<R>((resolve) => resolve(latest.current(...args))).then(
        (value) => {
          running.current = false;
          if (mounted.current) setState(IDLE);
          return value;
        },
        (error: unknown) => {
          running.current = false;
          if (mounted.current) setState({ pending: false, error });
          return undefined;
        },
      );
    },
    [latest, mounted],
  );

  const reset = useCallback(() => {
    if (mounted.current) setState((s) => (s.error === undefined ? s : { ...s, error: undefined }));
  }, [mounted]);

  return { run, pending: state.pending, error: state.error, reset };
}

export type InlineEdit<T> = {
  editing: boolean;
  /** The text being edited, or `value` when not editing. */
  draft: T;
  setDraft: (draft: T) => void;
  start: (initial?: T) => void;
  /** Ends the edit and commits the draft if it changed; returns `commit`'s promise. */
  finish: () => Promise<void>;
  cancel: () => void;
};

type EditState<T> = { kind: "idle" } | { kind: "editing"; draft: T };

export function useInlineEdit<T>({
  value,
  commit,
}: {
  value: T;
  commit: (next: T) => unknown;
}): InlineEdit<T> {
  const latestValue = useLatest(value);
  const latestCommit = useLatest(commit);
  const mounted = useMounted();
  // The open edit, so Enter then blur (or a blur as the field unmounts) finds it already closed.
  const session = useRef<{ draft: T } | null>(null);
  const [state, setState] = useState<EditState<T>>({ kind: "idle" });

  const start = useCallback(
    (initial?: T) => {
      const draft = initial === undefined ? latestValue.current : initial;
      session.current = { draft };
      if (mounted.current) setState({ kind: "editing", draft });
    },
    [latestValue, mounted],
  );

  const setDraft = useCallback(
    (draft: T) => {
      if (!session.current) return;
      session.current.draft = draft;
      if (mounted.current) setState({ kind: "editing", draft });
    },
    [mounted],
  );

  const close = useCallback(() => {
    const open = session.current;
    session.current = null;
    if (mounted.current) setState({ kind: "idle" });
    return open;
  }, [mounted]);

  const finish = useCallback((): Promise<void> => {
    const open = close();
    if (!open || Object.is(open.draft, latestValue.current)) return Promise.resolve();
    return new Promise<unknown>((resolve) => resolve(latestCommit.current(open.draft))).then(
      () => undefined,
    );
  }, [close, latestValue, latestCommit]);

  const cancel = useCallback(() => {
    close();
  }, [close]);

  return {
    editing: state.kind === "editing",
    draft: state.kind === "editing" ? state.draft : value,
    setDraft,
    start,
    finish,
    cancel,
  };
}
