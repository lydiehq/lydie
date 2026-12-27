# Recordings on Lydie's schemas

`packages/plume/conformance/README.md` describes the files and how an adapter replays them. Here
`"schema": "lydie"` is `@lydie/markdown`'s schema and `"hosted"` is `@lydie/markdown/hosted-schema`'s, both
with `lydiePreset`, the file's `preset` options (`tables`, `fold`), `mac: true` and `lydieClipboard`. The scripts are in
`test/conformance-scripts.ts`; `bun run conformance` writes the files.
