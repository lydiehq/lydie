// What a sync peer may do with the folder (`Bridge.attachPeer`): read documents as the folder and the
// database last agreed on them, and hand over how documents changed elsewhere.
import type { DefinitionInput, Properties } from "@lydie/contract";
import type { TextConflict } from "@lydie/markdown";

export type PeerDocument = {
  id: string;
  parentId: string | null;
  // The file's name without `.md`.
  title: string;
  sortKey: string;
  trashed: boolean;
  // The file's exact text; null for a folder without a note.
  text: string | null;
  // What the frontmatter says, links in it as the ids of what they name. Only read, never applied.
  properties?: Properties;
  // The collection's definition; null for a page that is none, undefined where it is not known
  // (in the trash).
  database?: DefinitionInput | null;
};

export type PeerRead = {
  documents: Map<string, PeerDocument>;
  // Changed by an operation whose files are not written yet: read them again after the next task.
  busy: string[];
  // Their files could not be written: neither gone nor as the folder says.
  stuck: string[];
};

// What came to be in the folder for one document, `text` also where the rest was not done. `title`
// differs from the asked one when a file the bridge does not know has the name.
export type Landed = { place: boolean; text: boolean; title: string };

export type PeerResult =
  // Not (all) done: an operation changed one of the documents, and its files are not written yet.
  | { status: "busy"; landed: Map<string, Landed> }
  // Not (all) done: another program changed one of them. That is in the database now.
  | { status: "changed"; landed: Map<string, Landed> }
  | { status: "applied"; landed: Map<string, Landed> };

export type PeerFolder = {
  // Every document without `ids`; documents that are not there are left out.
  read(ids?: Iterable<string>): Promise<PeerRead>;
  // Makes these documents be as given: created, renamed, moved, written, trashed or restored.
  // Parents come before their children. Links in other documents are not rewritten: the device
  // that made a rename did that, and its edits arrive as text.
  apply(documents: readonly PeerDocument[]): Promise<PeerResult>;
  // Gives documents the bridge has just indexed their sort keys, directly and in one go.
  setOrder(documents: Iterable<Pick<PeerDocument, "id" | "sortKey">>): Promise<void>;
  // Keeps `text` next to the document as a conflict copy, whose id it resolves. A document without
  // files here has its copy at the top level, called after `title`, or null without one.
  keepConflict(
    id: string,
    text: string,
    conflicts: TextConflict[],
    title?: string | null,
  ): Promise<string | null>;
};

export type PeerHooks = {
  onSettled(ids: readonly string[]): void;
  // Whether links in this document may be rewritten when what they name moves. Left out: in all.
  mayEdit?(id: string): boolean;
};

export type AttachedPeer = {
  // Runs `task` on the bridge's queue: nothing else reads or writes the folder meanwhile, except
  // another program.
  run<T>(task: (folder: PeerFolder) => Promise<T>): Promise<T>;
  detach(): void;
};
