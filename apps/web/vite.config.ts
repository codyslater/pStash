import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@crackgene/bio-data": path.resolve(__dirname, "../../packages/bio-data/src/index.ts"),
      "@crackgene/bio-core": path.resolve(__dirname, "../../packages/bio-core/src/index.ts"),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
