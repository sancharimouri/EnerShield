import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const here = p => fileURLToPath(new URL(p, import.meta.url));

// The home page reuses the live twin's plant model (enershield/web/world.js, logic.js). Those files import
// bare "three" specifiers (resolved by an import map in the twin), so alias them to this app's three.
export default defineConfig({
  plugins: [react()],
  base: "./",
  resolve: {
    alias: [
      { find: /^three\/addons\/(.*)$/, replacement: here("./node_modules/three/examples/jsm/$1") },
      { find: /^three$/, replacement: here("./node_modules/three/build/three.module.js") },
      { find: "@twin", replacement: here("../enershield/web") },
    ],
  },
  server: { fs: { allow: [".."] } },
  build: { outDir: here("../enershield/web/home"), emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
