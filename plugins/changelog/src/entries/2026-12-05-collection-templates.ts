import image from "../../images/collection-templates.webp";
import type { ChangelogEntry } from "../types.ts";

export const collectionTemplates: ChangelogEntry = {
  id: "collection-templates",
  date: "2026-12-05",
  title: "Templates and starters for collections",
  summary:
    "Start a collection from Tasks, Projects & tasks, CRM, Reading list or Content calendar, and give any collection templates for its new pages.",
  image: {
    src: image,
    width: 1520,
    height: 632,
    alt: "The New collection dialog with six starters: Blank, Tasks, Projects & tasks, CRM, Reading list and Content calendar, each with a drawing and a line on what it holds.",
  },
  sections: [
    {
      paragraphs: [
        "The arrow beside New picks a template or makes one, and the template you set as the default is where every new page starts.",
        "A select property's options can now be renamed, reordered and recoloured from its menu, pages in every view have a right-click menu, a calendar can show properties under each title, and a board's columns can be dragged into order or hidden.",
      ],
    },
  ],
};
