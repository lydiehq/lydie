// What an image import is depends on who bundles it: a URL for the app (Vite), an object with the
// URL in it for lydie.co (Astro).
declare module "*.webp" {
  const src: string | { src: string };
  export default src;
}
