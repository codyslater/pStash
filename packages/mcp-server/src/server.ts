/**
 * Factory and STDIO runner for the pVault MCP Server.
 *
 * Designed so tests can connect in-memory via `InMemoryTransport` while
 * production agents (Claude Code/Desktop, Codex, Antigravity, Cursor) connect
 * over `StdioServerTransport`.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerVaultPrompts } from "./prompts";
import { registerVaultResources } from "./resources";
import { SyncBridge } from "./sync-bridge";
import { ALL_TOOL_NAMES, registerAllTools } from "./tools/register-tools";
import { VaultManager } from "./vault-io";

export const MCP_SERVER_VERSION = "0.1.0" as const;

export interface PVaultMcpServerOptions {
  vaultDir?: string;
  allowExternalPaths?: boolean;
  wsUrl?: string;
  enableSync?: boolean;
  name?: string;
  version?: string;
}

export interface PVaultMcpServerInstance {
  server: McpServer;
  vault: VaultManager;
  sync: SyncBridge;
  toolNames: readonly string[];
  close: () => Promise<void>;
}

/**
 * Create a fully wired pVault `McpServer` instance with all 27 tools,
 * vault resources, and cloning/verification prompts registered.
 */
export function createPVaultMcpServer(
  options: PVaultMcpServerOptions = {},
): PVaultMcpServerInstance {
  const vault = new VaultManager(options.vaultDir, {
    allowExternalPaths: options.allowExternalPaths,
  });
  const sync = new SyncBridge({
    wsUrl: options.wsUrl,
    source: "mcp",
    enabled: options.enableSync,
  });

  const server = new McpServer({
    name: options.name ?? "pvault-mcp",
    version: options.version ?? MCP_SERVER_VERSION,
  });

  registerAllTools(server, vault, sync);
  registerVaultResources(server, vault);
  registerVaultPrompts(server);

  return {
    server,
    vault,
    sync,
    toolNames: ALL_TOOL_NAMES,
    close: async () => {
      await server.close();
    },
  };
}

/**
 * Launch the pVault MCP server attached to `StdioServerTransport`.
 */
export async function runMcpStdioServer(
  options: PVaultMcpServerOptions = {},
): Promise<PVaultMcpServerInstance> {
  const instance = createPVaultMcpServer(options);
  const transport = new StdioServerTransport();
  await instance.server.connect(transport);
  return instance;
}
