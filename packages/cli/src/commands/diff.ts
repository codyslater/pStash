import type { Command } from "commander";
import { diffConstructs } from "@crackgene/bio-core";
import { printError, printJson, renderConstructDiff } from "../formatters";
import { loadConstructFromArg } from "../io-helpers";

export function registerDiffCommand(program: Command): void {
  program
    .command("diff <args...>")
    .description(
      "Semantic DNA, amino-acid, and feature diff between two constructs (supports binary .dna & Git external diff driver)",
    )
    .option("--json", "Output strict JSON")
    .action((rawArgs: string[], opts: { json?: boolean }) => {
      try {
        let fileA: string;
        let fileB: string;

        // Git external diff driver passes 7 positional arguments:
        // <path> <old-file> <old-hex> <old-mode> <new-file> <new-hex> <new-mode>
        if (rawArgs.length >= 7) {
          fileA = rawArgs[1];
          fileB = rawArgs[4];
        } else if (rawArgs.length === 2) {
          fileA = rawArgs[0];
          fileB = rawArgs[1];
        } else {
          throw new Error("Usage: crackgene diff <fileA> <fileB> [--json]");
        }

        const a = loadConstructFromArg(fileA).construct;
        const b = loadConstructFromArg(fileB).construct;
        const diff = diffConstructs(a, b);

        const payload = { ok: true, ...diff };
        if (opts.json) {
          printJson(payload);
          return;
        }

        console.log(renderConstructDiff(diff));
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), opts.json);
        process.exitCode = 1;
      }
    });
}
