import path from "node:path";
import type { Command } from "commander";
import {
  type HttpTransport,
  type NotionDatabaseSyncResult,
  type NotionSyncConflictPolicy,
  type NotionSyncDirection,
  NotionClient,
} from "@pstash/bio-core";
import { VaultManager } from "@pstash/mcp-server";
import { ansi, printError, printJson, renderTable } from "../formatters";

export interface NotionSyncCliOptions {
  db: string;
  token?: string;
  envVar?: string;
  vault?: string;
  direction?: NotionSyncDirection;
  conflictPolicy?: NotionSyncConflictPolicy;
  createMissingColumns?: boolean;
  dryRun?: boolean;
  transport?: HttpTransport;
}

export interface NotionSyncCliResult {
  ok: true;
  dryRun: boolean;
  databaseId: string;
  databaseTitle?: string;
  titlePropertyName: string;
  direction: NotionSyncDirection;
  created: number;
  updated: number;
  pulled: number;
  conflicts: number;
  ensuredColumns: string[];
  savedPaths: string[];
  items: NotionDatabaseSyncResult["items"];
}

const VALID_DIRECTIONS = new Set<string>(["push", "pull", "both"]);
const VALID_CONFLICT_POLICIES = new Set<string>(["local_wins", "notion_wins", "skip"]);

export function resolveNotionTokenFromOptions(opts: {
  token?: string;
  envVar?: string;
}): string {
  const direct = opts.token?.trim();
  if (direct) return direct;

  if (opts.envVar?.trim()) {
    const varName = opts.envVar.trim();
    const val = process.env[varName]?.trim();
    if (!val) {
      throw new Error(
        `Notion token environment variable "${varName}" is not set or empty. Pass --token <tok> or export ${varName}.`,
      );
    }
    return val;
  }

  const fallback =
    process.env.PSTASH_NOTION_TOKEN?.trim() || process.env.NOTION_API_KEY?.trim();
  if (!fallback) {
    throw new Error(
      "Notion token required. Pass --token <tok>, --env <VAR_NAME>, or set PSTASH_NOTION_TOKEN / NOTION_API_KEY.",
    );
  }
  return fallback;
}

export async function runNotionSync(
  options: NotionSyncCliOptions,
): Promise<NotionSyncCliResult> {
  const direction = (options.direction ?? "both") as NotionSyncDirection;
  if (!VALID_DIRECTIONS.has(direction)) {
    throw new Error(
      `Invalid --direction "${options.direction}". Expected push|pull|both.`,
    );
  }

  const conflictPolicy = (options.conflictPolicy ?? "local_wins") as NotionSyncConflictPolicy;
  if (!VALID_CONFLICT_POLICIES.has(conflictPolicy)) {
    throw new Error(
      `Invalid --conflict "${options.conflictPolicy}". Expected local_wins|notion_wins|skip.`,
    );
  }

  if (!options.db?.trim()) {
    throw new Error("--db <databaseId> is required.");
  }

  const token = resolveNotionTokenFromOptions({
    token: options.token,
    envVar: options.envVar,
  });

  const vaultDir = path.resolve(options.vault ?? process.env.PSTASH_VAULT ?? ".");
  const vault = new VaultManager(vaultDir, { allowExternalPaths: false });
  const existingState = vault.loadExistingVaultState();

  const client = new NotionClient(token, options.transport);
  const result = await client.syncConstructsWithNotionDatabase({
    databaseId: options.db.trim(),
    constructs: existingState.constructs,
    direction,
    dryRun: Boolean(options.dryRun),
    createMissingColumns: options.createMissingColumns !== false,
    conflictPolicy,
  });

  const savedPaths: string[] = [];
  if (
    !result.dryRun &&
    (direction === "pull" || direction === "both") &&
    result.pulledConstructs.length > 0
  ) {
    for (const pulled of result.pulledConstructs) {
      const saved = vault.saveConstruct(pulled, { format: "pstash" });
      savedPaths.push(saved.relativePath);
    }
  }

  return {
    ok: true,
    dryRun: result.dryRun,
    databaseId: result.databaseId,
    databaseTitle: result.databaseTitle,
    titlePropertyName: result.titlePropertyName,
    direction,
    created: result.created,
    updated: result.updated,
    pulled: result.pulled,
    conflicts: result.conflicts,
    ensuredColumns: result.ensuredColumns,
    savedPaths,
    items: result.items,
  };
}

