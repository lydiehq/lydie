// The comments beside a page's text, in the real editor.
import type {
  CommentsAction,
  CommentsEffect,
  CommentsOpen,
  CommentsState,
  CommentsThread,
} from "@lydie/contract/screens";
import type { Locator } from "playwright";

import { sync } from "../../../../scripts/screens/written.ts";
import type { Hand, Reading } from "./replay.ts";

const TEXT = "The kick-off is on\n\nFriday at ten.\n";
const pageOf = (open: string) => (JSON.parse(open) as CommentsOpen).page;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const cards = ({ page }: Hand) =>
  page
    .getByRole("complementary", { name: "Comments" })
    .getByRole("article", { name: /^Comment by/ });
const cardOf = (hand: Hand, { text }: Pick<CommentsThread, "text">) =>
  cards(hand).filter({ has: hand.page.getByText(text, { exact: true }) });
const draft = ({ page }: Hand) => page.getByRole("region", { name: "New comment" });
const message = (card: Locator, hand: Hand, text: string) =>
  card.getByRole("listitem").filter({ has: hand.page.getByText(text, { exact: true }) });

// From the first of the one text to the end of the other, as a mouse selects.
async function select(hand: Hand, from: string, to: string) {
  await hand.page.locator("[data-doc-content]").evaluate(
    (root, [first, end]) => {
      const find = (text: string) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent?.lastIndexOf(text) ?? -1;
          if (at >= 0) return { node, at };
        }
        throw new Error(`"${text}" is not in the editor`);
      };
      const [a, b] = [find(first), find(end)];
      const range = document.createRange();
      range.setStart(a.node, a.at);
      range.setEnd(b.node, b.at + end.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    },
    [from, to] as const,
  );
}

async function menu(hand: Hand, item: string) {
  await hand.page.getByRole("button", { name: /^(Comments|\d+ open comments?)$/ }).click();
  await hand.page.getByRole("menuitemcheckbox", { name: item }).click();
  await hand.page.keyboard.press("Escape");
}

