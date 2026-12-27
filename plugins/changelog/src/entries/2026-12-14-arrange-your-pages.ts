import image from "../../images/arrange-your-pages.webp";
import type { ChangelogEntry } from "../types.ts";

export const arrangeYourPages: ChangelogEntry = {
  id: "arrange-your-pages",
  date: "2026-12-14",
  title: "Arrange a page the way you want",
  summary:
    "Move, size and nest blocks the way you would in Notion. Drag a column's border to set a table's widths, or the edge of an image or PDF to resize it, and the sizes are saved with the page.",
  image: {
    src: image,
    width: 1520,
    height: 900,
    alt: "A page called Fernweh test sessions with a table of people and times, and a blue line on the column border the pointer is resizing.",
  },
  sections: [
    {
      paragraphs: [
        "The `+` beside a block's handle adds a block below it. Select a few blocks and drag one handle to move them all: they land above or below the block under the pointer, and dragging to the right nests them. `Tab` moves a block into the toggle above it, and `/page` makes a new page inside the one you're on.",
      ],
    },
  ],
};
