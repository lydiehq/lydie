import { afterEach, describe, expect, it } from "bun:test";

import { snapshotDocument } from "./snapshot.ts";

afterEach(() => {
  document.body.replaceChildren();
});

describe("snapshotDocument", () => {
  it("writes open shadow roots into the copy, filling slots, and leaves the page alone", () => {
    document.body.innerHTML =
      '<article><p>Intro</p><code-example class="brush: js"></code-example><titled-box><span slot="title">Title</span><p>Body</p></titled-box></article>';
    const example = document.querySelector("code-example")!;
    example.attachShadow({ mode: "open" }).innerHTML =
      '<style>pre{}</style><div class="header">js</div><pre class="brush: js"><code>const a = 1;</code></pre>';
    const box = document.querySelector("titled-box")!;
    box.attachShadow({ mode: "open" }).innerHTML =
      '<h3><slot name="title">Untitled</slot></h3><div><slot></slot></div><footer><slot name="none">Fallback</slot></footer>';
    const before = document.body.innerHTML;

    const copy = snapshotDocument(document);
    expect(copy.querySelector("code-example")?.innerHTML).toBe(
      '<div class="header">js</div><pre class="brush: js"><code>const a = 1;</code></pre>',
    );
    expect(copy.querySelector("titled-box")?.innerHTML).toBe(
      '<h3><span slot="title">Title</span></h3><div><p>Body</p></div><footer>Fallback</footer>',
    );
    expect(document.body.innerHTML).toBe(before);
    expect(example.shadowRoot?.querySelector("pre")).not.toBeNull();
  });

  it("flattens shadow roots inside shadow roots", () => {
    document.body.innerHTML = "<outer-el></outer-el>";
    const outer = document.querySelector("outer-el")!.attachShadow({ mode: "open" });
    outer.innerHTML = "<p>Outer</p><inner-el><b>light</b></inner-el>";
    outer.querySelector("inner-el")!.attachShadow({ mode: "open" }).innerHTML =
      "<i>Inner</i><slot></slot>";
    const copy = snapshotDocument(document);
    expect(copy.querySelector("outer-el")?.innerHTML).toBe(
      "<p>Outer</p><inner-el><i>Inner</i><b>light</b></inner-el>",
    );
  });

  it("is a plain copy when there is no shadow DOM", () => {
    document.body.innerHTML = "<p>Hi</p>";
    const copy = snapshotDocument(document);
    expect(copy).not.toBe(document);
    expect(copy.body.innerHTML).toBe("<p>Hi</p>");
  });
});