export function registerNotionSyncCommand(program: Command): void {
  program
    .command("notion-sync")
    .description(
      "Two-way sync between a local pStash vault and a Notion Plasmid Registry database",
    )
    .requiredOption("--db <id>", "Target Notion database ID or URL")
    .option("--token <tok>", "Notion Internal Integration secret token")
    .option(
      "--env <var>",
      "Environment variable name containing the Notion token (default: PSTASH_NOTION_TOKEN / NOTION_API_KEY)",
    )
    .option("--vault <dir>", "Local pStash vault directory", ".")
    .option("--direction <dir>", "Sync direction: push|pull|both", "both")
    .option(
      "--conflict <policy>",
      "Conflict policy: local_wins|notion_wins|skip",
      "local_wins",
    )
    .option("--no-create-columns", "Do not automatically create missing Notion registry columns")
    .option("--dry-run", "Preview diff without modifying Notion or local vault files")
    .option("--json", "Output strict JSON report")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ pstash notion-sync --db xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx --env PSTASH_NOTION_TOKEN --vault ./vault --dry-run",
        "  $ pstash notion-sync --db https://notion.so/myworkspace/0123456789abcdef0123456789abcdef --direction both --json",
      ].join("\n"),
    )
    .action(
      async (opts: {
        db: string;
        token?: string;
        env?: string;
        vault: string;
        direction: string;
        conflict: string;
        createColumns?: boolean;
        dryRun?: boolean;
        json?: boolean;
      }) => {
        try {
          const dirLower = opts.direction.trim().toLowerCase();
          if (!VALID_DIRECTIONS.has(dirLower)) {
            printError(
              `Invalid --direction "${opts.direction}". Expected push|pull|both.`,
              opts.json,
            );
            process.exitCode = 2;
            return;
          }

          const conflictLower = opts.conflict.trim().toLowerCase();
          if (!VALID_CONFLICT_POLICIES.has(conflictLower)) {
            printError(
              `Invalid --conflict "${opts.conflict}". Expected local_wins|notion_wins|skip.`,
              opts.json,
            );
            process.exitCode = 2;
            return;
          }

          const res = await runNotionSync({
            db: opts.db,
            token: opts.token,
            envVar: opts.env,
            vault: opts.vault,
            direction: dirLower as NotionSyncDirection,
            conflictPolicy: conflictLower as NotionSyncConflictPolicy,
            createMissingColumns: opts.createColumns !== false,
            dryRun: Boolean(opts.dryRun),
          });

          if (opts.json) {
            printJson(res);
            return;
          }

          const heading = res.dryRun
            ? ansi.boldYellow("Dry Run Preview")
            : ansi.boldGreen("Notion Sync Complete");
          console.log(
            `${heading} — ${ansi.bold(res.databaseTitle || res.databaseId)} (${res.direction})`,
          );
          console.log(
            `Created: ${ansi.green(String(res.created))}  |  Updated: ${ansi.cyan(String(res.updated))}  |  Pulled: ${ansi.magenta(String(res.pulled))}  |  Conflicts: ${res.conflicts > 0 ? ansi.yellow(String(res.conflicts)) : "0"}`,
          );
          if (res.ensuredColumns.length > 0) {
            console.log(
              `${res.dryRun ? "Planned columns:" : "Ensured columns:"} ${res.ensuredColumns.join(", ")}`,
            );
          }
          if (res.savedPaths.length > 0) {
            console.log(`Saved pulled constructs: ${res.savedPaths.join(", ")}`);
          }
          if (res.items.length > 0) {
            console.log("");
            console.log(
              renderTable(
                [
                  { header: "Action" },
                  { header: "Construct" },
                  { header: "ID" },
                  { header: "Details" },
                ],
                res.items.map((it) => [
                  it.action,
                  it.name,
                  it.constructId,
                  it.reason ?? it.notionPageUrl ?? it.deepLink ?? "—",
                ]),
              ),
            );
          }
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
