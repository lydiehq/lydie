import image from "../../images/import-from-evernote.webp";
import type { ChangelogEntry } from "../types.ts";

export const importFromEvernote: ChangelogEntry = {
  id: "import-from-evernote",
  date: "2026-12-16",
  title: "Import from Evernote",
  summary:
    "Bring your Evernote notebooks with you. Lydie reads Evernote's `.enex` exports and turns each notebook into a collection, with your tags, dates, attachments and the links between notes.",
  image: {
    src: image,
    width: 1520,
    height: 934,
    alt: "A collection called Fernweh interviews inside a page called Evernote, with a table of six notes and their tags and creation dates.",
  },
  sections: [
    {
      paragraphs: [
        "Go to Settings → Import and export, where the steps for exporting a notebook from Evernote are too. Checklists become task lists, and a link to another note leads to the page with that title.",
      ],
    },
  ],
};
