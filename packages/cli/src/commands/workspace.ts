import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  BIO_CORE_VERSION,
  STARTER_PLASMIDS,
  gcContent,
} from "@pstash/bio-core";
import {
  ALL_TOOL_NAMES,
  DEFAULT_HTTP_MCP_HOST,
  DEFAULT_HTTP_MCP_PORT,
  runMcpStdioServer,
  startPStashHttpMcpServer,
} from "@pstash/mcp-server";
import { ansi, printError, printJson } from "../formatters";
import { loadConstructFromArg } from "../io-helpers";
import { syncConstructOpened } from "../sync-client";

const AGENT_SKILL_MARKDOWN = `---
name: pstash
description: Deterministic molecular biology CLI & MCP toolkit for plasmid inspection, SnapGene/GenBank/SVG conversion, virtual digests & gels, Golden Gate/Gibson/SDM cloning, Sanger/Nanopore verification, CRISPR guide design, codon optimization, and vault migration.
---

# pStash Agent Reference (CLI + MCP)

Use \`pstash ... --json\` for fast, zero-bloat deterministic bioinformatics in shell pipelines, or connect to the \`pstash-mcp\` STDIO MCP server (${ALL_TOOL_NAMES.length} typed Zod-validated tools).

## High-Signal CLI Commands (All support \`--json\`)

- \`pstash inspect <file> --json\` — Topology, length, GC%, features, ORFs, unique cutters.
- \`pstash convert <in> -o <out> [--format dna|gb|ape|fasta|embl|gff3|pstash|svg] [--theme dark|light]\` — Lossless format conversion & publication SVG maps.
- \`pstash annotate <file> [--save] [-o <out>] --json\` — Auto-annotate against common features DB.
- \`pstash digest <file> -e EcoRI,HindIII [--gel] [--agarose 1.0] --json\` — Digest fragment coordinates + Ferguson-plot ASCII/SVG gel.
- \`pstash domesticate <file> -e BsaI --organism ecoli [-o <out>] --json\` — Silent synonymous removal of internal Type IIS sites (100% protein identity).
- \`pstash clone goldengate <backbone> <inserts...> -e BsaI [-o <out>] [--primers-csv <file>] [--protocol <file>] [--sync] --json\` — Golden Gate assembly + overhang fidelity + auto-domestication + primers.
- \`pstash clone gibson <part1> <part2...> [-o <out>] [--primers-csv <file>] --json\` — Seamless Gibson/HiFi assembly.
- \`pstash clone restriction <vector> <insert...> -e EcoRI,HindIII [-o <out>] --json\` — Restriction/ligation cloning.
- \`pstash clone pcr <template> --fwd <seq> --rev <seq> [-o <out>] --json\` — In-silico PCR amplification.
- \`pstash clone sdm <template> --feature eGFP --mutation Y66H [-o <out>] --json\` — Codon-aware site-directed mutagenesis (Q5 back-to-back or QuikChange).
- \`pstash clone batch <backbone> --slot prom=p1,p2 --slot gene=g1,g2 -o <dir> --primers-csv plate.csv --json\` — Combinatorial batch assembly + 96-well primer sheet.
- \`pstash primers design <file> --feature <name> --polymerase q5 --json\` — Q5/Phusion/Taq primer design.
- \`pstash primers check <seq> [pairSeq] --polymerase q5 --json\` — SantaLucia + Owczarzy Tm/Ta, hairpins & dimers.
- \`pstash primers order <file> --format idt_bulk_tsv --json\` — IDT/Twist/GenScript order export.
- \`pstash verify <ref> <reads...> [--ab1|--fastq] [--contig] --json\` — Sanger \`.ab1\` & Plasmidsaurus Nanopore verification (with \`--contig\` de novo Sanger contig pre-assembly; exits \`0\` verified / \`1\` mismatches!).
- \`pstash order plan <constructs.tsv|manifest.json> --out <dir> [--vault <dir>] [--inventory <sheet> ...] [--save-constructs] [--sync] --json\` — Plan a mixed batch of cloning, PCR and synthesis constructs into deduplicated, reuse-checked IDT/Twist upload files, PCR/cloning tables, expected gel and a ledger (offline).
- \`pstash order export <items> --format <idt_bulk_csv|idt_plate|idt_gblocks_csv|idt_eblocks_plate|idt_opools_csv|twist_gene_fragments_csv|twist_clonal_genes_csv> [--inventory <sheet>] --json\` — One fail-closed vendor upload sheet; \`pstash order check-twist|check-idt <file> [--kind ...]\` — offline published-limit screens; \`pstash order import <sheet> --vault <dir>\` — add a past order sheet to the vault inventory.
- \`pstash contig <traces...> [--mode auto|reference_guided|de_novo] [--reference <ref>] [--transfer-features] [-o <out>] --json\` — Assemble Sanger \`.ab1\`/\`.scf\`/\`.ztr\` traces into circular or linear contigs.
- \`pstash crispr <file> --cas SpCas9 [--feature <name>] --top 10 --json\` — Doench Rule Set 2 ranked gRNAs + cloning oligos.
- \`pstash codon-opt <file> --organism human --avoid BsaI,BsmBI [-o <out>] --json\` — Host codon optimization with 100% protein identity.
- \`pstash diff <fileA> <fileB> --json\` — Circular-aware DNA, AA, and feature diff (also powers \`git diff\` on binary \`.dna\` after \`pstash git-init\`).
- \`pstash migrate --from <snapgene|benchling|ape|geneious|auto> <paths...> --vault <dir> [--dry-run] [--conflict skip|rename|overwrite] --json\` — Batch import legacy suites.
- \`pstash open <file>\` — Focus/open construct live in pStash Desktop via \`ws://127.0.0.1:47821\`.
- \`pstash mcp [--http] [--port 47822] [--host 127.0.0.1] [--auth] [--token <secret>] [--vault <dir>] [--allow-external-paths]\` — Start the ${ALL_TOOL_NAMES.length}-tool STDIO or Streamable HTTP MCP server (with \`/health\` and \`/openapi.json\`, strict localhost CORS/Host validation, and Bearer token auth).
- \`pstash install-agent <claude-code|claude-desktop|claude-cowork|antigravity|codex|chatgpt|all> [--vault <dir>] [--dry-run] [--json]\` — 1-click non-destructive MCP installer for AI agents.

## 1-Click Agent Setup

\`\`\`bash
# Configure Claude Code, Claude Desktop/Cowork, Antigravity, Codex, and print ChatGPT HTTP setup
pstash install-agent all --vault .

# Start Streamable HTTP MCP server (for ChatGPT Work / Web Connectors)
pstash mcp --http --port 47822 --vault . --auth
\`\`\`

## MCP Server Configuration (\`pstash-mcp\`)

\`\`\`json
{
  "mcpServers": {
    "pstash": {
      "command": "pstash",
      "args": ["mcp", "--vault", "."]
    }
  }
}
\`\`\`

### Registered MCP Tools (${ALL_TOOL_NAMES.length})
${ALL_TOOL_NAMES.map((t) => `- \`${t}\``).join("\n")}
`;

export function registerWorkspaceCommands(program: Command): void {
  // pstash starters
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

  // pstash open <file>
  program
    .command("open <file>")
    .description("Open or focus a construct in the running pStash Desktop app via local WebSocket bridge")
    .option("--ws-url <url>", "Override desktop WebSocket URL (default: ws://127.0.0.1:47821)")
    .option("--json", "Output strict JSON")
    .action(async (file: string, opts: { wsUrl?: string; json?: boolean }) => {
      try {
        const { construct, filePath } = loadConstructFromArg(file);
        if (!filePath) {
          throw new Error(
            `Cannot open virtual starter plasmid "${file}" directly in Desktop without a file on disk. Export it first (e.g. \`pstash convert ${file} -o ${file}.dna\`).`,
          );
        }
        const absPath = filePath;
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
          console.log(`${ansi.boldGreen("Opened")} ${construct.name} in pStash Desktop.`);
        } else {
          console.log(
            `${ansi.yellow("Desktop app not detected")} on ${opts.wsUrl ?? process.env.PSTASH_WS_URL ?? "ws://127.0.0.1:47821"} (verified construct: ${construct.name}).`,
          );
        }
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), opts.json);
        process.exitCode = 1;
      }
    });

  // pstash textconv <file> (deterministic git diff textconv helper for binary .dna files)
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

  // pstash git-init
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
            `${existing}${prefix}# pStash binary SnapGene diff driver\n${missing.join("\n")}\n`,
            "utf8",
          );
        }

        let gitConfigured = false;
        let gitNote: string | undefined;
        if (fs.existsSync(path.join(repoDir, ".git"))) {
          try {
            execFileSync(
              "git",
              ["config", "diff.snapgene.textconv", "pstash textconv"],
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

  // pstash init-agent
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

        console.log(`${ansi.boldGreen("Initialized")} pStash agent instructions:`);
        console.log(`  • ${skillPath}`);
        console.log(`  • ${agentsPath}`);
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err), opts.json);
        process.exitCode = 1;
      }
    });

  // pstash mcp
  program
    .command("mcp")
    .description(
      "Start the pStash MCP server (STDIO by default, or Streamable HTTP with --http for ChatGPT Work/Web)",
    )
    .option("--http", "Run as a Streamable HTTP MCP + OpenAPI server instead of STDIO")
    .option(
      "--port <port>",
      `HTTP port when --http is enabled (default: ${DEFAULT_HTTP_MCP_PORT})`,
      String(DEFAULT_HTTP_MCP_PORT),
    )
    .option(
      "--host <host>",
      `HTTP bind address when --http is enabled (default: ${DEFAULT_HTTP_MCP_HOST})`,
      DEFAULT_HTTP_MCP_HOST,
    )
    .option(
      "--token <secret>",
      "Bearer token for /mcp authentication (also reads PSTASH_MCP_TOKEN)",
    )
    .option(
      "--auth",
      "Require Bearer token authentication on localhost (auto-generates and prints a random token if --token is omitted)",
    )
    .option(
      "--allow-no-auth",
      "Allow unauthenticated access on localhost loopback binds",
    )
    .option(
      "--allow-external-paths",
      "Opt in to allow MCP tools to read/write/migrate files outside --vault",
    )
    .option(
      "--allowed-origin <origin>",
      "Additional allowed browser CORS Origin (repeatable)",
      (val: string, acc: string[]) => {
        acc.push(val);
        return acc;
      },
      [] as string[],
    )
    .option("--vault <dir>", "Vault directory (defaults to PSTASH_VAULT or cwd)")
    .option("--ws-url <url>", "Desktop WebSocket bridge URL")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ pstash mcp --vault ~/LabVault",
        "  $ pstash mcp --http --port 47822 --vault ~/LabVault --auth",
        "  $ pstash mcp --http --port 47822 --token \"$PSTASH_MCP_TOKEN\" --vault ~/LabVault",
      ].join("\n"),
    )
    .action(
      async (opts: {
        http?: boolean;
        port?: string;
        host?: string;
        token?: string;
        auth?: boolean;
        allowNoAuth?: boolean;
        allowExternalPaths?: boolean;
        allowedOrigin?: string[];
        vault?: string;
        wsUrl?: string;
      }) => {
        try {
          if (opts.http) {
            let port = DEFAULT_HTTP_MCP_PORT;
            if (opts.port !== undefined) {
              const trimmedPort = opts.port.trim();
              if (!/^\d+$/.test(trimmedPort)) {
                throw new Error(
                  `Invalid --port "${opts.port}". Expected an integer between 0 and 65535.`,
                );
              }
              port = Number.parseInt(trimmedPort, 10);
              if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
                throw new Error(
                  `Invalid --port "${opts.port}". Expected an integer between 0 and 65535.`,
                );
              }
            }
            const host = opts.host ?? DEFAULT_HTTP_MCP_HOST;
            const instance = await startPStashHttpMcpServer({
              port,
              host,
              token: opts.token,
              requireAuth: Boolean(opts.auth),
              allowNoAuth: opts.allowNoAuth,
              allowExternalPaths: Boolean(opts.allowExternalPaths),
              allowedOrigins: opts.allowedOrigin,
              vaultDir: opts.vault,
              wsUrl: opts.wsUrl,
            });

            console.log(
              `${ansi.boldGreen("pStash Streamable HTTP MCP Server")} listening on ${ansi.boldCyan(instance.url)}`,
            );
            console.log(`  MCP endpoint:     ${instance.mcpEndpoint}`);
            console.log(`  Health check:     ${instance.healthEndpoint}`);
            console.log(`  OpenAPI 3.1 spec: ${instance.openApiEndpoint}`);
            console.log(`  Registered tools: ${ALL_TOOL_NAMES.length}`);
            console.log(
              `  Authentication:   ${
                instance.generatedToken
                  ? ansi.green(`Bearer token required (generated: ${instance.generatedToken})`)
                  : instance.tokenProtected
                    ? ansi.green("Bearer token required")
                    : ansi.yellow("Open (127.0.0.1 local default)")
              }`,
            );
            console.log("");
            console.log(`${ansi.boldCyan("ChatGPT Work / Web Connector Setup:")}`);
            console.log(`  1. Expose HTTPS tunnel: cloudflared tunnel --url ${instance.url}`);
            console.log(`     (or: ngrok http ${instance.port})`);
            console.log(
              `  2. In ChatGPT -> Settings -> Apps & Connectors -> Create, paste <https-tunnel-url>/mcp`,
            );
            if (!instance.tokenProtected) {
              console.log(
                `  Tip: Pass --auth or --token <secret> (or set PSTASH_MCP_TOKEN) before exposing a public tunnel.`,
              );
            }

            const shutdown = () => {
              void instance.close().finally(() => process.exit(0));
            };
            process.once("SIGINT", shutdown);
            process.once("SIGTERM", shutdown);
            return;
          }

          await runMcpStdioServer({
            vaultDir: opts.vault,
            allowExternalPaths: Boolean(opts.allowExternalPaths),
            wsUrl: opts.wsUrl,
          });
        } catch (err) {
          process.stderr.write(
            `[pstash mcp] fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
          );
          process.exitCode = 1;
        }
      },
    );
}
