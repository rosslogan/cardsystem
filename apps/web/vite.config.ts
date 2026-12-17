import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const here = dirname(fileURLToPath(import.meta.url));

/** Dev/e2e proxy target; overridable so tests can use an ephemeral API port. */
const apiTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001";
const webPort = Number(process.env.WEB_PORT ?? "5173");

/**
 * Web build config.
 *
 * Privacy: no external CDNs, remote fonts, or telemetry plugins. All assets
 * are bundled locally. The dev proxy targets the local API only.
 *
 * `@cardsystem/shared` is aliased to its TypeScript source so the bundle
 * uses the same ESM sources as the rest of the frontend (avoids CJS/ESM
 * interop on the workspace's compiled output).
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@cardsystem/shared": resolve(here, "../../packages/shared/src/index.ts"),
    },
  },
  server: {
    port: webPort,
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/socket.io": {
        target: apiTarget,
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
