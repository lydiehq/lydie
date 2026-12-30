import { ContributionBoundary, useActiveTab, useContributions } from "@lydie/plugin-api";
import { buttonStyles, EmptyState } from "@lydie/ui";
import { useSyncExternalStore } from "react";

import { useHostInternal } from "./context.ts";
import { panelToggleRoom } from "./PanelToggle.tsx";
import {
  dragStyle,
  noDragStyle,
  TOP_ROW_HEIGHT,
  topRowPad,
  useTitleBarInset,
} from "./title-bar.ts";

// The right panel: one plugin panel at a time, chosen by a small tab strip. Panels get the
// focused tab, so they can follow the active document.
export function RightPanel() {
  const host = useHostInternal();
  const inset = useTitleBarInset(host.platform);
  const panels = useContributions("panel");
  const panelId = useSyncExternalStore(host.shell.subscribe, () => host.shell.get().panelId);
  const activeTab = useActiveTab();
  const current = panels.find((p) => p.id === panelId) ?? panels[0];

  if (panels.length === 0) return <EmptyState title="No panels" />;
  return (
    <aside
      aria-label="Right panel"
      className="flex h-full min-h-0 flex-col"
      data-testid="right-panel"
    >
      {/* Panel tabs in line with the tab bars. The panel's toggle sits over the row's end. */}
      <div
        className="flex shrink-0 items-center"
        style={{
          height: TOP_ROW_HEIGHT + topRowPad(inset),
          paddingTop: topRowPad(inset),
          paddingRight: panelToggleRoom(inset),
          ...(inset.custom ? dragStyle : {}),
        }}
      >
        <div
          role="tablist"
          aria-label="Panels"
          // Scrolls rather than run under the toggle and the window buttons, which leave a
          // narrow panel little room on Windows and Linux. As tall as the row, with room either
          // side, so focus rings are not clipped. The extra pixel on the left puts the labels on
          // the panels' 12 px text edge.
          className="-mx-1 flex min-w-0 items-center gap-0.5 self-stretch overflow-x-auto pr-1 pl-[5px] [scrollbar-width:none]"
          style={noDragStyle}
        >
          {/* Plain buttons with the shared look: react-aria's Button does not take role="tab". */}
          {panels.map((panel) => (
            <button
              key={`${panel.pluginId}:${panel.id}`}
              type="button"
              role="tab"
              aria-selected={panel === current}
              data-current={panel === current || undefined}
              onClick={() => host.app.panels.show(panel.id)}
              className={buttonStyles({ variant: "ghost", size: "sm", className: "text-gray-600" })}
            >
              {panel.title}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" aria-label={current?.title} className="min-h-0 grow overflow-y-auto">
        {current && (
          <ContributionBoundary pluginId={current.pluginId} label="Panel" resetKey={current.id}>
            <current.component activeTab={activeTab} />
          </ContributionBoundary>
        )}
      </div>
    </aside>
  );
}
