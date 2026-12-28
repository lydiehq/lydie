import type { TrashAction, TrashEffect, TrashState } from "@lydie/contract/screens";

import { NOW } from "../../../../scripts/screens/harness.ts";
import type { Reading } from "./replay.ts";

export const trash: Reading<TrashState, TrashAction, TrashEffect> = {
  path: "/trash",
  reads: ["trash.list", "doc.access"],

  async perform(action, { state, after, effects }, hand) {
    const { page } = hand;
    const view = page.getByTestId("trash-view");
    const titleOf = (entry: string) => state.entries.find(({ id }) => id === entry)!.title;
    const row = (entry: string) =>
      view.getByRole("listitem").filter({ has: page.getByText(titleOf(entry), { exact: true }) });
    switch (action.type) {
      case "refresh":
        // Where nothing failed there is no button for it: the web follows the store.
        if (state.retry) await hand.press(view.getByRole("button", { name: state.retry }));
        return;
      case "restore": {
        await hand.press(row(action.entry).getByRole("button", { name: "Restore" }), state.busy);
        if (state.busy || effects.length > 0) return;
        // The web goes to the page it restored, unlike the phones.
        if (after.entries.some(({ id }) => id === action.entry)) hand.note("it was not restored");
        await page
          .getByTestId("page")
          .getByText(`/d/${action.entry.split(":")[1]}`)
          .waitFor();
        await hand.open("/trash");
        return;
      }
      case "delete": {
        const name = `Delete ${titleOf(action.entry)} forever`;
        await hand.press(row(action.entry).getByRole("button", { name }), state.busy);
        return;
      }
      case "empty":
        await hand.press(view.getByRole("button", { name: "Empty trash" }), state.busy);
        return;
      case "answer":
        await hand.answer(action.yes ?? false);
    }
  },

  async performed(effect, hand) {
    if (effect.type === "confirm") await hand.showsQuestion(effect);
    else await hand.showsToast(effect);
  },

  async differences(state, { page }, seen) {
    const view = page.getByTestId("trash-view");
    const day = await page.evaluate((now) => new Date(now).toLocaleString(), NOW.toISOString());
    // How a day is written is each platform's own (`dayText`).
    const said = (text: string) => text.replaceAll("Jan 5", day);

    seen.same("the title", await view.getByRole("heading", { level: 1 }).allInnerTexts(), [
      "Trash",
    ]);
    const whole = (await view.allInnerTexts()).join(" ").replace(/\s+/g, " ");
    for (const [name, text] of Object.entries({ message: state.message, detail: state.detail }))
      if (text !== null) seen.want(whole.includes(text.replace(/\s+/g, " ")), `${name}: ${text}`);
    seen.want(
      (await view.getByRole("status").count()) === (state.phase === "loading" ? 1 : 0),
      `loading at ${state.phase}`,
    );
    seen.want(
      (await view.getByRole("alert").count()) === (state.phase === "failed" ? 1 : 0),
      `a failure at ${state.phase}`,
    );

    const buttons = await view
      .getByRole("button")
      .evaluateAll((all) =>
        all.map((each) => [
          each.getAttribute("aria-label") ?? each.textContent,
          !(each as HTMLButtonElement).disabled,
        ]),
      );
    const can = !state.busy;
    seen.same("the buttons", buttons, [
      ...(state.canEmpty ? [["Empty trash", can]] : []),
      ...(state.retry ? [[state.retry, true]] : []),
      ...state.entries.flatMap(({ title, canRestore, canDelete }) => [
        ...(canRestore ? [["Restore", can]] : []),
        ...(canDelete ? [[`Delete ${title} forever`, can]] : []),
      ]),
    ]);
    const rows = await view
      .getByRole("listitem")
      .evaluateAll((all) =>
        all.map((each) =>
          [...each.firstElementChild!.children].map((line) =>
            line.textContent.replace(/\s+/g, " "),
          ),
        ),
      );
    seen.same(
      "the entries",
      rows,
      state.entries.map(({ title, detail }) => [title, said(detail).replace(/\s+/g, " ")]),
    );
  },
};
