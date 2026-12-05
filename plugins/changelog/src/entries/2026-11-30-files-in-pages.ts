import image from "../../images/files-in-pages.webp";
import type { ChangelogEntry } from "../types.ts";

export const filesInPages: ChangelogEntry = {
  id: "files-in-pages",
  date: "2026-11-30",
  title: "Files in your pages",
  summary:
    "Paste or drop a file into a page and it lands where you put it. PDFs open right there in the text, and audio and video play in the page.",
  image: {
    src: image,
    width: 1520,
    height: 948,
    alt: "A page called Fernweh kickoff with a line of text and, under it, a PDF proposal open in the page.",
  },
  sections: [
    {
      paragraphs: ["Other files show as a card with their name, size and a download link."],
    },
  ],
};
