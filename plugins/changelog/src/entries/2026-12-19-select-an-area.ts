import image from "../../images/select-an-area.webp";
import type { ChangelogEntry } from "../types.ts";

export const selectAnArea: ChangelogEntry = {
  id: "select-an-area",
  date: "2026-12-19",
  title: "Select an area, align images, copy code",
  summary:
    "Drag from the margin beside the text to select every block the area touches, then move, duplicate or delete them together. Images can sit on the left, in the center or on the right, and a code block copies with one click.",
  image: {
    src: image,
    width: 1520,
    height: 860,
    alt: "A page called Fernweh round two with a blue area drawn from the margin over a list and the paragraph below it, both highlighted.",
  },
  sections: [
    {
      paragraphs: [
        "`Esc` selects the block you're in, and `Shift` with the arrow keys adds the ones above or below. To align an image that is narrower than the page, hover it or use “Align” in its block menu. A code block's language is now picked from a list you can search, and Settings → General has a serif and a mono font for your pages.",
      ],
    },
  ],
};
