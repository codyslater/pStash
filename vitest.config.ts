import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@pvault\/bio-data$/, replacement: path.resolve(__dirname, "packages/bio-data/src/index.ts") },
      { find: /^@pvault\/bio-core$/, replacement: path.resolve(__dirname, "packages/bio-core/src/index.ts") },
      { find: /^@pvault\/bio-core\/types$/, replacement: path.resolve(__dirname, "packages/bio-core/src/types/index.ts") },
      { find: /^@pvault\/bio-core\/fixtures$/, replacement: path.resolve(__dirname, "packages/bio-core/src/fixtures/starter-plasmids.ts") },
      { find: /^@pvault\/mcp-server$/, replacement: path.resolve(__dirname, "packages/mcp-server/src/index.ts") },
      { find: /^@pvault\/cli$/, replacement: path.resolve(__dirname, "packages/cli/src/index.ts") },
      { find: /^@pvault\/lims-core$/, replacement: path.resolve(__dirname, "packages/lims-core/src/index.ts") },
      { find: /^@pvault\/sync-server$/, replacement: path.resolve(__dirname, "packages/sync-server/src/index.ts") },
      { find: /^@pvault\/sync-client$/, replacement: path.resolve(__dirname, "packages/sync-client/src/index.ts") },
    ],
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.{ts,tsx}"],
    environment: "node",
    globals: false,
    passWithNoTests: false,
    maxConcurrency: 4,
    poolOptions: {
      forks: { maxForks: 4 },
    },
  },
});
