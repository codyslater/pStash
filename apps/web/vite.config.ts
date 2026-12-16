import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@crackgene\/bio-data$/, replacement: path.resolve(__dirname, "../../packages/bio-data/src/index.ts") },
      { find: /^@crackgene\/bio-core$/, replacement: path.resolve(__dirname, "../../packages/bio-core/src/index.ts") },
      { find: /^@crackgene\/bio-core\/types$/, replacement: path.resolve(__dirname, "../../packages/bio-core/src/types/index.ts") },
      { find: /^@crackgene\/bio-core\/fixtures$/, replacement: path.resolve(__dirname, "../../packages/bio-core/src/fixtures/starter-plasmids.ts") },
    ],
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
