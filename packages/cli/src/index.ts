#!/usr/bin/env node
/**
 * @crackgene/cli
 * First-class `crackgene` CLI with human-pretty output and strict `--json` mode.
 * Wave 2 (`mcp-cli`) implements full command suite and live desktop WS sync.
 */

import { Command } from "commander";
import { BIO_CORE_VERSION, STARTER_PLASMIDS } from "@crackgene/bio-core";

export const CLI_VERSION = "0.1.0" as const;

export function createProgram(): Command {
  const program = new Command();
  program
    .name("crackgene")
    .description("Open-source molecular biology CLI & AI-agent toolkit")
    .version(CLI_VERSION);

  program
    .command("starters")
    .description("List bundled starter plasmids")
    .option("--json", "Output strict JSON")
    .action((opts: { json?: boolean }) => {
      const items = STARTER_PLASMIDS.map((c) => ({
        id: c.id,
        name: c.name,
        length: c.sequence.length,
        topology: c.topology,
      }));
      if (opts.json) {
        console.log(JSON.stringify({ bioCoreVersion: BIO_CORE_VERSION, starters: items }, null, 2));
      } else {
        for (const item of items) {
          console.log(`${item.name} (${item.length} bp, ${item.topology})`);
        }
      }
    });

  return program;
}
