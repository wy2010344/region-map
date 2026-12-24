import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * 纯静态应用，部署在 GitHub Pages 项目页 https://<user>.github.io/region-map/。
 * base 固定为 /region-map/，保证静态资源与数据分片路径正确。
 */
export default defineConfig({
  base: "/region-map/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: { host: "127.0.0.1", port: 5186 },
  preview: { host: "127.0.0.1", port: 5186 },
  build: {
    chunkSizeWarningLimit: 2500,
  },
});
