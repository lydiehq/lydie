import { docPath, pageColumnClass, useApp } from "@lydie/plugin-api";
import type { ViewProps } from "@lydie/plugin-api";
import { WorkStatus } from "@lydie/plugin-api/ui";
import { useEffect } from "react";

import { forgetWriting, writingKeyOf } from "./follow.ts";
import { useWriting } from "./Follow.tsx";

const LINES = ["w-11/12", "w-full", "w-4/5", "w-full", "w-3/5", "w-10/12", "w-2/3"];

// A page that is being written: its title is known, its text is on the way. The tab goes to the
// page itself the moment it exists.
export function WritingView({ tab }: ViewProps) {
  const app = useApp();
  const writing = useWriting(tab.path);
  const docId = writing?.status === "landed" ? writing.docId : null;

  useEffect(() => {
    if (!docId) return;
    app.navigateTab(tab.id, docPath(docId));
    const key = writingKeyOf(tab.path);
    if (key) forgetWriting(key);
  }, [app, docId, tab.id, tab.path]);

  if (!writing || writing.status === "failed") {
    return (
      <div className={`${pageColumnClass(false)} pt-[5.25rem] text-sm text-gray-500`}>
        {writing
          ? `“${writing.title}” was not written. The chat says what happened.`
          : "An agent was writing a page here. It is not being written any more."}
      </div>
    );
  }
  return (
    // Laid out as the page will be (its bar's height, then the title where the title will be),
    // so nothing moves when the tab becomes the page.
    <div className="flex min-h-0 grow flex-col overflow-hidden" aria-busy="true">
      <div className="h-9 shrink-0" />
      <div className={`${pageColumnClass(false)} pt-12`}>
        <h1 className="my-2 animate-in py-2 text-[1.75rem] leading-tight font-medium tracking-[-0.05rem] text-gray-950 duration-300 fade-in motion-reduce:animate-none">
          {writing.title}
        </h1>
        <WorkStatus label="Writing" className="mb-3" />
        <div className="flex flex-col gap-3" aria-hidden>
          {LINES.map((width, index) => (
            <div
              key={index}
              className={`h-3 ${width} animate-skeleton rounded bg-gray-950/6`}
              style={{ animationDelay: `${150 + index * 90}ms, ${350 + index * 90}ms` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
