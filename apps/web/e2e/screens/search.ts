import type { SearchAction, SearchEffect, SearchState } from "@lydie/contract/screens";

import type { Reading } from "./replay.ts";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export const search: Reading<SearchState, SearchAction, SearchEffect> = {
  arrive: (hand) => hand.open("/search"),
  reads: ["doc.search", "doc.paths", "doc.recent", "doc.firstChildren"],

  async perform(action, { state }, hand) {
    const { page } = hand;
    const view = page.getByTestId("search-view");
    const row = (id: string) => {
      const { title } = state.hits.find((hit) => hit.id === id)!;
      return view.getByTestId("search-result").filter({
        has: page.getByText(title, { exact: true }),
      });
    };
    switch (action.type) {
      case "search":
        await view.getByRole("searchbox", { name: "Search documents" }).fill(action.text);
        return;
      case "pressPage": {
        // The pointer is on it, and let go of elsewhere.
        const at = (await row(action.page).boundingBox())!;
        await page.mouse.move(at.x + 20, at.y + 10);
        await page.mouse.down();
        await page.mouse.move(2, 2);
        await page.mouse.up();
        return;
      }
      case "openPage":
        await hand.press(row(action.page));
        return;
      case "retry":
        if (state.retry) await hand.press(view.getByRole("button", { name: state.retry }));
        return;
      case "createPage":
        await hand.press(view.getByRole("button", { name: state.create! }));
    }
  },

  async performed(effect, hand) {
    switch (effect.type) {
      case "openPage":
        await hand.wentTo(effect.isNew ? null : effect.page);
        // A recording ends there. Back in the search the page would be found.
        if (effect.isNew) hand.isGone = true;
        return;
      case "preparePage": {
        hand.compared++;
        const until = Date.now() + 2000;
        const isAsked = () =>
          hand.world.asked.some(
            (each) => each.startsWith("doc.get") && each.includes(String(effect.page)),
          );
        while (!isAsked() && Date.now() < until) await Bun.sleep(20);
        if (!isAsked()) hand.note("the page was not read ahead");
        return;
      }
      case "toast":
        return hand.showsToast(effect);
      // A computer has none.
      case "haptic":
    }
  },

  async differences(state, { page }, seen) {
    const view = page.getByTestId("search-view");
    const field = view.getByRole("searchbox", { name: "Search documents" });
    seen.same("the text", (await field.inputValue()).trim(), state.text);
    seen.same(
      "the heading",
      await view.getByRole("heading", { level: 2 }).allInnerTexts(),
      state.heading ? [state.heading] : [],
    );
    const rows = await view.getByTestId("search-result").evaluateAll((all) =>
      all.map((each) => ({
        text: (each as HTMLElement).innerText,
        marked: [...each.querySelectorAll("mark")].map((mark) => mark.textContent),
      })),
    );
    seen.same(
      "the pages",
      rows.map(({ text, marked }) => [oneLine(text), marked]),
      state.hits.map(({ title, where, snippet }) => [
        oneLine([title, where, snippet.map(({ text }) => text).join("")].filter(Boolean).join(" ")),
        snippet.flatMap(({ text, marked }) => (marked ? [text] : [])),
      ]),
    );
    const whole = oneLine(await view.innerText());
    if (state.message) seen.want(whole.includes(oneLine(state.message)), state.message);
    for (const none of ["No pages match", "Searching text…", "did not work", "was searched"])
      seen.want(
        whole.includes(none) === (state.message?.includes(none) ?? false),
        `“${none}” at ${state.phase}`,
      );
    const names = await view.getByRole("button").evaluateAll((all) =>
      all.flatMap((each) => {
        const name = each.getAttribute("aria-label") ?? each.textContent;
        // The field's own.
        return /clear/i.test(name) ? [] : [name];
      }),
    );
    seen.same("the buttons", names, [state.retry, state.create].filter(Boolean));
  },
};
