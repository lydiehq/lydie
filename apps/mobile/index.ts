// Order matters: the polyfills before anything of the core, and the database starts opening before
// React renders.
import "./src/core/polyfills";
import "./src/core/core";
import "expo-router/entry";
