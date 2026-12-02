import image from "../../images/buttons-and-automations.webp";
import type { ChangelogEntry } from "../types.ts";

export const buttonsAndAutomations: ChangelogEntry = {
  id: "buttons-and-automations",
  date: "2026-11-30",
  title: "Buttons and automations",
  summary:
    "A collection can now do the follow-up for you. Mark a task as done and its completion date is filled in, or add a page and it starts with the right status and due date.",
  image: {
    src: image,
    width: 1520,
    height: 842,
    alt: "The Automations dialog of a Tasks collection, with three automations turned on: one fills in Completed when Status changes to Done, one gives new tasks a status and a due date, and one adds a follow-up task when Status changes to Waiting.",
  },
  sections: [
    {
      paragraphs: [
        "You find them under “Automations…” in a collection's menu. For things you want to set off yourself, add a button property and choose what it does to the page you press it on. Both can also change linked pages or add new ones, and one undo takes everything back.",
      ],
    },
  ],
};
