import { ContributionBoundary, useContributions } from "@lydie/plugin-api";

// What plugins keep over the whole window (`layer` contributions): under the overlays and
// dialogs, over the panes. A layer that fails shows nothing, and takes nothing else down.
export function Layers() {
  const layers = useContributions("layer");
  return (
    <>
      {layers.map((layer) => (
        <ContributionBoundary
          key={layer.id}
          pluginId={layer.pluginId}
          label="Layer"
          fallback={null}
        >
          <layer.component />
        </ContributionBoundary>
      ))}
    </>
  );
}
