import image from "../../images/move-in-from-notion.webp";
import type { ChangelogEntry } from "../types.ts";

export const moveInFromNotion: ChangelogEntry = {
  id: "move-in-from-notion",
  date: "2026-11-30",
  title: "Move in from Notion",
  summary:
    "Bring your Notion workspace with you. Lydie reads Notion's HTML export and turns it into pages and collections, with your files, properties and the links between pages.",
  image: {
    src: image,
    width: 1520,
    height: 1040,
    alt: "A page called Studio handbook, imported from Notion, with two toggles and a Projects collection with names, statuses and due dates.",
  },
  sections: [
    {
      paragraphs: [
        "Go to Settings → Import and export, where the steps for exporting from Notion are too. Before anything is written, you see what comes in and what doesn't carry over. Formulas, for example, come in as their results.",
        "Toggles came along with it: you can use them in any page, and “Turn into” in a block's menu changes a block to another kind.",
      ],
    },
  ],
};
