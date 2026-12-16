#!/usr/bin/env node
/**
 * @crackgene/mcp-server
 * Deterministic MCP server for AI agents (Claude, Codex, Antigravity, Cursor).
 * Exposes 27 Zod-validated bioinformatics & vault tools, resources, and prompts.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { BIO_CORE_VERSION, STARTER_PLASMIDS } from "@crackgene/bio-core";
import {
  MCP_SERVER_VERSION,
  createCrackGeneMcpServer,
  runMcpStdioServer,
} from "./server";
import { ALL_TOOL_NAMES } from "./tools/register-tools";

export {
  MCP_SERVER_VERSION,
  createCrackGeneMcpServer,
  runMcpStdioServer,
  type CrackGeneMcpServerInstance,
  type CrackGeneMcpServerOptions,
} from "./server";
export {
  SyncBridge,
  DEFAULT_WS_URL,
  type ExtendedSyncEvent,
  type MigrationCompletedSyncEvent,
  type SyncBridgeOptions,
} from "./sync-bridge";
export {
  VaultManager,
  sanitizeFilename,
  extensionForFormat,
  formatFromFilename,
  type VaultConstructSummary,
  type VaultNoteSummary,
} from "./vault-io";
export { ALL_TOOL_NAMES, registerAllTools, type CrackGeneToolName } from "./tools/register-tools";
export { registerVaultResources } from "./resources";
export { registerVaultPrompts } from "./prompts";

export function getServerInfo(): {
  name: string;
  version: string;
  bioCoreVersion: string;
  starterCount: number;
  toolCount: number;
} {
  return {
    name: "crackgene-mcp",
    version: MCP_SERVER_VERSION,
    bioCoreVersion: BIO_CORE_VERSION,
    starterCount: STARTER_PLASMIDS.length,
    toolCount: ALL_TOOL_NAMES.length,
  };
}

function parseCliFlags(argv: string[]): { vaultDir?: string; wsUrl?: string } {
  let vaultDir: string | undefined;
  let wsUrl: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--vault" && argv[i + 1]) {
      vaultDir = argv[++i];
    } else if (arg.startsWith("--vault=")) {
      vaultDir = arg.slice("--vault=".length);
    } else if (arg === "--ws-url" && argv[i + 1]) {
      wsUrl = argv[++i];
    } else if (arg.startsWith("--ws-url=")) {
      wsUrl = arg.slice("--ws-url=".length);
    }
  }
  return { vaultDir, wsUrl };
}

function isDirectEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    const thisFile = path.resolve(fileURLToPath(import.meta.url));
    const entryFile = path.resolve(process.argv[1]);
    return thisFile === entryFile;
  } catch {
    return false;
  }
}

if (isDirectEntrypoint()) {
  const { vaultDir, wsUrl } = parseCliFlags(process.argv.slice(2));
  runMcpStdioServer({ vaultDir, wsUrl }).catch((err) => {
    process.stderr.write(
      `[crackgene-mcp] fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
