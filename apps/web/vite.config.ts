import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Web build config.
 *
 * Privacy: no external CDNs, remote fonts, or telemetry plugins. All assets
 * are bundled locally. The dev proxy targets the local API only.
 *
 * `@trello-hipaa/shared` is aliased to its TypeScript source so the bundle
 * uses the same ESM sources as the rest of the frontend (avoids CJS/ESM
 * interop on the workspace's compiled output).
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@trello-hipaa/shared": resolve(here, "../../packages/shared/src/index.ts"),
    },
  },
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
      "/socket.io": {
        target: "http://127.0.0.1:3001",
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2020",
  },
});
