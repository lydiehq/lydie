// A page that is not the app, for try.e2e.ts: `?template=<slug>` starts a template's try-out in the
// box, anything else the try-out that is the page (`mountTry`).
import { mountTemplateTry, mountTry } from "../../src/try.tsx";
import "./page.css";
import stylesheet from "./try.css?url";

const box = document.getElementById("box")!;
const slug = new URLSearchParams(location.search).get("template");
const show = () => box.setAttribute("data-shown", "");
const appUrl = "https://app.example.com/";

if (slug) {
  void mountTemplateTry(box, { slug, appUrl, stylesheet, theme: "dark" }).then(show);
} else {
  const about = document.createElement("p");
  about.textContent = "The page's own words";
  void mountTry(box, { appUrl, about, show });
}
