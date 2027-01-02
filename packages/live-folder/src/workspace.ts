import type { PeerDocument } from "@lydie/bridge-fs/browser";

import type { Page, Pages, Place } from "./pages.ts";
import { project } from "./placement.ts";
import type { Projected } from "./placement.ts";
import { fileText } from "./text.ts";
import type { RowSchema } from "./text.ts";

const NONE: RowSchema = [];

// The workspace as a folder: which document sits where, and what its file says.
export class Workspace {
  private projected: {
    places: ReadonlyMap<string, Page>;
    at: ReadonlyMap<string, Projected>;
  } | null = null;
  private isMoved = true;
  // What names and places were made of, to say whether a change moved anything.
  private readonly shapes = new Map<string, string>();
  private readonly texts = new Map<
    string,
    { page: Page; current: string | null; schema: RowSchema; text: string | null }
  >();

  constructor(
    private readonly pages: Pages,
    private readonly agreedOn: (id: string) => PeerDocument | null = () => null,
  ) {}

  changed(id: string): void {
    if (this.shapes.get(id) === shapeOf(this.pages.get(id))) return;
    this.projected = null;
    this.isMoved = true;
  }

  // Whether places or titles changed since this was last asked.
  takeMoved(): boolean {
    const { isMoved } = this;
    this.isMoved = false;
    return isMoved;
  }

  places(): ReadonlyMap<string, Place> {
    return this.projection().places;
  }

  private projection() {
    if (this.projected) return this.projected;
    const places = new Map<string, Page>();
    this.shapes.clear();
    for (const id of this.pages.ids()) {
      const page = this.pages.get(id)!;
      places.set(id, page);
      this.shapes.set(id, shapeOf(page));
    }
    const titles = new Map([...places].map(([id, page]) => [id, page.title]));
    return (this.projected = { places, at: project(places, titles) });
  }

  // The path of a document's file, without `.md`.
  pathOf(id: string): string | null {
    const at = this.projection().at.get(id);
    if (!at) return null;
    return at.parent === null ? at.name : `${this.pathOf(at.parent)}/${at.name}`;
  }

  private textOf(id: string, page: Page): string | null {
    const current = this.agreedOn(id)?.text ?? null;
    const schema = (page.parent ? this.pages.get(page.parent)?.database?.properties : null) ?? NONE;
    const known = this.texts.get(id);
    if (known?.page === page && known.current === current && known.schema === schema) {
      return known.text;
    }
    // Such a row says where other documents are, which changes without it.
    const namesOthers = schema.some(
      (p) => (p.type === "relation" || p.type === "files") && Array.isArray(page.properties[p.key]),
    );
    const text = fileText(id, page, current, schema, (to) => this.pathOf(to));
    if (namesOthers) this.texts.delete(id);
    else this.texts.set(id, { page, current, schema, text });
    return text;
  }

  document(id: string): PeerDocument | null {
    const { places, at } = this.projection();
    if (!places.has(id)) return null;
    const page = this.pages.get(id);
    if (!page) return null;
    const live = at.get(id);
    return {
      id,
      parentId: live ? live.parent : page.parent,
      title: live ? live.name : page.title,
      sortKey: page.order,
      trashed: page.trashed,
      text: this.textOf(id, page),
      database: page.database,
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

const shapeOf = (page: Page | null) =>
  page ? JSON.stringify([page.title, page.parent, page.order, page.trashed]) : "";
