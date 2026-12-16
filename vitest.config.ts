import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@crackgene\/bio-data$/, replacement: path.resolve(__dirname, "packages/bio-data/src/index.ts") },
      { find: /^@crackgene\/bio-core$/, replacement: path.resolve(__dirname, "packages/bio-core/src/index.ts") },
      { find: /^@crackgene\/bio-core\/types$/, replacement: path.resolve(__dirname, "packages/bio-core/src/types/index.ts") },
      { find: /^@crackgene\/bio-core\/fixtures$/, replacement: path.resolve(__dirname, "packages/bio-core/src/fixtures/starter-plasmids.ts") },
      { find: /^@crackgene\/mcp-server$/, replacement: path.resolve(__dirname, "packages/mcp-server/src/index.ts") },
      { find: /^@crackgene\/cli$/, replacement: path.resolve(__dirname, "packages/cli/src/index.ts") },
    ],
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.{ts,tsx}"],
    environment: "node",
    globals: false,
    passWithNoTests: false,
  },
});
