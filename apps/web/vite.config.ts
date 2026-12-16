import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@pvault\/bio-data$/, replacement: path.resolve(__dirname, "../../packages/bio-data/src/index.ts") },
      { find: /^@pvault\/bio-core$/, replacement: path.resolve(__dirname, "../../packages/bio-core/src/index.ts") },
      { find: /^@pvault\/bio-core\/types$/, replacement: path.resolve(__dirname, "../../packages/bio-core/src/types/index.ts") },
      { find: /^@pvault\/bio-core\/fixtures$/, replacement: path.resolve(__dirname, "../../packages/bio-core/src/fixtures/starter-plasmids.ts") },
      { find: /^@pvault\/lims-core$/, replacement: path.resolve(__dirname, "../../packages/lims-core/src/index.ts") },
      { find: /^@pvault\/sync-client$/, replacement: path.resolve(__dirname, "../../packages/sync-client/src/index.ts") },
    ],
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
