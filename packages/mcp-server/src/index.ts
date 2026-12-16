#!/usr/bin/env node
/**
 * @crackgene/mcp-server
 * Deterministic MCP server for AI agents (Claude, Codex, Antigravity, Cursor).
 * Wave 2 (`mcp-cli`) implements all 26 Zod-validated tools, resources, and prompts.
 */

import { BIO_CORE_VERSION, STARTER_PLASMIDS } from "@crackgene/bio-core";

export const MCP_SERVER_VERSION = "0.1.0" as const;

export function getServerInfo(): {
  name: string;
  version: string;
  bioCoreVersion: string;
  starterCount: number;
} {
  return {
    name: "crackgene-mcp",
    version: MCP_SERVER_VERSION,
    bioCoreVersion: BIO_CORE_VERSION,
    starterCount: STARTER_PLASMIDS.length,
  };
}
