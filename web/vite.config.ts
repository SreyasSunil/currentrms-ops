import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import fs from "node:fs";

// Clerk needs a secure context. localhost over HTTP is secure, but a LAN IP is
// not — so when we have the local certificate, serve the dev app over HTTPS too.
const dataDir = path.resolve(__dirname, "..", "data");
const certPath = path.join(dataDir, "cert.pem");
const keyPath = path.join(dataDir, "key.pem");
const https = fs.existsSync(certPath) && fs.existsSync(keyPath)
  ? { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }
  : undefined;

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8")).version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  // Shared .env lives at the workspace root.
  envDir: path.resolve(__dirname, ".."),
  server: {
    port: 5173,
    ...(https ? { https } : {}),
    proxy: {
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
        headers: https ? { "X-Forwarded-Proto": "https" } : {},
        // When the API isn't running (stopped, or restarting after a code
        // change) the proxy used to answer a bare "HTTP 500", which looked like
        // a sign-in or certificate fault. Say what actually happened.
        configure: (proxy) => {
          proxy.on("error", (_err, _req, res) => {
            const out = res as import("node:http").ServerResponse;
            if (!out || typeof out.writeHead !== "function" || out.headersSent) return;
            out.writeHead(503, { "Content-Type": "application/json" });
            out.end(JSON.stringify({
              error: "The app's server isn't running (or is restarting). Wait a few seconds and try again; if it persists, start it with npm start.",
            }));
          });
        },
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes("recharts") || id.includes("d3-") || id.includes("victory-vendor")) return "charts";
          if (id.includes("@clerk")) return "clerk";
          if (id.includes("node_modules/react") || id.includes("react-dom")) return "react-vendor";
        },
      },
    },
  },
});
