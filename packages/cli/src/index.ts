#!/usr/bin/env node
/**
 * @crackgene/cli
 * First-class `crackgene` CLI with rich ANSI output, ASCII agarose gels,
 * strict `--json` schemas, and live CrackGene Desktop WebSocket sync.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { registerAnnotateCommand } from "./commands/annotate";
import { registerCloneCommand } from "./commands/clone";
import { registerCodonOptCommand } from "./commands/codon-opt";
import { registerConvertCommand } from "./commands/convert";
import { registerCrisprCommand } from "./commands/crispr";
import { registerDiffCommand } from "./commands/diff";
import { registerDigestCommand } from "./commands/digest";
import { registerDomesticateCommand } from "./commands/domesticate";
import { registerInspectCommand } from "./commands/inspect";
import { registerMigrateCommand } from "./commands/migrate";
import { registerPrimersCommand } from "./commands/primers";
import { registerVerifyCommand } from "./commands/verify";
import { registerWorkspaceCommands } from "./commands/workspace";

export const CLI_VERSION = "0.1.0" as const;

export {
  ansi,
  formatBp,
  printError,
  printJson,
  renderAsciiGel,
  renderConstructDiff,
  renderTable,
  renderVerificationReport,
} from "./formatters";
export {
  DEFAULT_CLI_WS_URL,
  sendCliSyncEvent,
  syncConstructCreated,
  syncConstructOpened,
  syncConstructUpdated,
  syncMigrationCompleted,
  syncVerificationCompleted,
} from "./sync-client";
export { probeLocalInstallations } from "./migrate-paths";

export function createProgram(): Command {
  const program = new Command();
  program
    .name("crackgene")
    .description("Open-source molecular biology CLI & AI-agent toolkit")
    .version(CLI_VERSION);

  registerInspectCommand(program);
  registerConvertCommand(program);
  registerAnnotateCommand(program);
  registerDigestCommand(program);
  registerCloneCommand(program);
  registerDomesticateCommand(program);
  registerPrimersCommand(program);
  registerVerifyCommand(program);
  registerCrisprCommand(program);
  registerCodonOptCommand(program);
  registerDiffCommand(program);
  registerMigrateCommand(program);
  registerWorkspaceCommands(program);

  return program;
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  const program = createProgram();
  await program.parseAsync(argv);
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
  runCli(process.argv).catch((err) => {
    process.stderr.write(
      `crackgene error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
