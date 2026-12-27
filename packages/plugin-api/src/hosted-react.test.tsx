import { afterEach, describe, expect, test } from "bun:test";

import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

import { useHostedQuery } from "./hosted-react.tsx";
import { HostProvider } from "./react.tsx";
import type { HostBridge } from "./react.tsx";

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

const members = (name: string) => ({ members: [{ name }] }) as never;

function setup() {
  const calls: { resolve: (value: unknown) => void }[] = [];
  const account = {
    call: () => {
      const reply = deferred<unknown>();
      calls.push(reply);
      return reply.promise;
    },
  };
  const host = { app: { services: { account } } } as unknown as HostBridge;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <HostProvider host={host}>{children}</HostProvider>
  );
  return { calls, wrapper };
}

// Each test its own key: results are cached per key across mounts.
let n = 0;
const input = () => ({ workspaceId: `ws-${String(++n)}` }) as never;

describe("useHostedQuery", () => {
  test("a reply to an older load never replaces a newer one", async () => {
    const { calls, wrapper } = setup();
    const params = input();
    const { result } = renderHook(() => useHostedQuery("member.list", params), { wrapper });
    expect(calls).toHaveLength(1);
    let reloading!: Promise<void>;
    act(() => {
      reloading = result.current.reload();
    });
    expect(calls).toHaveLength(2);
    await act(async () => {
      calls[1]!.resolve(members("new"));
      await reloading;
    });
    expect(result.current.data).toEqual(members("new"));
    await act(async () => {
      calls[0]!.resolve(members("old"));
      await Promise.resolve();
    });
    expect(result.current.data).toEqual(members("new"));
    expect(result.current.isLoading).toBe(false);
  });

  test("an optimistic change is not undone by a load started before it", async () => {
    const { calls, wrapper } = setup();
    const params = input();
    const { result } = renderHook(() => useHostedQuery("member.list", params), { wrapper });
    act(() => result.current.setData(() => members("mine")));
    await act(async () => {
      calls[0]!.resolve(members("stale"));
      await Promise.resolve();
    });
    expect(result.current.data).toEqual(members("mine"));
  });
});