export const comments: Reading<CommentsState, CommentsAction, CommentsEffect> = {
  reads: [],

  async prepare(harness, { open, context }) {
    const names = Object.entries((context.names ?? {}) as Record<string, string>);
    for (const [id, name] of names) {
      const { operation, input } = sync("workspace_members", `member-${id}`, {
        workspace_id: "00000000-0000-7000-8000-000000000001",
        user_id: id,
        role: "member",
        user_name: name,
        created_at: "2027-01-01",
      });
      await harness.act({ do: "change", operation, input });
    }
    const body = { id: pageOf(open), markdown: TEXT };
    await harness.act({ do: "change", operation: "doc.updateBody", input: body });
  },

  async arrive(hand, start, { open, context }) {
    const { page: id, thread } = JSON.parse(open) as CommentsOpen;
    await hand.open(`/d/${id}`);
    await hand.page.locator("[data-doc-content]").getByText("Friday at ten.").waitFor();
    if ((context.view as { draft?: unknown } | undefined)?.draft) {
      await select(hand, "on", "Friday");
      await hand.page.getByRole("button", { name: "Comment", exact: true }).click();
      await draft(hand).waitFor();
    }
    if (!thread) return;
    if (start.resolved?.shown)
      await menu(hand, start.resolved.threads.length > 0 ? "Show resolved (1)" : "");
    const all = [...start.threads, ...(start.resolved?.threads ?? [])];
    await cardOf(
      hand,
      all.find((each) => each.id === thread)!,
    ).click();
  },

  async perform(action, { state }, hand) {
    const all = [...state.threads, ...(state.resolved?.threads ?? [])];
    const card = (id: string) =>
      cardOf(
        hand,
        all.find((thread) => thread.id === id)!,
      );
    const messageOf = (comment: string) => {
      const thread = all.find(
        ({ id, replies }) => id === comment || replies.some((reply) => reply.id === comment),
      )!;
      return { thread, said: [thread, ...thread.replies].find(({ id }) => id === comment)! };
    };
    const edited = (card: Locator) => card.getByRole("textbox", { name: "Edit comment" });
    switch (action.type) {
      case "openThread":
        await hand.press(card(action.thread));
        return;
      case "toggleResolved":
        await menu(hand, state.resolved!.shown ? "Show resolved" : state.resolved!.label);
        return;
      case "typeComment":
        await (action.thread ? card(action.thread) : draft(hand))
          .getByRole("textbox")
          .fill(action.text);
        return;
      case "sendComment": {
        const field = action.thread
          ? all.find(({ id }) => id === action.thread)!.reply!
          : state.compose!;
        const button = (action.thread ? card(action.thread) : draft(hand)).getByRole("button", {
          name: field.button,
          exact: true,
        });
        await hand.press(button, !field.canSend);
        return;
      }
      case "editComment": {
        const { thread, said } = messageOf(action.comment);
        const button = message(card(thread.id), hand, said.text).getByRole("button", {
          name: "Edit",
        });
        if (said.canEdit) return hand.press(button);
        hand.compared++;
        if ((await button.count()) > 0) hand.note(`“${said.text}” can be edited`);
        return;
      }
      case "typeEdit":
        await edited(card(messageOf(action.comment).thread.id)).fill(action.text);
        return;
      case "saveEdit":
      case "cancelEdit": {
        const { thread, said } = messageOf(action.comment);
        const isSave = action.type === "saveEdit";
        const name = isSave ? said.edit!.button : "Cancel";
        const button = card(thread.id).getByRole("button", { name, exact: true });
        await hand.press(button, isSave && !said.edit!.canSend);
        return;
      }
      case "resolveThread": {
        const thread = all.find(({ id }) => id === action.thread)!;
        await hand.press(card(action.thread).getByRole("button", { name: thread.resolve! }));
        return;
      }
      case "deleteComment": {
        const { thread, said } = messageOf(action.comment);
        const button = message(card(thread.id), hand, said.text).getByRole("button", {
          name: "Delete",
        });
        if (said.canDelete) return hand.press(button);
        hand.compared++;
        if ((await button.count()) > 0) hand.note(`“${said.text}” can be deleted`);
        return;
      }
      case "undoDelete": {
        // Its button goes with the toast, so a second time there is none.
        const undo = hand.page.getByLabel("Notifications").getByRole("button", { name: "Undo" });
        if ((await undo.count()) > 0) await hand.press(undo.last());
      }
    }
  },

  // The passages of the threads go from the text, by hand.
  async context(set, hand) {
    if ((set.view as { unplaced?: string } | undefined)?.unplaced !== "all") return;
    await hand.page.locator("[data-doc-content]").click();
    // The block first, then all of them.
    await hand.page.keyboard.press("ControlOrMeta+a");
    await hand.page.keyboard.press("ControlOrMeta+a");
    await hand.page.keyboard.type("Moved.");
    // The card is closed by a click in the text, and it is about the open one.
    await cards(hand).first().click();
  },

  async performed(effect, hand) {
    if (effect.type === "deleted") await hand.showsToast({ message: effect.message, detail: null });
    else await hand.showsToast(effect);
  },

  async differences(state, hand, seen) {
    const { page } = hand;
    const isAdding = (await draft(hand).count()) === 1;
    const said = await cards(hand).evaluateAll((all) =>
      all.map((card) => ({
        text: (card as HTMLElement).innerText,
        buttons: [...card.querySelectorAll("button")].map(
          (each) => each.getAttribute("aria-label") ?? each.textContent,
        ),
        fields: [...card.querySelectorAll("textarea")].map(({ value }) => value),
      })),
    );
    const isResolved = (thread: CommentsThread) =>
      Boolean(state.resolved?.threads.includes(thread));
    seen.same(
      "the threads",
      said.map(({ text, buttons, fields }) => [
        // How a day is written is each platform's own: the web says the year of another one.
        oneLine(text).replace(/(Dec \d+), 2026/, "$1"),
        buttons.filter(Boolean),
        fields,
      ]),
      [...state.threads, ...(state.resolved?.threads ?? [])].map((thread) => {
        const { passage, passageGone, replies, replyCount, resolve, reply } = thread;
        const passageShown = passage && (passageGone || isResolved(thread)) ? [passage] : [];
        return [
          oneLine(
            [
              ...passageShown,
              ...(passageGone && !isResolved(thread) ? ["No longer in the page"] : []),
              ...[thread, ...replies].flatMap(({ by, when, text, edit }) => [
                by,
                when,
                ...(edit ? ["Cancel", edit.button] : [text]),
              ]),
              ...(replyCount ? [replyCount] : []),
              ...(reply?.text.trim() ? ["Cancel", reply.button] : []),
            ].join(" "),
          ),
          [
            ...(resolve ? [resolve] : []),
            ...[thread, ...replies].flatMap(({ canEdit, edit, canDelete }) => [
              ...(canEdit ? ["Edit"] : []),
              ...(canDelete ? ["Delete"] : []),
              ...(edit ? ["Cancel", edit.button] : []),
            ]),
            ...(reply?.text.trim() ? ["Cancel", reply.button] : []),
          ],
          [
            ...[thread, ...replies].flatMap(({ edit }) => edit?.text ?? []),
            ...(reply ? [reply.text] : []),
          ],
        ];
      }),
    );
    // The web has the field of a new comment only while one is written.
    seen.want(isAdding === (state.passage !== null), "whether a comment is being written");
    if (isAdding) {
      const field = draft(hand).getByRole("textbox", { name: state.compose!.label });
      seen.same("what is written", await field.inputValue(), state.compose!.text);
      const button = draft(hand).getByRole("button", { name: state.compose!.button, exact: true });
      seen.want((await button.isDisabled()) !== state.compose!.canSend, "whether it can be sent");
    }
    const open = state.threads.length;
    const label = open === 0 ? "Comments" : `${open} open ${open === 1 ? "comment" : "comments"}`;
    const count = await page.getByRole("button", { name: label, exact: true }).count();
    seen.want(count === 1, `the top bar says ${label}`);
  },
};
