// Documents with every standard block, in the Markdown `parse` reads.
export const SAMPLES = {
  lists:
    "- one\n- two\n  - deep\n    - deeper\n- three\n\n3. third\n4. fourth\n\n- [ ] do\n- [x] done\n",
  quotes: "> quoted\n>\n> - in a quote\n\nafter\n\n> > twice\n",
  mixed:
    "# Title\n\nSome **bold** and *italic* `code` and a [link](https://a.b)\n\n---\n\n```ts\nlet a = 1;\nlet b;\n```\n\nan ![image](a.png) in a line\n\n## End\n",
  tables: "| A | B | C |\n| --- | :-: | --: |\n| **a** | b | c |\n| d | e |  |\n\nafter\n",
};
