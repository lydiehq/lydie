import type { PeerDocument } from "@lydie/bridge-fs/browser";
import { pageFile, project } from "@lydie/relay";
import type { PageFile, Place, Placement, Projected, SyncClient } from "@lydie/relay";

// The workspace as every device computes it from what it holds: which document sits where, and
// what its file says.
export class Workspace {
  // null: the page cannot be read, and nothing says what its file was.
  private readonly files = new Map<string, PageFile | null>();
  // Pages that changed since their file was put together, which for a large one takes a while.
  private readonly outdated = new Set<string>();
  // How long it took to do that and to write it, the last time.
  private readonly costs = new Map<string, number>();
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
    // Asking for a page's file would make the page.
    if (!this.client.has(id)) {
      this.files.delete(id);
      this.projected = null;
    } else if (!this.files.has(id)) this.projected = null;
    else this.outdated.add(id);
  }

  // How long it takes to bring a page's file up to date, in milliseconds.
  cost(id: string): number {
    return this.costs.get(id) ?? 0;
  }

  // Writing it took this long too.
  wrote(id: string, ms: number): void {
    this.costs.set(id, this.cost(id) + ms);
  }

  // Puts a page's file together again if the page changed. It may have another name now (`stale`).
  refresh(id: string): void {
    if (this.files.has(id)) this.read(id);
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
    const before = this.files.get(id);
    if (before !== undefined && !this.outdated.delete(id)) return before;
    const started = performance.now();
    const file = this.fileOf(id);
    this.costs.set(id, performance.now() - started);
    this.files.set(id, file);
    if (before !== undefined && before?.title !== file?.title) this.projected = null;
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
    // By the names pages had when they were last read: one that is outdated is read when it is its turn,
    // and that starts this over if it has another by then.
    const known = (id: string) => this.files.get(id) ?? this.read(id);
    const places = new Map(
      [...this.placement.all()].filter(([id]) => this.client.has(id) && known(id)),
    );
    const titles = new Map([...places.keys()].map((id) => [id, known(id)!.title]));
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
