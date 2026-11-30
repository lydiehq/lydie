// A file of the build by URL (Vite's `?url`), for pdf.js's worker.
declare module "*?url" {
  const url: string;
  export default url;
}
