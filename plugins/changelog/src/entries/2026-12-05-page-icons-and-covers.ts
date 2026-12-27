import image from "../../images/page-icons-and-covers.webp";
import type { ChangelogEntry } from "../types.ts";

export const pageIconsAndCovers: ChangelogEntry = {
  id: "page-icons-and-covers",
  date: "2026-12-05",
  title: "Icons and covers for your pages",
  summary:
    "Give a page one of over two thousand icons, in the colour you choose, or an emoji or doodle as before. Covers can be a gradient, a colour, an image you upload or a link to one.",
  image: {
    src: image,
    width: 1520,
    height: 980,
    alt: "The icon picker with tabs for Icons, Emoji and Doodles, a search field, a row of colours and a grid of suggested icons.",
  },
};
