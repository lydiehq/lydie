import type { PeerDocument } from "@lydie/bridge-fs/browser";
import { pageFile, project } from "@lydie/relay";
import type { PageFile, Place, Placement, Projected, SyncClient } from "@lydie/relay";

// The workspace as every device computes it from what it holds: which document sits where, and
// what its file says.
export class Workspace {
  // null: the page cannot be read, and nothing says what its file was.
  private readonly files = new Map<string, PageFile | null>();
  private projected: {
    places: ReadonlyMap<string, Place>;
    at: ReadonlyMap<string, Projected>;
  } | null = null;

  constructor(
    private readonly client: SyncClient,
    private readonly placement: Placement,
    // What a page's file last was, for one that cannot be read.
    private readonly agreedOn: (id: string) => PeerDocument | null = () => null,
  ) {}

  // The page's document changed.
  changed(id: string): void {
    const before = this.files.get(id);
    this.files.delete(id);
    // Asking for a page's file would make the page.
    if (!this.client.has(id)) this.projected = null;
    else if (!before || before.title !== this.read(id)?.title) this.projected = null;
  }

  // Places changed.
  moved(): void {
    this.projected = null;
  }

  has(id: string): boolean {
    return this.client.has(id);
  }

  file(id: string): PageFile {
    return this.read(id) ?? { title: "", text: "", folder: false, database: null };
  }

  private read(id: string): PageFile | null {
    let file = this.files.get(id);
    if (file === undefined) this.files.set(id, (file = this.fileOf(id)));
    return file;
  }

  private fileOf(id: string): PageFile | null {
    const file = pageFile(this.client, id);
    if (!this.client.isUnreadable(id)) return file;
    const last = this.agreedOn(id);
    if (!last) return null;
    return {
      title: file.title || last.title,
      text: last.text ?? "",
      folder: last.text === null,
      database: last.database ?? null,
    };
  }

  // Whether places or titles changed since they were last asked for.
  get stale(): boolean {
    return this.projected === null;
  }

  // Every page that has both a place and a document here that can be read: one arrives without the other
  // when it is shared or moved in, and waits.
  places(): ReadonlyMap<string, Place> {
    return this.projection().places;
  }

  private projection() {
    if (this.projected) return this.projected;
    const places = new Map(
      [...this.placement.all()].filter(([id]) => this.client.has(id) && this.read(id)),
    );
    const titles = new Map([...places.keys()].map((id) => [id, this.file(id).title]));
    return (this.projected = { places, at: project(places, titles) });
  }

  document(id: string): PeerDocument | null {
    const { places, at } = this.projection();
    const place = places.get(id);
    if (!place) return null;
    const file = this.file(id);
    const live = at.get(id);
    return {
      id,
      parentId: live ? live.parent : place.parent,
      title: live ? live.name : file.title,
      sortKey: place.order,
      trashed: place.trashed,
      text: file.folder ? null : file.text,
      database: file.database,
    };
  }

  // How far below the top level a document is.
  depth(id: string): number {
    const { at } = this.projection();
    let depth = 0;
    for (let p = at.get(id)?.parent ?? null; p !== null; p = at.get(p)?.parent ?? null) depth++;
    return depth;
  }
}
