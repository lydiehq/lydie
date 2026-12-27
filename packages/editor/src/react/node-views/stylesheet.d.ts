// KaTeX's stylesheet as a URL; the app's bundler emits the file. Referenced from katex.ts so every
// package that typechecks the editor's source sees it.
declare module "katex/dist/katex.min.css?url" {
  const url: string;
  export default url;
}
