/**
 * MCP Resources exposing CrackGene vault constructs, oligo library, and preferences.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { VaultManager } from "./vault-io";

export function registerVaultResources(server: McpServer, vault: VaultManager): void {
  server.registerResource(
    "vault-constructs",
    "crackgene://vault/constructs",
    {
      title: "Vault Constructs Index",
      description:
        "JSON index of all DNA, RNA, and protein constructs in the active CrackGene vault.",
      mimeType: "application/json",
    },
    async (uri) => {
      const constructs = vault.listConstructs();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                vaultPath: vault.rootDir,
                count: constructs.length,
                constructs,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    "vault-oligos",
    "crackgene://vault/oligos",
    {
      title: "Vault Oligo Library",
      description: "JSON library of saved cloning and sequencing primers/oligos in the vault.",
      mimeType: "application/json",
    },
    async (uri) => {
      const oligos = vault.readOligos();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                vaultPath: vault.rootDir,
                count: oligos.length,
                oligos,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    "vault-preferences",
    "crackgene://vault/preferences",
    {
      title: "Vault Preferences & Custom Libraries",
      description:
        "Active CrackGene vault preferences, custom feature count, and custom enzyme sets.",
      mimeType: "application/json",
    },
    async (uri) => {
      const preferences = vault.readPreferences() ?? {};
      const customFeatures = vault.readCustomFeatures();
      const enzymeSets = vault.readEnzymeSets();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                vaultPath: vault.rootDir,
                preferences,
                customFeatureCount: customFeatures.length,
                enzymeSets,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );
}
