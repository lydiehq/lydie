# AGENTS.md - @lydie/clipper

The web clipper: a browser extension (Chrome MV3) that saves the page you're reading into a hosted
workspace's inbox. LYD-300; the plan is the "Lydie Clipper" page in the Lydie workspace. This is the
first version (the plan's "Extension MVP"): article, selection, bookmark and recipe.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `@lydie/markdown`, `@lydie/editor`, `@lydie/ui`. `scripts/check-boundaries.ts`
is authoritative.

## How it works

- **Connection.** A capture-only token (`inbox:write`), the API's address and the workspace id.
  Settings → Agents & API shows a clipper key holding all three (`encodeClipperKey`, in
  `@lydie/contract`) when a token is made with "Add to the inbox only". The options page reads
  it (or takes the three separately). It is stored in `chrome.storage.local`, never synced, and
  saving it asks the browser for permission to reach that API's origin
  (`optional_host_permissions`). The token cannot read anything, so the clipper never does: no
  "already saved" check, no picking a collection (later, see below).
- **Reading the page.** The popup injects `dist/page.js` (`src/page/entry.ts`, a classic IIFE
  script) into the active tab (`activeTab` + `scripting`), then calls `__lydieClip()` in the same
  isolated world. `extractPage` runs Defuddle on a copy of the document (Defuddle strips scripts
  from what it's given), with `useAsync: false` so nothing is fetched. It returns plain data
  (`PageData`): metadata, the article's HTML, the selection's HTML, every JSON-LD object, and a
  recipe plugin's card when there is one (`page/recipe-card.ts`: ingredient groups and notes,
  which JSON-LD leaves out). Links and images are made absolute.
- **Building the clip** (`src/clip/`, pure). `typesFor` orders the types the page offers:
  selection, recipe (schema.org/Recipe JSON-LD), article (120+ words), bookmark. `buildClip` makes
  the title, Markdown and properties for one type. HTML becomes Lydie Markdown through
  `htmlToMarkdown` from `@lydie/editor/html`, the same converter as the app's
  `editor.fromHtml`. Properties use frontmatter keys: Site, Author and Published (YYYY-MM-DD).
- **Recipes** (`clip/recipe.ts`, `clip/recipe-text.ts`). From schema.org/Recipe JSON-LD: the
  page's own recipe on a roundup (by URL, then title), with `@id` references resolved. Properties:
  Servings, Prep time, Cook time, Total time ("12 h 25 min"; prep + cook when missing), Category,
  Cuisine, Calories and Rating (numbers). Not keywords: sites stuff them. The body is the cover
  (the widest image, or the og:image when bigger), the description, a video link, ingredients as a
  checklist, steps as numbered lists under their sections (a step's own name in bold, its photo
  when no other step shares it), the card's notes, and nutrition per serving. Ingredients get the
  card's groups only when the card lists the same items in the same order (most matching by
  words: cards and JSON-LD drift); otherwise the list stays flat. Decimals before cups, spoons and
  counts become fractions ("0.333 cup" → "⅓ cup"); metric stays decimal. The body is built as a
  `@lydie/markdown` document and serialized, so ingredient text is escaped only where needed.
  Fixtures from real sites are in `test/fixtures/recipes/` (JSON-LD and card markup, cut down).
- **Saving.** `POST {api}/v1/workspaces/{id}/inbox` (`inbox.capture`) with a title, `url`, `type`
  and `properties`, sending `Lydie-Version`. The runtime makes the inbox a collection the first
  time (Link, Type, Site, Captured). Its pages are the rows and quick capture's list stays above
  the views.
- **UI.** React and `@lydie/ui`. It follows the system's light or dark theme (the `.dark` class on
  `<html>`). The popup shows a type picker, an editable title, the properties and a preview of
  the Markdown. Mod+Enter saves. The shortcut that opens the popup is Alt+Shift+L
  (`_execute_action`).

## Commands

```bash
bun run build      # dist/: load it at chrome://extensions → "Load unpacked"
bun run dev        # the same, rebuilding on change (reload the extension to pick it up)
bun test           # unit tests (happy-dom; test/setup.ts)
bun run test:e2e   # builds, then the e2e suite in Chromium (Playwright, LYDIE_E2E=1 turns happy-dom off)
```

The e2e suite runs the bundled reader on served pages and opens the popup and settings pages as
extension pages. A toolbar click can't be automated, so the full clip → save flow is covered
by the unit tests (`connection.test.ts`), not end to end.

## Not yet

- Local folders. The extension can't write to a folder. It needs the desktop app (native
  messaging or a local port with a pairing token), or the web app writing through the File System
  Access API.
- Images are linked, not copied. Clips should copy them as attachments (link rot), which needs an
  upload a capture-only token is allowed to make.
- Choosing a collection other than the inbox, and "already saved" (both need a narrow read).
- More types: AI chat pages, YouTube transcripts, threads, products. Per-type views in the app.
  The cards view with covers.
- Highlights, a context menu ("Save link", "Save selection"), Firefox and Safari builds, and a
  store listing (title by function, never a platform's name; see the plan).
