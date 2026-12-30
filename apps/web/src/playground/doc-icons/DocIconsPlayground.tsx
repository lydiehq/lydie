import { sidebarItemStyles } from "@lydie/plugin-api/ui";

import { ICON_SETS } from "./icon-sets.tsx";
import type { IconKind, IconSet } from "./icon-sets.tsx";

const KINDS: { kind: IconKind; label: string }[] = [
  { kind: "page", label: "Page" },
  { kind: "parent", label: "With pages inside" },
  { kind: "collection", label: "Collection" },
];

type Row = { title: string; kind: IconKind; depth: number; current?: boolean };

const TREE: Row[] = [
  { title: "Getting started", kind: "page", depth: 0 },
  { title: "Projects", kind: "parent", depth: 0 },
  { title: "Roadmap", kind: "page", depth: 1, current: true },
  { title: "Tasks", kind: "collection", depth: 1 },
  { title: "Launch plan", kind: "parent", depth: 1 },
  { title: "Meeting notes", kind: "parent", depth: 0 },
  { title: "Reading list", kind: "collection", depth: 0 },
  { title: "Journal", kind: "page", depth: 0 },
];

export function DocIconsPlayground() {
  return (
    <div className="min-h-0 grow overflow-y-auto" data-testid="doc-icons-playground">
      <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-8 px-8 pt-10 pb-16">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-gray-900">Document icons</h1>
          <p className="max-w-2xl text-sm text-gray-500">
            What a page, a page with pages inside and a collection show when they have no icon of
            their own. Each set at four times its size, then as it is in the sidebar (in this theme
            and in the dark one) and inside a line of text.
          </p>
        </header>

        <section aria-label="Side by side" className="flex flex-col gap-2">
          <h2 className="text-xs font-medium text-gray-500">Side by side</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">
            {ICON_SETS.map((set) => (
              <div key={set.id} className="overflow-hidden rounded-xl border border-gray-200">
                <div className="border-b border-gray-100 px-3 py-1.5 text-xs font-medium text-gray-700">
                  {set.name}
                </div>
                <Tree set={set} />
              </div>
            ))}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {ICON_SETS.map((set) => (
            <Card key={set.id} set={set} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Card({ set }: { set: IconSet }) {
  const { Icon } = set;
  return (
    <article
      data-icon-set={set.id}
      className="flex flex-col overflow-hidden rounded-xl border border-gray-200 bg-surface"
    >
      <header className="flex flex-col gap-0.5 border-b border-gray-100 px-4 py-2.5">
        <h2 className="text-sm font-medium text-gray-800">{set.name}</h2>
        <p className="text-xs text-gray-500">{set.note}</p>
      </header>
      <div className="flex items-end justify-around gap-4 px-4 pt-6 pb-4">
        {KINDS.map(({ kind, label }) => (
          <figure key={kind} className="flex flex-col items-center gap-3">
            <span className="flex" style={{ zoom: 4 }}>
              <Icon kind={kind} />
            </span>
            <figcaption className="text-xs text-gray-500">{label}</figcaption>
          </figure>
        ))}
      </div>
      <div className="grid grid-cols-2 border-t border-gray-100">
        <Tree set={set} />
        <div className="dark">
          <Tree set={set} />
        </div>
      </div>
      <p className="border-t border-gray-100 px-4 py-3 text-sm leading-6 text-gray-900">
        The dates are in <Mention set={set} kind="page" title="Roadmap" />, what is left to do in{" "}
        <Mention set={set} kind="collection" title="Tasks" />, and the rest under{" "}
        <Mention set={set} kind="parent" title="Launch plan" />.
      </p>
    </article>
  );
}

function Tree({ set }: { set: IconSet }) {
  const { Icon } = set;
  return (
    <div className="bg-canvas p-2 text-gray-900">
      {TREE.map((row) => (
        <div
          key={row.title}
          className={sidebarItemStyles({ isCurrent: row.current ?? false, className: "gap-1.5" })}
          style={{ paddingLeft: 6 + row.depth * 16, paddingRight: 6 }}
        >
          <Icon kind={row.kind} />
          <span className="truncate">{row.title}</span>
        </div>
      ))}
    </div>
  );
}

function Mention({ set, kind, title }: { set: IconSet; kind: IconKind; title: string }) {
  const { Icon } = set;
  return (
    <span className="inline-flex items-center gap-1 align-bottom font-medium underline decoration-gray-950/20 underline-offset-4">
      <Icon kind={kind} />
      {title}
    </span>
  );
}
