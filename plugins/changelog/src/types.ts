// An entry is plain data, not JSX or Markdown, so the app and lydie.co render the same words.
// Text may hold `code` spans (`segments`), nothing else.
export type ChangelogSection = {
  heading?: string;
  paragraphs: string[];
};

// A finished picture from `images/`, with its plate. The size is its own, in pixels, so the page
// keeps its place while it loads.
export type ChangelogImage = {
  src: string | { src: string };
  width: number;
  height: number;
  alt: string;
};

export type ChangelogEntry = {
  // Stable slug: the anchor on the changelog page.
  id: string;
  // ISO date it reached people.
  date: string;
  title: string;
  // One or two sentences that stand alone: what the popover shows.
  summary: string;
  // Shown under the summary, in the app and on lydie.co, but not in the popover.
  image?: ChangelogImage;
  sections?: ChangelogSection[];
  // Full URLs: the app has no site to resolve a path against.
  links?: { label: string; href: string }[];
};
