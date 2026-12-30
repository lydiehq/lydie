// What a made workspace has, for what is done in it.
export const WORKSPACE = "0192f000-0000-7000-8000-000000000001";
// One of the people the seed gives rows to.
export const ME = "ana";
export const TEAM = "0192f000-0000-7000-8000-0000000000a1";
export type Seeded = {
  tasks: string;
  views: Record<string, string>;
  properties: Record<string, string>;
  rows: string[];
  notes: string[];
  folders: string[];
  // The page at the end of the deepest path.
  deep: string;
  // The page with the most comments.
  discussed: string;
  hub: string;
};
