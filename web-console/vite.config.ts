import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json" with { type: "json" };

// In dev, the Core (https://localhost:7000, self-signed) serves the API and
// the /mqtt WebSocket bridge; proxy them so the app has one origin. The
// production build is served by the Core itself at /console/.
const core = process.env.CORE_URL || "https://localhost:7000";
// xfwd: the Core learns the browser's real address (passkeys are tied to it).
const api = { target: core, changeOrigin: true, secure: false, xfwd: true };

export default defineConfig({
  base: "/console/",
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [react()],
  server: {
    proxy: {
      "/devices": api,
      "/gateways": api,
      "/configs": api,
      "/catalog": api,
      "/spotify": api,
      "/integrations": api,
      "/logs": api,
      "/controllers": api,
      "/watches": api,
      "/auth": api,
      "/ca.crt": api,
      "/ca.json": api,
      "/console/session": api,
      "/console/ticket": api,
      "/mqtt": { ...api, ws: true },
    },
  },
});
