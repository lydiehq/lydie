import { afterEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";

import { useAsyncAction, useInlineEdit } from "./state";

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useAsyncAction", () => {
  test("refuses a second run in the same tick while the first is pending", async () => {
    const gate = deferred<string>();
    const fn = mock((_: number) => gate.promise);
    const { result } = renderHook(() => useAsyncAction(fn));

    let first!: Promise<string | undefined>;
    let second!: Promise<string | undefined>;
    act(() => {
      first = result.current.run(1);
      second = result.current.run(2);
    });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);
    expect(await second).toBeUndefined();

    await act(async () => {
      gate.resolve("done");
      await first;
    });
    expect(await first).toBe("done");
    expect(result.current.pending).toBe(false);

    await act(() => result.current.run(3));
    expect(fn).toHaveBeenCalledTimes(2);
  });

  test("records a failure instead of throwing, and reset clears it", async () => {
    const error = new Error("nope");
    const { result } = renderHook(() => useAsyncAction(() => Promise.reject(error)));
    let value: unknown = "unset";
    await act(async () => {
      value = await result.current.run();
    });
    expect(value).toBeUndefined();
    expect(result.current.error).toBe(error);
    expect(result.current.pending).toBe(false);

    act(() => result.current.reset());
    expect(result.current.error).toBeUndefined();
  });

  test("a synchronous throw is recorded like a rejection", async () => {
    const error = new Error("sync");
    const { result } = renderHook(() =>
      useAsyncAction((): Promise<void> => {
        throw error;
      }),
    );
    await act(() => result.current.run());
    expect(result.current.error).toBe(error);
  });

  test("calls the latest fn", async () => {
    const { result, rerender } = renderHook(({ n }) => useAsyncAction(() => Promise.resolve(n)), {
      initialProps: { n: 1 },
    });
    rerender({ n: 2 });
    let value: number | undefined;
    await act(async () => {
      value = await result.current.run();
    });
    expect(value).toBe(2);
  });

  test("a run that ends after unmount still resolves and sets no state", async () => {
    const gate = deferred<string>();
    const errors = mock();
    const original = console.error;
    console.error = errors;
    const { result, unmount } = renderHook(() => useAsyncAction(() => gate.promise));
    let run!: Promise<string | undefined>;
    act(() => {
      run = result.current.run();
    });
    unmount();
    gate.resolve("late");
    expect(await run).toBe("late");
    console.error = original;
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("useInlineEdit", () => {
  function setup(value = "Old") {
    const commit = mock((_: string) => {});
    const hook = renderHook(({ value }) => useInlineEdit({ value, commit }), {
      initialProps: { value },
    });
    return { commit, ...hook };
  }

  test("Enter then blur commits once", async () => {
    const { result, commit } = setup();
    act(() => result.current.start());
    expect(result.current.editing).toBe(true);
    expect(result.current.draft).toBe("Old");
    act(() => result.current.setDraft("New"));
    expect(result.current.draft).toBe("New");

    await act(async () => {
      const enter = result.current.finish();
      const blur = result.current.finish();
      await Promise.all([enter, blur]);
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("New");
    expect(result.current.editing).toBe(false);
  });

  test("cancel then blur does not commit", async () => {
    const { result, commit } = setup();
    act(() => result.current.start());
    act(() => result.current.setDraft("New"));
    act(() => result.current.cancel());
    await act(() => result.current.finish());
    expect(commit).not.toHaveBeenCalled();
    expect(result.current.editing).toBe(false);
    expect(result.current.draft).toBe("Old");
  });

  test("an unchanged value is not committed", async () => {
    const { result, commit } = setup();
    act(() => result.current.start());
    await act(() => result.current.finish());
    expect(commit).not.toHaveBeenCalled();
  });

  test("start takes an initial draft", async () => {
    const { result, commit } = setup();
    act(() => result.current.start("Typed"));
    expect(result.current.draft).toBe("Typed");
    await act(() => result.current.finish());
    expect(commit).toHaveBeenCalledWith("Typed");
  });

  test("a blur as the field unmounts commits once", async () => {
    const { result, commit, unmount } = setup();
    act(() => result.current.start());
    act(() => result.current.setDraft("New"));
    const { finish } = result.current;
    unmount();
    await finish();
    await finish();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("New");
  });

  test("a failing commit closes the edit and rejects finish", async () => {
    const error = new Error("nope");
    const { result } = renderHook(() =>
      useInlineEdit({ value: "Old", commit: () => Promise.reject(error) }),
    );
    act(() => result.current.start());
    act(() => result.current.setDraft("New"));
    let caught: unknown;
    await act(() => result.current.finish().catch((e: unknown) => void (caught = e)));
    expect(caught).toBe(error);
    expect(result.current.editing).toBe(false);
  });

  test("setDraft outside an edit is ignored", () => {
    const { result } = setup();
    act(() => result.current.setDraft("New"));
    expect(result.current.editing).toBe(false);
    expect(result.current.draft).toBe("Old");
  });
});
