import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@crackgene/bio-data": path.resolve(__dirname, "packages/bio-data/src/index.ts"),
      "@crackgene/bio-core": path.resolve(__dirname, "packages/bio-core/src/index.ts"),
      "@crackgene/mcp-server": path.resolve(__dirname, "packages/mcp-server/src/index.ts"),
      "@crackgene/cli": path.resolve(__dirname, "packages/cli/src/index.ts"),
    },
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.{ts,tsx}"],
    environment: "node",
    globals: false,
    passWithNoTests: false,
  },
});
