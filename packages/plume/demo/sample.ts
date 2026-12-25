// The page both demos open (this one and plume-web's), showing what the protocol carries.
export const SAMPLE = `# Plume

Type here. Every keystroke is shown by the browser first, then reported to the engine, which answers with **patches**. Plain typing needs none: watch the log.

Try \`- \`, \`1. \`, \`[] \`, \`> \` or \`# \` at the start of a line, and \`**bold**\`, \`*italic*\` or \`==highlight==\` anywhere. Type in the find box on the right to see decorations.

- A list item
- Another, with a [[Wiki link]] in it: Mod-Enter beside it asks the host to open it
  - Nested, press Tab and Shift-Tab

Tasks are a list of their own:

- [ ] A task, click its box
- [x] A finished one

> [!toggle]-
> A closed toggle: tap ▸ to open it, or press ArrowDown at the end of this line
>
> Hidden until the toggle opens

> [!tip]- A folded callout
> Its content is one fold row until you tap it.

Press Escape in a paragraph to select it as a block, then Shift-ArrowDown, Mod-d or Backspace. Tapping the ⠿ handle in the margin selects a block too.

Mod-Alt-9 on a line asks the host for a page: this demo's host answers after a moment with a link.

\`\`\`ts
const session = new Session({ schema, doc });
session.dispatch({ type: "split" });
\`\`\`

---

| Surface | View | Notes |
| --- | :-: | --- |
| iOS | UITextView | Tab goes to the next cell |
| Android | EditText | Shift-Arrow at a cell's edge selects cells |

An image is an object in the line: ![a square](data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2224%22%20height%3D%2224%22%3E%3Crect%20width%3D%2224%22%20height%3D%2224%22%20fill%3D%22%233b6fd4%22%2F%3E%3C%2Fsvg%3E). Paste HTML from another app anywhere: it is read without a DOM by \`@lydie/plume/html\`.

The last paragraph. Start the collaborator and keep typing somewhere else.
`;
