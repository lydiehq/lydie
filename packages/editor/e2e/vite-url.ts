// Vite's `?url` for the replay page, which Bun serves: styles nothing here looks at.
import type { BunPlugin } from "bun";

const plugin: BunPlugin = {
  name: "vite-url",
  setup(build) {
    build.onResolve({ filter: /\?url$/ }, ({ path }) => ({ path, namespace: "vite-url" }));
    build.onLoad({ filter: /.*/, namespace: "vite-url" }, () => ({
      contents: 'export default "data:text/css,";',
      loader: "js",
    }));
  },
};
export default plugin;
