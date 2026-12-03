import image from "../../images/charts-and-csv.webp";
import type { ChangelogEntry } from "../types.ts";

export const chartsAndCsv: ChangelogEntry = {
  id: "charts-and-csv",
  date: "2026-11-22",
  title: "Charts, and CSV in and out",
  summary:
    "See a collection as bars, a line, a donut, a single number or a heatmap of days. Put a few of them on one page and you have a dashboard that keeps itself up to date.",
  image: {
    src: image,
    width: 1520,
    height: 1120,
    alt: "A page called Reading 2026 with three charts: a heatmap of minutes read per day, bars of pages read per month, and a donut of books by genre.",
  },
  sections: [
    {
      paragraphs: [
        "A chart is a view like any other: add one next to your table or board. To show it on another page, write the names of the collection and the chart, as in `![[Books.base#Pages per month]]`.",
        "You can also import a CSV file as a new collection, and export any view as CSV from its menu.",
      ],
    },
  ],
};
