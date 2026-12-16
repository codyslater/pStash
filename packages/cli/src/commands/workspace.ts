import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  BIO_CORE_VERSION,
  STARTER_PLASMIDS,
  gcContent,
} from "@crackgene/bio-core";
import { ALL_TOOL_NAMES, runMcpStdioServer } from "@crackgene/mcp-server";
import { ansi, printError, printJson } from "../formatters";
import { loadConstructFromArg } from "../io-helpers";
import { syncConstructOpened } from "../sync-client";

const AGENT_SKILL_MARKDOWN = `---
name: crackgene
description: Deterministic molecular biology CLI & MCP toolkit for plasmid inspection, SnapGene/GenBank/SVG conversion, virtual digests & gels, Golden Gate/Gibson/SDM cloning, Sanger/Nanopore verification, CRISPR guide design, codon optimization, and vault migration.
---

# CrackGene Agent Reference (CLI + MCP)

Use \`crackgene ... --json\` for fast, zero-bloat deterministic bioinformatics in shell pipelines, or connect to the \`crackgene-mcp\` STDIO MCP server (27 typed Zod-validated tools).

## High-Signal CLI Commands (All support \`--json\`)

- \`crackgene inspect <file> --json\` — Topology, length, GC%, features, ORFs, unique cutters.
- \`crackgene convert <in> -o <out> [--format dna|gb|ape|fasta|embl|gff3|cgene|svg] [--theme dark|light]\` — Lossless format conversion & publication SVG maps.
- \`crackgene annotate <file> [--save] [-o <out>] --json\` — Auto-annotate against common features DB.
- \`crackgene digest <file> -e EcoRI,HindIII [--gel] [--agarose 1.0] --json\` — Digest fragment coordinates + Ferguson-plot ASCII/SVG gel.
- \`crackgene domesticate <file> -e BsaI --organism ecoli [-o <out>] --json\` — Silent synonymous removal of internal Type IIS sites (100% protein identity).
- \`crackgene clone goldengate <backbone> <inserts...> -e BsaI [-o <out>] [--primers-csv <file>] [--protocol <file>] [--sync] --json\` — Potapov fidelity Golden Gate + auto-domestication + primers.
- \`crackgene clone gibson <part1> <part2...> [-o <out>] [--primers-csv <file>] --json\` — Seamless Gibson/HiFi assembly.
- \`crackgene clone restriction <vector> <insert...> -e EcoRI,HindIII [-o <out>] --json\` — Restriction/ligation cloning.
- \`crackgene clone pcr <template> --fwd <seq> --rev <seq> [-o <out>] --json\` — In-silico PCR amplification.
- \`crackgene clone sdm <template> --feature eGFP --mutation Y66H [-o <out>] --json\` — Codon-aware site-directed mutagenesis (Q5 back-to-back or QuikChange).
- \`crackgene clone batch <backbone> --slot prom=p1,p2 --slot gene=g1,g2 -o <dir> --primers-csv plate.csv --json\` — Combinatorial batch assembly + 96-well primer sheet.
- \`crackgene primers design <file> --feature <name> --polymerase q5 --json\` — Q5/Phusion/Taq primer design.
- \`crackgene primers check <seq> [pairSeq] --polymerase q5 --json\` — SantaLucia + Owczarzy Tm/Ta, hairpins & dimers.
- \`crackgene primers order <file> --format idt_bulk_tsv --json\` — IDT/Twist/GenScript order export.
- \`crackgene verify <ref> <reads...> [--ab1|--fastq] --json\` — Sanger \`.ab1\` & Plasmidsaurus Nanopore verification (exits \`0\` verified / \`1\` mismatches!).
- \`crackgene crispr <file> --cas SpCas9 [--feature <name>] --top 10 --json\` — Doench Rule Set 2 ranked gRNAs + cloning oligos.
- \`crackgene codon-opt <file> --organism human --avoid BsaI,BsmBI [-o <out>] --json\` — Host codon optimization with 100% protein identity.
- \`crackgene diff <fileA> <fileB> --json\` — Circular-aware DNA, AA, and feature diff (also powers \`git diff\` on binary \`.dna\` after \`crackgene git-init\`).
- \`crackgene migrate --from <snapgene|benchling|ape|geneious|auto> <paths...> --vault <dir> [--dry-run] [--conflict skip|rename|overwrite] --json\` — Batch import legacy suites.
- \`crackgene open <file>\` — Focus/open construct live in CrackGene Desktop via \`ws://127.0.0.1:47821\`.
- \`crackgene mcp [--vault <dir>]\` — Start the 27-tool STDIO MCP server.

## MCP Server Configuration (\`crackgene-mcp\`)

\`\`\`json
{
  "mcpServers": {
    "crackgene": {
      "command": "crackgene",
      "args": ["mcp", "--vault", "."]
    }
  }
}
\`\`\`

### Registered MCP Tools (${ALL_TOOL_NAMES.length})
${ALL_TOOL_NAMES.map((t) => `- \`${t}\``).join("\n")}
`;

export function registerWorkspaceCommands(program: Command): void {
  // crackgene starters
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
        printJson({ ok: true, bioCoreVersion: BIO_CORE_VERSION, starters: items });
      } else {
        for (const item of items) {
          console.log(`${item.name} (${item.length} bp, ${item.topology})`);
        }
      }
    });

  // crackgene open <file>
  program
    .command("open <file>")
    .description("Open or focus a construct in the running CrackGene Desktop app via local WebSocket bridge")
    .option("--ws-url <url>", "Override desktop WebSocket URL (default: ws://127.0.0.1:47821)")
    .option("--json", "Output strict JSON")
    .action(async (file: string, opts: { wsUrl?: string; json?: boolean }) => {
      try {
        const absPath = path.resolve(file);
        const { construct } = loadConstructFromArg(file);
        const delivered = await syncConstructOpened(absPath, construct.id, opts.wsUrl);
        const payload = {
          ok: true,
          delivered,
          constructId: construct.id,
          constructName: construct.name,
          filePath: absPath,
        };
        if (opts.json) {
          printJson(payload);
          return;
        }
        if (delivered) {
          console.log(`${ansi.boldGreen("Opened")} ${construct.name} in CrackGene Desktop.`);
        } else {
          console.log(
            `${ansi.yellow("Desktop app not detected")} on ${opts.wsUrl ?? process.env.CRACKGENE_WS_URL ?? "ws://127.0.0.1:47821"} (verified construct: ${construct.name}).`,
          );
        }
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), opts.json);
        process.exitCode = 1;
      }
    });

  // crackgene textconv <file> (deterministic git diff textconv helper for binary .dna files)
  program
    .command("textconv <file>")
    .description("Render a deterministic plain-text summary of binary .dna or construct files for git diff")
    .action((file: string) => {
      try {
        const { construct } = loadConstructFromArg(file);
        const gc =
          construct.moleculeType === "protein"
            ? "N/A"
            : `${gcContent(construct.sequence).toFixed(2)}%`;
        const lines: string[] = [
          `Name: ${construct.name}`,
          `Topology: ${construct.topology} ${construct.moleculeType}`,
          `Length: ${construct.sequence.length}`,
          `GC: ${gc}`,
          `Features (${construct.features.length}):`,
          ...construct.features.map((f) => {
            const segs = f.segments.map((s) => `${s.start + 1}..${s.end}`).join(",");
            return `  - ${f.name} [${f.type}] (${f.strand >= 0 ? "+" : "-"}) ${segs}`;
          }),
          `Sequence:`,
          ...(construct.sequence.match(/.{1,80}/g) ?? []),
        ];
        process.stdout.write(`${lines.join("\n")}\n`);
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), false);
        process.exitCode = 1;
      }
    });

  // crackgene git-init
  program
    .command("git-init")
    .description(
      "Configure .gitattributes and git diff.snapgene.textconv so `git diff` works natively on binary SnapGene .dna files",
    )
    .option("--dir <path>", "Repository directory (default: cwd)", ".")
    .option("--json", "Output strict JSON")
    .action((opts: { dir: string; json?: boolean }) => {
      try {
        const repoDir = path.resolve(opts.dir);
        const gitattributesPath = path.join(repoDir, ".gitattributes");
        const ruleLines = [
          "*.dna diff=snapgene",
          "*.rna diff=snapgene",
          "*.prot diff=snapgene",
        ];

        const existing = fs.existsSync(gitattributesPath)
          ? fs.readFileSync(gitattributesPath, "utf8")
          : "";
        const missing = ruleLines.filter((line) => !existing.includes(line));
        if (missing.length > 0) {
          const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
          fs.writeFileSync(
            gitattributesPath,
            `${existing}${prefix}# CrackGene binary SnapGene diff driver\n${missing.join("\n")}\n`,
            "utf8",
          );
        }

        let gitConfigured = false;
        let gitNote: string | undefined;
        if (fs.existsSync(path.join(repoDir, ".git"))) {
          try {
            execFileSync(
              "git",
              ["config", "diff.snapgene.textconv", "crackgene textconv"],
              { cwd: repoDir, stdio: "pipe" },
            );
            execFileSync(
              "git",
              ["config", "diff.snapgene.cachetextconv", "true"],
              { cwd: repoDir, stdio: "pipe" },
            );
            gitConfigured = true;
          } catch (gitErr) {
            gitNote = gitErr instanceof Error ? gitErr.message : String(gitErr);
          }
        } else {
          gitNote = "No .git directory found; wrote .gitattributes only.";
        }

        const payload = {
          ok: true,
          repoDir,
          gitattributesPath,
          addedRules: missing,
          gitConfigured,
          gitNote,
        };

        if (opts.json) {
          printJson(payload);
          return;
        }

        console.log(`${ansi.boldGreen("Configured")} SnapGene Git diff driver in ${repoDir}`);
        console.log(`  .gitattributes: ${gitattributesPath}`);
        console.log(
          `  git config diff.snapgene.textconv: ${gitConfigured ? ansi.green("set") : ansi.yellow(gitNote ?? "skipped")}`,
        );
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), opts.json);
        process.exitCode = 1;
      }
    });

  // crackgene init-agent
  program
    .command("init-agent")
    .description(
      "Write a compact, high-signal SKILL.md and AGENTS.md CLI+MCP reference for Claude Code, Codex, and Antigravity",
    )
    .option("--dir <path>", "Target directory (default: cwd)", ".")
    .option("--json", "Output strict JSON")
    .action((opts: { dir: string; json?: boolean }) => {
      try {
        const targetDir = path.resolve(opts.dir);
        fs.mkdirSync(targetDir, { recursive: true });
        const skillPath = path.join(targetDir, "SKILL.md");
        const agentsPath = path.join(targetDir, "AGENTS.md");
        fs.writeFileSync(skillPath, AGENT_SKILL_MARKDOWN, "utf8");
        fs.writeFileSync(agentsPath, AGENT_SKILL_MARKDOWN, "utf8");

        const payload = {
          ok: true,
          directory: targetDir,
          files: [skillPath, agentsPath],
          toolCount: ALL_TOOL_NAMES.length,
        };

        if (opts.json) {
          printJson(payload);
          return;
        }

        console.log(`${ansi.boldGreen("Initialized")} CrackGene agent instructions:`);
        console.log(`  • ${skillPath}`);
        console.log(`  • ${agentsPath}`);
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), opts.json);
        process.exitCode = 1;
      }
    });

  // crackgene mcp
  program
    .command("mcp")
    .description("Start the CrackGene STDIO MCP server (27 Zod-validated tools)")
    .option("--vault <dir>", "Vault directory (defaults to CRACKGENE_VAULT or cwd)")
    .option("--ws-url <url>", "Desktop WebSocket bridge URL")
    .action(async (opts: { vault?: string; wsUrl?: string }) => {
      try {
        await runMcpStdioServer({
          vaultDir: opts.vault,
          wsUrl: opts.wsUrl,
        });
      } catch (err) {
        process.stderr.write(
          `[crackgene mcp] fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exitCode = 1;
      }
    });
}
