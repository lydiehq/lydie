import type { PeerDocument } from "@lydie/bridge-fs/browser";
import { pageFile, project } from "@lydie/relay";
import type { PageFile, Place, Placement, Projected, SyncClient } from "@lydie/relay";

// The workspace as every device computes it from what it holds: which document sits where, and
// what its file says.
export class Workspace {
  private readonly files = new Map<string, PageFile>();
  private projected: {
    places: ReadonlyMap<string, Place>;
    at: ReadonlyMap<string, Projected>;
  } | null = null;

  constructor(
    private readonly client: SyncClient,
    private readonly placement: Placement,
  ) {}

  // The page's document changed.
  changed(id: string): void {
    const before = this.files.get(id);
    this.files.delete(id);
    // Asking for a page's file would make the page.
    if (!this.client.has(id)) this.projected = null;
    else if (!before || before.title !== this.file(id).title) this.projected = null;
  }

  // Places changed.
  moved(): void {
    this.projected = null;
  }

  has(id: string): boolean {
    return this.client.has(id);
  }

  file(id: string): PageFile {
    let file = this.files.get(id);
    if (!file) this.files.set(id, (file = pageFile(this.client, id)));
    return file;
  }

  // Whether places or titles changed since they were last asked for.
  get stale(): boolean {
    return this.projected === null;
  }

  // Every page that has both a place and a document here: one arrives without the other when it
  // is shared or moved in, and waits.
  places(): ReadonlyMap<string, Place> {
    return this.projection().places;
  }

  private projection() {
    if (this.projected) return this.projected;
    const places = new Map([...this.placement.all()].filter(([id]) => this.client.has(id)));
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
