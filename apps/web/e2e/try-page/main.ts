// A page that is not the app, for try.e2e.ts: `?template=<slug>` starts a template's try-out in the
// box, `?demo` the demo workspace's, anything else the try-out that is the page (`mountTry`).
import { mountDemoTry, mountTemplateTry, mountTry } from "../../src/try.tsx";
import "./page.css";
import stylesheet from "./try.css?url";

const box = document.getElementById("box")!;
const query = new URLSearchParams(location.search);
const slug = query.get("template");
const show = () => box.setAttribute("data-shown", "");
const appUrl = "https://app.example.com/";

if (slug) {
  void mountTemplateTry(box, { slug, appUrl, stylesheet, theme: "dark" }).then(show);
} else if (query.has("demo")) {
  void mountDemoTry(box, {
    appUrl,
    stylesheet,
    theme: "dark",
    workspaceName: "My notes",
    tabs: [{ title: "Tasks", view: "Board" }, { title: "Projects" }, { title: "Homepage copy" }],
    macWindow: true,
    sidebarWidth: 220,
  }).then(show);
} else {
  const about = document.createElement("p");
  about.textContent = "The page's own words";
  void mountTry(box, { appUrl, about, show });
}
