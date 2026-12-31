import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import type { CommentsThread } from "@lydie/plugin-api/screens";
import { cleanup, render, waitFor } from "@testing-library/react";

import { ThreadCard } from "./ThreadCard.tsx";

afterEach(cleanup);

const thread: CommentsThread = {
  id: "t1",
  by: "You",
  author: null,
  when: "now",
  at: null,
  text: "This is **not** right:\nsee [the source](https://example.test/a)",
  canEdit: false,
  edit: null,
  canDelete: false,
  open: true,
  passage: null,
  passageGone: false,
  replies: [],
  replyCount: null,
  reply: null,
  resolve: null,
};

test("a comment's Markdown is formatted, and its line breaks stay", async () => {
  const empty = { data: [], isLoading: false, error: undefined };
  const backend = {
    info: { workspaceId: "ws" },
    live: () => ({ getSnapshot: () => empty, subscribe: () => () => {} }),
  } as unknown as Backend;
  const { container } = render(
    <HostProvider host={{ app: {} } as unknown as HostBridge}>
      <BackendProvider backend={backend}>
        <ThreadCard thread={thread} resolved={false} dispatch={() => {}} />
      </BackendProvider>
    </HostProvider>,
  );
  await waitFor(() => expect(container.querySelector("strong")?.textContent).toBe("not"));
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.test/a");
  expect(container.querySelector("li")?.textContent).toContain(
    "This is not right:\nsee the source",
  );
});
